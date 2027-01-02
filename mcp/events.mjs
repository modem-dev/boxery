// MCP Events (extension io.modelcontextprotocol/events, SEP-3415): a client subscribes and the server
// wakes its agent, instead of the agent holding a call open. Push delivery over stdio only.
//
// One event type: job.finished. Jobs keep their exit code on the VM's disk, so a client that reconnects
// with its cursor still gets an event it missed, and one that subscribes just after a job ended gets it at once.
import * as core from "../core/boxery-core.mjs";
import { sameHost } from "../core/boxery-tools.mjs";
/** @import { HostProfile, JobRecord } from "../core/boxery-core.mjs" */
/** @import { Session as ToolSession } from "../core/boxery-tools.mjs" */
/** A job a client is waiting for; its leased VM is kept until the job ends (watched). @typedef {{ vm: string, host: HostProfile }} Watch */

export const EVENTS_EXT = "io.modelcontextprotocol/events";
const SUBSCRIPTION = "io.modelcontextprotocol/subscriptionId";
const HEARTBEAT = { min: 5_000, max: 60_000, default: 30_000 }; // ms between keepalives
// Cursors: whether this subscription's one event has been sent.
const WAITING = "waiting", SENT = "sent";

const JOB_FINISHED = {
	name: "job.finished",
	description:
		"A background job (vm_jobs start) has ended. Subscribe after starting a job that takes more than a minute or two, then carry on or stop: you are told when it ends, so don't also call vm_jobs wait. " +
		"Fires once per subscription, at once if the job has already ended; then stop the subscription. The event has the exit code, not the output: read that with vm_jobs logs. " +
		"If the subscription ends without an event, the VM, its lease or the job is gone, or the VM stayed unreachable: look with vm_info {action:'list'} rather than subscribing again. " +
		"A leased VM is kept until the job ends, so a job that never ends (a server) keeps it: don't subscribe to one.",
	delivery: ["push"],
	inputSchema: {
		type: "object",
		properties: {
			vm: { type: "string", description: "The VM the job runs in" },
			job: { type: "string", description: "The job ID vm_jobs start returned" },
			host: { type: "string", description: "The VM's host, if it isn't the current one" },
		},
		required: ["vm", "job"],
		additionalProperties: false,
	},
	payloadSchema: {
		type: "object",
		properties: {
			host: { type: "string" },
			vm: { type: "string" },
			job: { type: "string" },
			state: { type: "string", enum: ["exited", "lost"], description: "lost: it stopped without an exit code (the VM restarted, or its runner was killed)" },
			exit_code: { type: ["integer", "null"] },
			killed: { type: "boolean", description: "stopped by vm_jobs kill" },
			started_at: { type: ["number", "null"], description: "Unix seconds" },
			ended_at: { type: ["number", "null"], description: "Unix seconds; null if lost" },
		},
		required: ["host", "vm", "job", "state", "exit_code", "killed", "started_at", "ended_at"],
	},
};

export const listEvents = () => ({ events: [JOB_FINISHED] });

/** @param {number} code @param {string} message @param {object} [data] */
const rpcError = (code, message, data) => Object.assign(new Error(message), { code, data });
const invalid = (/** @type {string} */ message) => rpcError(-32602, message);
// NotFound (-32023) is for an unknown event only: clients take it as "this event type is gone" and show the agent
// that instead of our message. A job, VM or lease that is gone ends a subscription with a code of our own.
const noEvent = (/** @type {string} */ message) => rpcError(-32023, message, { kind: "event" });
const jobGone = (/** @type {string} */ message) => rpcError(-32000, message, { kind: "job" });

/** Whether a subscription still waits for a job on this VM (its lease is renewed meanwhile). @param {Iterable<Watch>} watches @param {{ name: string, host: HostProfile }} lease */
export const watched = (watches, lease) => [...watches].some((w) => w.vm === lease.name && sameHost(w.host, lease.host));

/** @param {any} params @param {ToolSession} session */
function subscription(params, session) {
	if (params?.name !== JOB_FINISHED.name) throw noEvent(`no such event: ${params?.name} (events/list lists them)`);
	const { vm, job, host, ...rest } = params.arguments ?? {};
	if (Object.keys(rest).length) throw invalid(`unknown argument: ${Object.keys(rest).join(", ")} (${JOB_FINISHED.name} takes vm, job and host)`);
	const { cursor = null, maxAgeMs, heartbeatMs } = params;
	if (maxAgeMs != null && !(Number.isFinite(maxAgeMs) && maxAgeMs >= 0)) throw invalid("maxAgeMs must be a number of milliseconds");
	if (![null, WAITING, SENT].includes(cursor)) throw invalid("unknown cursor: subscribe again without one");
	try {
		if (typeof job !== "string" || !core.VALID_JOB.test(job)) throw new Error("job must be an ID that vm_jobs start returned");
		return {
			vm: core.assertName(vm), job, cursor: cursor ?? WAITING, maxAgeMs: cursor === null ? undefined : maxAgeMs,
			host: host == null ? session.host : core.resolveHost(core.assertHost(host)),
			heartbeatMs: Math.min(Math.max(Number.isFinite(heartbeatMs) ? heartbeatMs : HEARTBEAT.default, HEARTBEAT.min), HEARTBEAT.max),
		};
	} catch (e) {
		throw invalid(/** @type {Error} */ (e).message);
	}
}

/**
 * events/stream: runs until the client cancels it (signal), or the job can no longer be found. Throws a
 * JSON-RPC error if the subscription is refused; afterwards, trouble ends it with notifications/events/terminated.
 * @param {{ session: ToolSession & { watches: Set<Watch>, lastActive: number }, id: unknown, params: any, send: (message: object) => unknown, signal: AbortSignal, log: (...a: unknown[]) => void }} req
 */
export async function streamEvents({ session, id, params, send, signal, log }) {
	const { vm, job, host, maxAgeMs, heartbeatMs, ...sub } = subscription(params, session);
	const asked = Date.now();
	let { cursor } = sub;
	const _meta = { [SUBSCRIPTION]: id };
	const notify = (/** @type {string} */ kind, /** @type {object} */ body) => {
		if (!signal.aborted) send({ jsonrpc: "2.0", method: `notifications/events/${kind}`, params: { ...body, _meta } });
	};
	const active = (truncated = false) => notify("active", { cursor, truncated, heartbeatMs });
	const lease = session.keeper.find(vm, host);
	const watch = { vm, host };
	/** @type {NodeJS.Timeout | undefined} */
	let heartbeat;
	const begin = () => {
		active();
		heartbeat = setInterval(() => notify("heartbeat", { cursor }), heartbeatMs);
		heartbeat.unref?.();
	};
	try {
		if (cursor === WAITING) {
			session.watches.add(watch);
			await core.withHost(host, async () => {
				// A wrong job or VM is refused here, while the client still waits for an answer.
				await core.jobRecord(vm, job, { signal }).catch((e) => { throw signal.aborted ? e : refusal(e, vm, job, log); });
				begin();
				const record = await core.jobFinished(vm, job, {
					signal,
					held: () => !lease || session.keeper.find(vm, host)?.id === lease.id,
					onRetry: (e) => log(`job.finished ${vm}/${job}: ${e.message}; trying again`),
				});
				cursor = SENT;
				if (maxAgeMs != null && record.ended_at != null && record.ended_at * 1000 < asked - maxAgeMs) active(true);
				else notify("event", occurrence(host, vm, record, cursor));
			});
			// From here the lease lives as it does after any call: a TTL for the agent to react in.
			session.watches.delete(watch);
			session.lastActive = Date.now();
		} else begin();
		await new Promise((resolve) => (signal.aborted ? resolve(undefined) : signal.addEventListener("abort", resolve, { once: true })));
	} catch (/** @type {any} */ e) {
		if (signal.aborted) return;
		if (!heartbeat) throw e; // refused (refusal)
		// The agent may be unattended, and the error can quote the VM: log it, and send our own words.
		log(`job.finished ${vm}/${job} ended: ${e.message}`);
		const { code, message, data } = e.gone ? jobGone(`${job} can't be found any more: VM ${vm}, the lease on it or the job is gone`)
			: rpcError(-32603, e.unreachable ? `VM ${vm} couldn't be reached for a long time, so ${job} is no longer watched (vm_info shows the VM's state)` : `watching ${job} failed (the MCP server's log says why)`);
		notify("terminated", { error: { code, message, ...(data ? { data } : {}) } });
	} finally {
		clearInterval(heartbeat);
		session.watches.delete(watch);
	}
	return { _meta };
}

/** Why a subscription can't start. A client may subscribe again by itself, so this doesn't quote the VM either: only
 * what the host's records say (known) is passed on. @param {any} e @param {string} vm @param {string} job @param {(...a: unknown[]) => void} log */
function refusal(e, vm, job, log) {
	log(`job.finished ${vm}/${job} refused: ${e.message}`);
	if (e.gone) return invalid(e.known ? e.message : `unknown job: VM ${vm} has no ${job} (vm_jobs {action:'list'} shows its jobs)`);
	return rpcError(-32603, e.known ? e.message : `${job} couldn't be read on VM ${vm}: the VM can't be reached, or it failed there (try vm_jobs {action:'list'}; the MCP server's log says more)`);
}

/** No free text from the VM goes in the event (no command, no output; the core checks the record): the client may
 * act on it unattended. A job can still lie about its own exit code.
 * @param {HostProfile} host @param {string} vm @param {JobRecord} j @param {string} cursor */
function occurrence(host, vm, j, cursor) {
	const { id: job, state, exit_code, killed, started_at, ended_at } = j;
	return {
		eventId: `${JOB_FINISHED.name}:${host.name}/${vm}/${job}`,
		name: JOB_FINISHED.name,
		timestamp: new Date(ended_at != null ? ended_at * 1000 : Date.now()).toISOString(),
		data: { host: host.name, vm, job, state, exit_code, killed, started_at, ended_at },
		cursor,
	};
}

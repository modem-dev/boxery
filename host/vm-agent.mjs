// Which agent a VM was made by: its name (pi, claude-code, …), its session's id and a label a person gave,
// kept as JSON in the VM's record (vm-records.mjs). `new` and `fork` get it from the controller as
// BOXERY_AGENT, BOXERY_SESSION and BOXERY_LABEL (core/profile.mjs makerAgent), beside BOXERY_BY.
// `set-agent` says it for a VM that has none. All of it is text for people and tools to read, not an
// identity: anyone who can run boxery-host can set it, so it is cleaned when written and when read.
import { hostUsage } from "./help.mjs";
import { fail, hint, log, validName } from "./util.mjs";
import { setVmAgent, vmRecord } from "./vm-records.mjs";
/** @import { Runtime } from "./runtime.mjs" */

/** later: name and session were said after the VM was made (set-agent), not recorded when it was.
 *  @typedef {{ name: string | null, session: string | null, label: string | null, later: boolean }} VmAgent */

const clean = (/** @type {unknown} */ s, /** @type {number} */ max) => (typeof s === "string" ? s.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, max) : "") || null;
const SESSION = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;

/** An agent from untrusted values, or null without any. A session that isn't an id is dropped.
 *  @param {{ name?: unknown, session?: unknown, label?: unknown, later?: unknown }} a @returns {VmAgent | null} */
export function vmAgent({ name, session, label, later }) {
	const a = { name: clean(name, 40), session: typeof session === "string" && SESSION.test(session) ? session : null, label: clean(label, 80), later: later === true };
	return a.name || a.session || a.label ? a : null;
}
/** The one a new VM's record gets. @param {NodeJS.ProcessEnv | undefined} env */
export const makerFromEnv = (env) => vmAgent({ name: env?.BOXERY_AGENT, session: env?.BOXERY_SESSION, label: env?.BOXERY_LABEL });
/** As stored (null for a value that can't be read). @param {string | null | undefined} json */
export function parseAgent(json) {
	try { return json ? vmAgent(JSON.parse(json)) : null; } catch { return null; }
}

/** set-agent NAME [--agent A] [--session ID] [--label TEXT] [--replace]: a label can change any time; who made
 *  the VM only with --replace once it is recorded. created_at and created_by never change.
 *  @param {Runtime} rt @param {string[]} args */
export async function setAgent(rt, [name, ...args]) {
	/** @type {Record<string, string>} */
	const given = {};
	let replace = false;
	for (let i = 0; i < args.length; i++) {
		if (args[i] === "--replace") replace = true;
		else if (["--agent", "--session", "--label"].includes(args[i]) && args[i + 1] != null) { given[args[i].slice(2)] = args[i + 1]; i++; }
		else fail(hostUsage("set-agent"));
	}
	if (!name || !Object.keys(given).length) fail(hostUsage("set-agent"));
	validName(name);
	if (given.session && !SESSION.test(given.session)) fail(`invalid session id: ${clean(given.session, 100) ?? ""}`);
	if (!await rt.vms.exists(name)) fail(`no such vm: ${name}`);
	const had = vmRecord(rt.db(), name).agent;
	/** @type {VmAgent | null} */
	let next;
	if (given.agent == null && given.session == null) next = vmAgent({ ...had, label: given.label });
	else {
		// Agent and session are one identity: a new one never keeps half of the old.
		next = vmAgent({ name: given.agent, session: given.session, label: given.label ?? had?.label, later: true });
		const same = next?.name === had?.name && next?.session === had?.session;
		if (had && (had.name || had.session) && !same && !replace) fail(`${name} is recorded as made by ${describe(had)}; to change that: ${hint(`set-agent ${name} … --replace`)}`);
		if (next && same) next.later = had?.later ?? true;
	}
	setVmAgent(rt.db(), name, next);
	log(`${name}: ${next ? describe(next) : "no agent"}`);
}
const describe = (/** @type {VmAgent} */ a) => [a.name ?? (a.session ? "an agent" : null), a.session && `session ${a.session}`, a.label && `"${a.label}"`].filter(Boolean).join(", ");

// Boxery's CLI, only its listings: each runs in a process group of its own, ended at its time limit. A host over ssh can
// otherwise wait forever (Tailscale asking for a sign-in).
import { spawn } from "node:child_process";
import { accessSync, constants, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import type { Host, Status, Vm } from "./contract.ts";

const LOCAL_EVERY = 30_000;
const REMOTE_EVERY = 2 * 60_000;
/** After a failure: each try of a host wanting a sign-in asks Tailscale for a new one. */
const FAILED_EVERY = 15 * 60_000;
/** How long past its time a listing is still shown: a page opened again later says it is checking. */
const STALE_AFTER = 2 * 60_000;
export const LOCAL_LIMIT = 10_000;
export const REMOTE_LIMIT = 15_000;
const SSH_LIMIT = 8_000;

const SSH = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5"];

export type Ran = { readonly ok: boolean; readonly out: string; readonly err: string };
export type Run = (args: readonly string[], limit: number, signal?: AbortSignal) => Promise<Ran>;

/** Where Boxery is: an app has the system's short PATH, so npm's folders are looked in too, nvm's newest first. */
export function findBoxery(home = homedir(), path = process.env.PATH ?? ""): string | undefined {
	const nvm = join(home, ".nvm/versions/node");
	let versions: string[] = [];
	try {
		versions = readdirSync(nvm).sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
	} catch {}
	const folders = [
		...path.split(delimiter).filter(Boolean),
		...versions.map((version) => join(nvm, version, "bin")),
		join(home, ".local/bin"),
		"/opt/homebrew/bin",
		"/usr/local/bin",
	];
	return folders.map((folder) => join(folder, "boxery")).find(runs);
}

function runs(file: string): boolean {
	try {
		accessSync(file, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/** Runs `command` with arguments, its whole process group ended at the limit or once `signal` aborts. */
export function runner(command: string): Run {
	const PATH = [dirname(command), "/opt/homebrew/bin", "/usr/local/bin", process.env.PATH ?? "/usr/bin:/bin"].join(
		":",
	);
	return (args, limit, signal) =>
		new Promise((done) => {
			const child = spawn(command, args, {
				detached: true,
				env: { ...process.env, PATH },
				stdio: ["ignore", "pipe", "pipe"],
			});
			let out = "";
			let err = "";
			let over = false;
			const end = (ok: boolean) => {
				if (over) return;
				over = true;
				clearTimeout(timer);
				signal?.removeEventListener("abort", kill);
				done({ ok, out, err });
			};
			const kill = () => {
				try {
					if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
				} catch {}
				end(false);
			};
			const timer = setTimeout(kill, limit);
			if (signal?.aborted) kill();
			else signal?.addEventListener("abort", kill);
			child.stdout.setEncoding("utf8");
			child.stderr.setEncoding("utf8");
			child.stdout.on("data", (data) => {
				out += data;
			});
			child.stderr.on("data", (data) => {
				err += data;
			});
			child.on("error", () => end(false));
			child.on("close", (code) => end(code === 0));
		});
}

type ListedHost = { name: string; destination: string | null; default?: boolean; same_as?: string[] };
/** A host to check: `destination` is where ssh goes, null for this machine. */
export type HostAt = Pick<Host, "name" | "aliases" | "default"> & { readonly destination: string | null };
type ListedVm = {
	name: string;
	state: string | null;
	cpus?: number | null;
	mem?: number | null;
	desktop?: boolean;
	created_by?: string | null;
	agent?: { [field: string]: unknown } | null;
	created_at?: number | null;
	last_connected_at?: number | null;
	lease?: { state: string; holder?: string | null; expires_at?: number | null } | null;
};

/** The hosts `host ls --json` lists, the default first as `boxery ls` has it, one name for each and its others beside it. */
export function hostsOf(out: string): HostAt[] {
	const listed = JSON.parse(out) as ListedHost[];
	const shown: HostAt[] = [];
	for (const host of [...listed.filter((each) => each.default), ...listed.filter((each) => !each.default)]) {
		const aliases = host.same_as ?? [];
		if (shown.some(({ name }) => aliases.includes(name))) continue;
		shown.push({
			name: host.name,
			aliases,
			default: host.default ?? false,
			destination: host.destination === "local" ? null : host.destination,
		});
	}
	return shown;
}

/** The VMs `ls --json` lists, the free ones first. Some backends call a running VM "idle". */
export function vmsOf(out: string): Vm[] {
	return (JSON.parse(out) as ListedVm[])
		.map(({ name, state, cpus, mem, desktop, lease, ...record }) => ({
			name,
			running: state === "running" || state === "idle",
			lease: lease
				? {
						state: lease.state,
						holder: lease.holder ?? null,
						until: msOf(lease.expires_at),
					}
				: null,
			desktop: desktop ?? false,
			cpus: cpus ?? null,
			memMiB: mem ?? null,
			madeBy: record.created_by ?? null,
			agent: agentOf(record.agent),
			madeAt: msOf(record.created_at),
			connectedAt: msOf(record.last_connected_at),
		}))
		.sort((a, b) => rankOf(a) - rankOf(b) || a.name.localeCompare(b.name));
}

/** Null for a host from before agents, or one that says nothing readable. */
function agentOf(agent: ListedVm["agent"]): Vm["agent"] {
	const text = (value: unknown) => (typeof value === "string" && value !== "" ? value.slice(0, 100) : null);
	const [name, session, label] = [text(agent?.name), text(agent?.session), text(agent?.label)];
	return name === null && session === null && label === null
		? null
		: { name, session, label, later: agent?.later === true };
}

/** Boxery's times are in seconds. */
function msOf(seconds: number | null | undefined): number | null {
	return seconds ? seconds * 1000 : null;
}

/** Free pool VMs, then the pool's others, then those running outside it, then those off. */
function rankOf({ running, lease }: Vm): number {
	if (!running) return 3;
	if (lease === null) return 2;
	return lease.state === "free" ? 0 : 1;
}

/** The sign-in page Tailscale names, only ever its own. */
export function signInOf(text: string): string | null {
	return /https:\/\/login\.tailscale\.com\/a\/[A-Za-z0-9]+/.exec(text)?.[0] ?? null;
}

/** What was last found on a host, and when to look again. */
type Known = { readonly destination: string | null; readonly found: Host["found"]; readonly due: number };
/** What outlives one watcher: a page left and opened again must not ask a failed host at once. */
export type Memory = Map<string, Known>;

/** Follows every host, telling `show` as each answers. */
export class Watcher {
	#hosts: readonly HostAt[] = [];
	readonly #run: Run;
	readonly #ssh: Run;
	readonly #show: (status: Status) => void;
	readonly #known: Memory;
	readonly #closing = new AbortController();
	#timer: ReturnType<typeof setInterval> | undefined;
	#checking: Promise<void> | undefined;

	/** `ssh` asks a host Boxery couldn't reach why: Boxery keeps what ssh says to itself. */
	constructor(run: Run, ssh: Run, show: (status: Status) => void, memory: Memory = new Map()) {
		this.#run = run;
		this.#ssh = ssh;
		this.#show = show;
		this.#known = memory;
	}

	start(): void {
		void this.check(false);
		this.#timer = setInterval(() => void this.check(false), LOCAL_EVERY);
	}

	/** Ends it, and the commands it is running. */
	close(): void {
		clearInterval(this.#timer);
		this.#closing.abort();
	}

	/** Checks the hosts due, or `all`; one check at a time. */
	async check(all: boolean): Promise<void> {
		while (this.#checking !== undefined) {
			await this.#checking;
			if (!all) return;
		}
		if (this.#closing.signal.aborted) return;
		this.#checking = this.#check(all).finally(() => {
			this.#checking = undefined;
		});
		return this.#checking;
	}

	async #check(all: boolean): Promise<void> {
		const { signal } = this.#closing;
		const listed = await this.#run(["host", "ls", "--json"], LOCAL_LIMIT, signal);
		if (signal.aborted) return;
		try {
			if (!listed.ok) throw new Error("not listed");
			this.#hosts = hostsOf(listed.out);
		} catch {
			this.#show({ kind: "failed" });
			return;
		}
		// A host gone, or somewhere else under the same name, starts afresh.
		for (const [name, { destination }] of this.#known)
			if (!this.#hosts.some((host) => host.name === name && host.destination === destination))
				this.#known.delete(name);
		this.#tell();
		const now = Date.now();
		await Promise.all(
			this.#hosts
				.filter(({ name }) => all || (this.#known.get(name)?.due ?? 0) <= now)
				.map(async ({ name, destination }) => {
					const found = await this.#look(name, destination);
					if (signal.aborted) return;
					const every = destination === null ? LOCAL_EVERY : found.kind === "vms" ? REMOTE_EVERY : FAILED_EVERY;
					// A little early, so the timer's next turn finds it due.
					this.#known.set(name, { destination, found, due: Date.now() + every - 5_000 });
					this.#tell();
				}),
		);
	}

	async #look(name: string, destination: string | null): Promise<Host["found"]> {
		const { signal } = this.#closing;
		const limit = destination === null ? LOCAL_LIMIT : REMOTE_LIMIT;
		const found = foundOf(await this.#run(["--host", name, "ls", "--json"], limit, signal));
		if (found.kind !== "unknown" || destination === null || signal.aborted) return found;
		const asked = await this.#ssh([...SSH, "--", destination, "true"], SSH_LIMIT, signal);
		return { kind: "unknown", signIn: signInOf(asked.out + asked.err) };
	}

	#shown(name: string): Host["found"] {
		const known = this.#known.get(name);
		return known === undefined || known.due + STALE_AFTER < Date.now() ? { kind: "checking" } : known.found;
	}

	#tell(): void {
		const hosts = this.#hosts.map(({ destination, ...host }) => ({
			...host,
			remote: destination !== null,
			found: this.#shown(host.name),
		}));
		this.#show({ kind: "hosts", hosts });
	}
}

function foundOf({ ok, out }: Ran): Host["found"] {
	try {
		if (ok) return { kind: "vms", vms: vmsOf(out) };
	} catch {}
	return { kind: "unknown", signIn: null };
}

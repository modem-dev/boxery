// Boxery's CLI, only its listings: each runs in a process group of its own, ended at its time limit. A host over ssh can
// otherwise wait forever (Tailscale asking for a sign-in).
import { spawn } from "node:child_process";
import { accessSync, constants, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import type { Host, Status, Unknown, Vm } from "./contract.ts";
import { boxeryWhy, signInOf, sshWhy, type Tailscale, waitsForSignIn } from "./reach.ts";

const LOCAL_EVERY = 30_000;
const REMOTE_EVERY = 2 * 60_000;
/** Where another try costs something: each of a host wanting a sign-in asks Tailscale for a new one. */
const COSTLY_EVERY = 15 * 60_000;
/** Between two tries of a failed host, however often a person asks. */
const AGAIN_AFTER = 10_000;
/** How long a sign-in page just named is left alone, also by a person's refresh: they may be on it. */
const SIGN_IN_KEPT = 60_000;
/** How long past its time a listing is still shown: a page opened again later says it is checking. */
const STALE_AFTER = 2 * 60_000;
export const LOCAL_LIMIT = 10_000;
export const REMOTE_LIMIT = 15_000;
const SSH_LIMIT = 8_000;

/** At its usual loudness, whatever a configuration says: quieter, ssh keeps Tailscale's sign-in page to itself. */
const SSH = ["BatchMode=yes", "ConnectTimeout=5", "ControlMaster=no", "LogLevel=INFO"].flatMap((each) => ["-o", each]);

/** `late`: ended at its limit. `rest`: still running, as `Waits` lets it; it answers at its end. */
export type Ran = {
	readonly ok: boolean;
	readonly out: string;
	readonly err: string;
	readonly late?: boolean;
	readonly rest?: Promise<Ran>;
};
/** Answers early once `until` holds for what was said, and lets the command run on to this `limit`. */
export type Waits = { readonly until: (said: string) => boolean; readonly limit: number };
export type Run = (args: readonly string[], limit: number, signal?: AbortSignal, waits?: Waits) => Promise<Ran>;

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

/**
 * Runs its arguments as a command, and ends its whole process group once the pipe it reads closes: this process is gone,
 * killed even, and nobody else would end a command that waits.
 */
const TIED = `exec 3<&0
"$@" <&- 3<&- </dev/null &
ran=$!
exec >/dev/null 2>&1
{ read -r _ <&3; kill -KILL 0; } &
tie=$!
wait $ran
code=$?
kill $tie
exit $code`;

/** Runs `command` with arguments, its whole process group ended at the limit or once `signal` aborts. */
export function runner(command: string, env: Readonly<Record<string, string>> = {}): Run {
	const PATH = [dirname(command), "/opt/homebrew/bin", "/usr/local/bin", process.env.PATH ?? "/usr/bin:/bin"].join(
		":",
	);
	return (args, limit, signal, waits) =>
		new Promise((first) => {
			let done = first;
			const child = spawn("/bin/sh", ["-c", TIED, "sh", command, ...args], {
				detached: true,
				env: { ...process.env, PATH, ...env },
				stdio: ["pipe", "pipe", "pipe"],
			});
			let out = "";
			let err = "";
			let over = false;
			const end = (ok: boolean, late = false) => {
				if (over) return;
				over = true;
				clearTimeout(timer);
				signal?.removeEventListener("abort", kill);
				done({ ok, out, err, late });
			};
			const stop = (late: boolean) => {
				try {
					if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
				} catch {}
				end(false, late);
			};
			const kill = () => stop(false);
			let timer = setTimeout(stop, limit, true);
			const heard = () => {
				if (over || done !== first || waits?.until(err + out) !== true) return;
				clearTimeout(timer);
				timer = setTimeout(stop, waits.limit, true);
				const rest = new Promise<Ran>((last) => {
					done = last;
				});
				first({ ok: false, out, err, rest });
			};
			if (signal?.aborted) kill();
			else signal?.addEventListener("abort", kill);
			child.stdout.setEncoding("utf8");
			child.stderr.setEncoding("utf8");
			child.stdout.on("data", (data) => {
				out += data;
				heard();
			});
			child.stderr.on("data", (data) => {
				err += data;
				heard();
			});
			child.stdin.on("error", () => {});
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

/** An ssh waiting for a person's sign-in. Its page works as long as it waits, and it ends well once they signed in. */
type Login = { readonly stop: () => void; readonly over: Promise<void> };
/** What was last found on a host, and when to look again. */
type Known = {
	readonly destination: string | null;
	readonly found: Host["found"];
	readonly due: number;
	/** When that was. */
	readonly at: number;
	readonly login?: Login | undefined;
	/** A person just signed in: Boxery can be asked without another login first. */
	readonly signedIn?: boolean;
};
/**
 * What outlives one watcher: a page left and opened again must not ask a failed host at once, and a phone leaves the page
 * to sign in.
 */
export type Memory = Map<string, Known>;

/** Ends the sign-ins waited for. */
export function forget(memory: Memory): void {
	const logins = [...memory.values()].map(({ login }) => login);
	memory.clear();
	for (const login of logins) login?.stop();
}

/** Reasons Tailscale on this device gives: asking it again costs no login. */
const BY_TAILSCALE: ReadonlySet<Unknown["why"]> = new Set([
	"offline",
	"key-expired",
	"tailscale-off",
	"tailscale-signed-out",
]);
/** What a host that answered said: Tailscale can only know better of what came after. */
const ANSWERED: ReadonlySet<Unknown["why"]> = new Set([
	"sign-in",
	"refused",
	"denied",
	"host-key",
	"no-boxery",
	"boxery-slow",
	"boxery-failed",
]);
/** What another ssh, as Boxery's own, may not run into. */
const UNSURE: ReadonlySet<Unknown["why"]> = new Set(["no-answer", "unknown"]);
/** What another login soon won't change, and may be held against this device. */
const COSTLY: ReadonlySet<Unknown["why"]> = new Set(["sign-in", "denied", "host-key"]);

type Looked = { readonly found: Host["found"]; readonly every: number; readonly login?: Login };

/** Follows every host, telling `show` as each answers. */
export class Watcher {
	#hosts: readonly HostAt[] = [];
	readonly #run: Run;
	readonly #ssh: Run;
	readonly #show: (status: Status) => void;
	readonly #known: Memory;
	readonly #tailscale: Tailscale | undefined;
	readonly #closing = new AbortController();
	readonly #looking = new Map<string, Promise<void>>();
	/** Hosts a person waits for. */
	readonly #asked = new Set<string>();
	#timer: ReturnType<typeof setInterval> | undefined;
	#checking: Promise<void> | undefined;

	/** `ssh` asks a host Boxery couldn't reach why: Boxery keeps what ssh says to itself. */
	constructor(run: Run, ssh: Run, show: (status: Status) => void, memory: Memory = new Map(), tailscale?: Tailscale) {
		this.#run = run;
		this.#ssh = ssh;
		this.#show = show;
		this.#known = memory;
		this.#tailscale = tailscale;
		for (const [name, { login }] of memory) if (login !== undefined) this.#follow(name, login);
	}

	start(): void {
		void this.check(false);
		this.#timer = setInterval(() => void this.check(false), LOCAL_EVERY);
	}

	/** Ends it, and the commands it is running; a sign-in waited for stays. */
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

	/** Checks one host now, as a person asks; asked again meanwhile, it is the same check. */
	async retry(name: string): Promise<void> {
		const host = this.#hosts.find((each) => each.name === name);
		if (host !== undefined) await this.#checkHost(host, true);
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
		for (const [name, { destination, login }] of this.#known)
			if (!this.#hosts.some((host) => host.name === name && host.destination === destination)) {
				this.#known.delete(name);
				login?.stop();
			}
		this.#tell();
		const now = Date.now();
		await Promise.all(
			this.#hosts.map(async (host) => {
				if (all || (this.#known.get(host.name)?.due ?? 0) <= now || (await this.#changed(host)))
					await this.#checkHost(host, all);
			}),
		);
	}

	/**
	 * Shows what Tailscale now says of a failed host, which may have gone off meanwhile, its sign-in page with it. Whether
	 * to check it: Tailscale gave the reason and no longer does.
	 */
	async #changed({ name, destination }: HostAt): Promise<boolean> {
		const known = this.#known.get(name);
		if (destination === null || known?.found.kind !== "unknown") return false;
		const { why, detail } = known.found;
		const now = await this.#tailscale?.why(destination);
		// Checked meanwhile, or being checked.
		if (this.#known.get(name) !== known || this.#looking.has(name)) return false;
		if (now === undefined) return BY_TAILSCALE.has(why);
		// Its word of a host that answered since is old, unless a sign-in still waits, which needs the host.
		if (known.login === undefined && ANSWERED.has(why) && (now.since ?? 0) <= known.at) return false;
		const found = { ...now, detail: now.why === why ? detail : null };
		this.#known.set(name, { ...known, found, login: undefined });
		known.login?.stop();
		this.#tell();
		return false;
	}

	#checkHost(host: HostAt, asked: boolean): Promise<void> {
		const { name } = host;
		const known = this.#known.get(name);
		const under = this.#looking.get(name);
		if (this.#closing.signal.aborted) return Promise.resolve();
		if (under === undefined && known?.login !== undefined && known.at + SIGN_IN_KEPT > Date.now())
			return Promise.resolve();
		const looking =
			under ??
			this.#lookAt(host, known).finally(() => {
				this.#looking.delete(name);
				this.#asked.delete(name);
				if (!this.#closing.signal.aborted) this.#tell();
			});
		this.#looking.set(name, looking);
		if (asked) {
			this.#asked.add(name);
			this.#tell();
		}
		return looking;
	}

	async #lookAt({ name, destination }: HostAt, known: Known | undefined): Promise<void> {
		const { signal } = this.#closing;
		const unchecked = known?.found.kind === "unknown";
		const failed = unchecked && known.signedIn !== true;
		if (unchecked) await pause(known.at + AGAIN_AFTER - Date.now(), signal);
		if (signal.aborted) return;
		const { found, every, login } = await this.#look(name, destination, failed);
		// Removed or moved meanwhile.
		const gone = !this.#hosts.some((host) => host.name === name && host.destination === destination);
		if (signal.aborted || gone) {
			login?.stop();
			return;
		}
		const at = Date.now();
		const before = this.#known.get(name)?.login;
		// A little early, so the timer's next turn finds it due.
		this.#known.set(name, { destination, found, due: at + every - 5_000, at, login });
		before?.stop();
		if (login !== undefined) this.#follow(name, login);
	}

	/** `failed`: it did last time, so ssh is asked first, and a host that wants a sign-in asks for one, not two. */
	async #look(name: string, destination: string | null, failed: boolean): Promise<Looked> {
		const { signal } = this.#closing;
		const remote = destination !== null;
		const list = () => this.#run(["--host", name, "ls", "--json"], remote ? REMOTE_LIMIT : LOCAL_LIMIT, signal);
		const every = remote ? REMOTE_EVERY : LOCAL_EVERY;
		let ran = failed && remote ? undefined : await list();
		if (destination !== null && (ran === undefined || vmsIn(ran) === undefined) && !signal.aborted) {
			const asked = await this.#login(name, destination);
			const unsure = asked?.found.kind === "unknown" && UNSURE.has(asked.found.why);
			if (asked !== undefined && (ran !== undefined || !unsure)) return asked;
			// Also where it failed before: the host may have come back since.
			ran = await list();
			if (asked !== undefined && vmsIn(ran) === undefined) return asked;
		}
		const vms = ran && vmsIn(ran);
		if (ran === undefined || vms === undefined)
			return {
				found: boxeryWhy(ran ?? { ok: false, out: "", err: "" }, remote),
				every,
			};
		if (destination !== null) this.#tailscale?.learn(destination);
		return { found: { kind: "vms", vms }, every };
	}

	/** Logs in to `destination` and does nothing there; why that failed, if it did. */
	async #login(name: string, destination: string): Promise<Looked | undefined> {
		const { signal } = this.#closing;
		const ending = new AbortController();
		const stop = () => ending.abort();
		signal.addEventListener("abort", stop);
		if (signal.aborted) stop();
		const waits = { until: waitsForSignIn, limit: COSTLY_EVERY };
		const asked = await this.#ssh([...SSH, "--", destination, "true"], SSH_LIMIT, ending.signal, waits);
		signal.removeEventListener("abort", stop);
		if (asked.rest !== undefined) {
			const login: Login = { stop, over: asked.rest.then(({ ok }) => this.#loginOver(name, login, ok)) };
			const link = signInOf(asked.err + asked.out);
			return { found: { ...sshWhy(asked), why: "sign-in", link }, every: COSTLY_EVERY, login };
		}
		if (asked.ok) return undefined;
		const why = sshWhy(asked);
		const known = ANSWERED.has(why.why) ? undefined : await this.#tailscale?.why(destination);
		return {
			found: known === undefined ? why : { ...known, detail: why.detail },
			every: COSTLY.has(why.why) ? COSTLY_EVERY : REMOTE_EVERY,
		};
	}

	/** Takes a page that no longer works off the list, also while nobody watches. */
	#loginOver(name: string, login: Login, signedIn: boolean): void {
		const known = this.#known.get(name);
		if (known?.login !== login || known.found.kind !== "unknown") return;
		const found = { ...known.found, link: null };
		this.#known.set(name, { ...known, found, login: undefined, signedIn, due: signedIn ? 0 : known.due });
	}

	/** Looks at `name` again as soon as the person signed in. */
	#follow(name: string, login: Login): void {
		void login.over.then(() => {
			const host = this.#hosts.find((each) => each.name === name);
			if (host === undefined || this.#closing.signal.aborted) return;
			this.#tell();
			if (this.#known.get(name)?.signedIn === true) void this.#checkHost(host, true);
		});
	}

	#shown(name: string): Host["found"] {
		const known = this.#known.get(name);
		if (known === undefined || known.due + STALE_AFTER < Date.now()) return { kind: "checking" };
		return known.found.kind === "unknown" ? { ...known.found, checking: this.#asked.has(name) } : known.found;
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

function vmsIn({ ok, out }: Ran): Vm[] | undefined {
	try {
		return ok ? vmsOf(out) : undefined;
	} catch {
		return undefined;
	}
}

/** Waits, at most until `signal` aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
	if (ms <= 0 || signal.aborted) return Promise.resolve();
	return new Promise((done) => {
		const over = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", over);
			done();
		};
		const timer = setTimeout(over, ms);
		signal.addEventListener("abort", over);
	});
}

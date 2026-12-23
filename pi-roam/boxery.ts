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
const LOCAL_LIMIT = 10_000;
const REMOTE_LIMIT = 15_000;
const SSH_LIMIT = 8_000;

const SSH = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5"];

export type Ran = { readonly ok: boolean; readonly out: string; readonly err: string };
export type Run = (args: readonly string[], limit: number) => Promise<Ran>;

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

/** Runs `command` with arguments, its whole process group ended at the limit. */
export function runner(command: string): Run {
	const PATH = [dirname(command), "/opt/homebrew/bin", "/usr/local/bin", process.env.PATH ?? "/usr/bin:/bin"].join(
		":",
	);
	return (args, limit) =>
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
				done({ ok, out, err });
			};
			const timer = setTimeout(() => {
				try {
					if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
				} catch {}
				end(false);
			}, limit);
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

type ListedHost = { name: string; destination: string | null; same_as: string[] };
type ListedVm = {
	name: string;
	state: string | null;
	cpus?: number | null;
	mem?: number | null;
	desktop?: boolean;
	lease?: { state: string; holder?: string | null; expires_at?: number | null } | null;
};

/** The hosts `host ls --json` lists, one name for each. */
export function hostsOf(out: string): { name: string; destination: string | null }[] {
	const shown: ListedHost[] = [];
	for (const host of JSON.parse(out) as ListedHost[])
		if (!shown.some(({ name }) => host.same_as?.includes(name))) shown.push(host);
	return shown.map(({ name, destination }) => ({ name, destination: destination === "local" ? null : destination }));
}

/** The VMs `ls --json` lists, the free ones first. Some backends call a running VM "idle". */
export function vmsOf(out: string): Vm[] {
	return (JSON.parse(out) as ListedVm[])
		.map(({ name, state, cpus, mem, desktop, lease }) => ({
			name,
			running: state === "running" || state === "idle",
			lease: lease
				? {
						state: lease.state,
						holder: lease.holder ?? null,
						until: lease.expires_at ? lease.expires_at * 1000 : null,
					}
				: null,
			desktop: desktop ?? false,
			cpus: cpus ?? null,
			memMiB: mem ?? null,
		}))
		.sort((a, b) => rankOf(a) - rankOf(b) || a.name.localeCompare(b.name));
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

/** Follows every host, telling `show` as each answers. */
export class Watcher {
	#hosts: Host[] = [];
	readonly #due = new Map<string, number>();
	readonly #run: Run;
	readonly #ssh: Run;
	readonly #show: (status: Status) => void;
	#timer: ReturnType<typeof setInterval> | undefined;
	#checking: Promise<void> | undefined;
	#closed = false;

	/** `ssh` asks a host Boxery couldn't reach why: Boxery keeps what ssh says to itself. */
	constructor(run: Run, ssh: Run, show: (status: Status) => void) {
		this.#run = run;
		this.#ssh = ssh;
		this.#show = show;
	}

	start(): void {
		void this.check(false);
		this.#timer = setInterval(() => void this.check(false), LOCAL_EVERY);
	}

	close(): void {
		this.#closed = true;
		clearInterval(this.#timer);
	}

	/** Checks the hosts due, or `all`; one check at a time. */
	async check(all: boolean): Promise<void> {
		while (this.#checking !== undefined) {
			await this.#checking;
			if (!all) return;
		}
		this.#checking = this.#check(all).finally(() => {
			this.#checking = undefined;
		});
		return this.#checking;
	}

	async #check(all: boolean): Promise<void> {
		const listed = await this.#run(["host", "ls", "--json"], LOCAL_LIMIT);
		let hosts: ReturnType<typeof hostsOf>;
		try {
			if (!listed.ok) throw new Error("not listed");
			hosts = hostsOf(listed.out);
		} catch {
			this.#tell({ kind: "failed" });
			return;
		}
		this.#hosts = hosts.map(
			({ name, destination }) =>
				this.#hosts.find((host) => host.name === name) ?? {
					name,
					remote: destination !== null,
					found: { kind: "checking" },
				},
		);
		this.#tellHosts();
		const now = Date.now();
		await Promise.all(
			hosts
				.filter(({ name }) => all || (this.#due.get(name) ?? 0) <= now)
				.map(async ({ name, destination }) => {
					const remote = destination !== null;
					const ran = await this.#run(["--host", name, "ls", "--json"], remote ? REMOTE_LIMIT : LOCAL_LIMIT);
					let found = foundOf(ran);
					if (found.kind === "unknown" && destination !== null) {
						const asked = await this.#ssh([...SSH, "--", destination, "true"], SSH_LIMIT);
						found = { kind: "unknown", signIn: signInOf(asked.out + asked.err) };
					}
					const every = !remote ? LOCAL_EVERY : found.kind === "vms" ? REMOTE_EVERY : FAILED_EVERY;
					// A little early, so the timer's next turn finds it due.
					this.#due.set(name, Date.now() + every - 5_000);
					this.#hosts = this.#hosts.map((host) => (host.name === name ? { ...host, found } : host));
					this.#tellHosts();
				}),
		);
	}

	#tellHosts(): void {
		this.#tell({ kind: "hosts", hosts: this.#hosts });
	}

	#tell(status: Status): void {
		if (!this.#closed) this.#show(status);
	}
}

function foundOf({ ok, out }: Ran): Host["found"] {
	try {
		if (ok) return { kind: "vms", vms: vmsOf(out) };
	} catch {}
	return { kind: "unknown", signIn: null };
}

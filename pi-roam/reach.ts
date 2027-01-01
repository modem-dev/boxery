// Why a host can't be checked, from what ssh, Boxery and Tailscale on this device say: read, never changed, and unknown
// where none of them says. Tailscale is optional.
import { lookup } from "node:dns/promises";
import { accessSync, constants } from "node:fs";
import { isIP } from "node:net";
import { delimiter, join } from "node:path";
import type { Ran, Run } from "./boxery.ts";
import type { Unknown } from "./contract.ts";

type Why = Unknown["why"];

const ASK_LIMIT = 4_000;
const LOOKUP_LIMIT = 3_000;
/** Hosts checked together share one answer. */
const ANSWER_FOR = 2_000;
const LONGEST = 300;
/** Where a machine whose key expired is let in again. */
const MACHINES = "https://login.tailscale.com/admin/machines";

export function unknown(why: Why, rest: Partial<Pick<Unknown, "link" | "since" | "detail">> = {}): Unknown {
	return { kind: "unknown", why, link: null, since: null, detail: null, checking: false, ...rest };
}

/** The sign-in page Tailscale names, only ever its own. */
export function signInOf(text: string): string | null {
	return /https:\/\/login\.tailscale\.com\/a\/[A-Za-z0-9]+(?![^\s])/.exec(text)?.[0] ?? null;
}

/** Whether ssh has named a sign-in page and now waits for it. The line's end is in, so the address is whole. */
export function waitsForSignIn(text: string): boolean {
	return /https:\/\/login\.tailscale\.com\/a\/[A-Za-z0-9]+\s/.test(text);
}

const SSH_SAYS: readonly (readonly [RegExp, Why])[] = [
	[/Tailscale SSH requires an additional check|https:\/\/login\.tailscale\.com\/a\//, "sign-in"],
	[/Host key verification failed|HOST IDENTIFICATION HAS CHANGED|host key is known/i, "host-key"],
	[/Permission denied|Too many authentication failures|policy does not permit/i, "denied"],
	[/Could not resolve hostname/i, "no-name"],
	[/Connection refused/i, "refused"],
	[/No route to host|Network is unreachable|Host is down/i, "no-route"],
	[/timed out/i, "no-answer"],
];

/** Why ssh couldn't log in, in a word where its own say. */
export function sshWhy({ out, err, late }: Ran): Unknown {
	const text = err + out;
	const why = SSH_SAYS.find(([says]) => says.test(text))?.[1] ?? (late === true ? "no-answer" : "unknown");
	return unknown(why, { detail: lastWords(text) });
}

/** Why Boxery gave no list, on a host ssh reaches or on this device. */
export function boxeryWhy({ out, err, ok, late }: Ran, remote: boolean): Unknown {
	const detail = lastWords(err) ?? (ok ? null : lastWords(out));
	if (late === true) return unknown("boxery-slow", { detail });
	if (remote && /boxery-host\W*\s*(?:command )?(?:not found|No such file)/i.test(err))
		return unknown("no-boxery", { detail });
	return unknown("boxery-failed", { detail });
}

/** The last line that says something, without a sign-in page: that one may be over. */
function lastWords(text: string): string | null {
	const lines = text
		.split("\n")
		.map((line) => line.replace(/https:\/\/login\.tailscale\.com\/\S*/g, "").trim())
		.filter((line) => line !== "" && !/^(?:#|\*\*|@@|Pseudo-terminal)/.test(line));
	return lines.at(-1)?.slice(0, LONGEST) ?? null;
}

const APP = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

/** Tailscale's command, where there is one. */
export function findTailscale(path = process.env.PATH ?? ""): string | undefined {
	const folders = [...path.split(delimiter).filter(Boolean), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];
	return [...folders.map((folder) => join(folder, "tailscale")), APP].find((file) => {
		try {
			accessSync(file, constants.X_OK);
			return true;
		} catch {
			return false;
		}
	});
}

/** The app's own command opens the app instead, unless told it is the command. */
export const TAILSCALE_ENV = { TAILSCALE_BE_CLI: "1" };

type Peer = {
	DNSName?: string;
	TailscaleIPs?: string[] | null;
	Online?: boolean;
	LastSeen?: string;
	Expired?: boolean;
	KeyExpiry?: string;
};
type TailscaleStatus = {
	BackendState?: string;
	AuthURL?: string;
	Self?: { Online?: boolean } | null;
	Peer?: Record<string, Peer> | null;
};
type At = { readonly name: string; readonly addresses: readonly string[] };

/** What Tailscale on this device says of the hosts reached through it. */
export class Tailscale {
	readonly #run: Run;
	readonly #ssh: Run;
	readonly #addresses: (name: string) => Promise<readonly string[]>;
	readonly #seen: Set<string>;
	readonly #learned = new Set<string>();
	#last: { readonly at: number; readonly answer: Promise<TailscaleStatus | undefined> } | undefined;

	/**
	 * `ssh` only reads its configuration (`-G`): which machine a destination means. `seen` keeps the destinations once
	 * seen in the tailnet: signed out, Tailscale no longer lists them.
	 */
	constructor(run: Run, ssh: Run, seen: Set<string> = new Set(), addresses = addressesOf) {
		this.#seen = seen;
		this.#run = run;
		this.#ssh = ssh;
		this.#addresses = addresses;
	}

	/** Why `destination` can't be reached, where Tailscale knows; undefined for a host outside it. */
	async why(destination: string): Promise<Unknown | undefined> {
		try {
			const [at, status] = await Promise.all([this.#at(destination), this.#status()]);
			return at === undefined || status === undefined ? undefined : this.#explain(destination, at, status);
		} catch {
			return undefined;
		}
	}

	/** Notes once, while `destination` can be reached, whether that is through Tailscale. */
	learn(destination: string): void {
		if (this.#learned.has(destination)) return;
		this.#learned.add(destination);
		void this.why(destination);
	}

	#explain(destination: string, { name, addresses }: At, status: TailscaleStatus): Unknown | undefined {
		const peers = Object.values(status.Peer ?? {});
		const peer = peers.find(({ TailscaleIPs }) => TailscaleIPs?.some((ip) => addresses.includes(ip)));
		if (peer !== undefined) this.#seen.add(destination);
		const down = status.BackendState === "Stopped" ? "tailscale-off" : "tailscale-signed-out";
		if (status.BackendState === "Stopped" || status.BackendState === "NeedsLogin") {
			// Its names don't resolve now; an address elsewhere is another way to the host.
			const through =
				addresses.length > 0
					? peer !== undefined || addresses.some(inTailnet)
					: this.#seen.has(destination) || name.endsWith(".ts.net") || peers.some((each) => isNamed(each, name));
			return through ? unknown(down, { link: signInOf(status.AuthURL ?? "") }) : undefined;
		}
		// Without a network of its own, this device knows nothing new of the others.
		if (status.BackendState !== "Running" || status.Self?.Online === false || peer === undefined) return undefined;
		const expires = timeOf(peer.KeyExpiry);
		if (peer.Expired === true || (expires !== null && expires < Date.now()))
			return unknown("key-expired", { link: MACHINES });
		return peer.Online === false ? unknown("offline", { since: timeOf(peer.LastSeen) }) : undefined;
	}

	#status(): Promise<TailscaleStatus | undefined> {
		if (this.#last === undefined || this.#last.at + ANSWER_FOR < Date.now())
			this.#last = { at: Date.now(), answer: this.#read() };
		return this.#last.answer;
	}

	async #read(): Promise<TailscaleStatus | undefined> {
		const { ok, out, err } = await this.#run(["status", "--json"], ASK_LIMIT);
		if (ok) return JSON.parse(out) as TailscaleStatus;
		// The command is there, what answers it isn't running.
		return /is Tailscale running|failed to connect to local/i.test(err) ? { BackendState: "Stopped" } : undefined;
	}

	/** Where ssh goes; undefined through another host, which finds the machine itself. */
	async #at(destination: string): Promise<At | undefined> {
		const { ok, out } = await this.#ssh(["-G", "--", destination], ASK_LIMIT);
		const said = (key: string) => new RegExp(`^${key} (.+)$`, "m").exec(out)?.[1];
		const name = said("hostname")?.toLowerCase().replace(/\.$/, "");
		const through = [said("proxyjump"), said("proxycommand")].some(
			(proxy) => proxy !== undefined && proxy !== "none",
		);
		if (!ok || name === undefined || through) return undefined;
		return { name, addresses: isIP(name) ? [name] : await this.#addresses(name) };
	}
}

async function addressesOf(name: string): Promise<readonly string[]> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<[]>((done) => {
		timer = setTimeout(() => done([]), LOOKUP_LIMIT);
	});
	const found = lookup(name, { all: true }).then(
		(all) => all.map(({ address }) => address),
		() => [],
	);
	return Promise.race([found, late]).finally(() => clearTimeout(timer));
}

function isNamed({ DNSName }: Peer, name: string): boolean {
	const full = DNSName?.toLowerCase().replace(/\.$/, "") ?? "";
	return full !== "" && (full === name || full.split(".")[0] === name);
}

/** The addresses Tailscale gives out. */
function inTailnet(ip: string): boolean {
	const [a, b] = ip.split(".").map(Number);
	return ip.startsWith("fd7a:115c:a1e0:") || (a === 100 && b !== undefined && b >= 64 && b < 128);
}

/** Go's zero time, for never, is far before 1970. */
function timeOf(text: string | undefined): number | null {
	const at = Date.parse(text ?? "");
	return at > 0 ? at : null;
}

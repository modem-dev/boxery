// Why a host can't be checked and how it comes back, with stand-ins for the boxery, ssh and tailscale commands.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { owner, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { forget, type Memory, type Ran, runner, Watcher } from "../boxery.ts";
import { BoxeryStatus, type Host, type Status, type Unknown } from "../contract.ts";
import { boxeryWhy, sshWhy, Tailscale } from "../reach.ts";

const PAGE = "https://login.tailscale.com/a/ab12cd";
const ASKS = `# Tailscale SSH requires an additional check.\n# To authenticate, visit: ${PAGE}\n`;
const TIMED_OUT = "ssh: connect to host tower port 22: Operation timed out\n";

const ran = (err: string, rest: Partial<Ran> = {}): Ran => ({ ok: false, out: "", err, ...rest });

it("says why ssh failed in its own words, and nothing it doesn't know", () => {
	for (const [says, why] of [
		[TIMED_OUT, "no-answer"],
		["ssh: connect to host tower port 22: Connection refused", "refused"],
		["ssh: connect to host tower port 22: No route to host", "no-route"],
		["ssh: Could not resolve hostname tower: nodename nor servname provided, or not known", "no-name"],
		["me@tower: Permission denied (publickey).", "denied"],
		["tailscale: tailnet policy does not permit you to SSH to this node", "denied"],
		["No ED25519 host key is known for tower.\nHost key verification failed.", "host-key"],
		["kex_exchange_identification: read: Connection reset by peer", "unknown"],
		["", "unknown"],
	] as const)
		assert.equal(sshWhy(ran(says)).why, why, says);
	assert.equal(sshWhy(ran("", { late: true })).why, "no-answer");
	// At the limit, its page is over with it.
	assert.deepEqual(
		[sshWhy(ran(ASKS, { late: true }))].map(({ why, link, detail }) => [why, link, detail]),
		[["sign-in", null, null]],
	);
	assert.equal(sshWhy(ran(`hello\n${TIMED_OUT}`)).detail, TIMED_OUT.trim());
});

it("tells a missing Boxery from one that fails or is slow", () => {
	const missing = ran("env: '/home/me/.local/bin/boxery-host': No such file or directory");
	assert.equal(boxeryWhy(missing, true).why, "no-boxery");
	assert.equal(boxeryWhy(ran("boxery-host: node not found (need Node >= 22.13)"), true).why, "boxery-failed");
	assert.equal(boxeryWhy(ran("", { late: true }), true).why, "boxery-slow");
	assert.equal(boxeryWhy({ ok: true, out: "not json", err: "" }, true).detail, null);
});

const PEER = {
	DNSName: "tower.tail1.ts.net.",
	TailscaleIPs: ["100.64.0.1"],
	Online: true,
	LastSeen: "0001-01-01T00:00:00Z",
};
const SEEN = "2026-03-04T05:06:07.8Z";

/** What Tailscale says of "me@tower", given its status and where the name leads. */
function asked(status: object | Ran, { addresses = ["100.64.0.1"], config = "hostname tower\n" } = {}) {
	const answer = "err" in status ? status : { ok: true, out: JSON.stringify(status), err: "" };
	return new Tailscale(
		async () => answer,
		async () => ({ ok: true, out: config, err: "" }),
		new Set(),
		async () => addresses,
	);
}
const running = (peer: object, more: object = {}) => ({
	BackendState: "Running",
	Self: { Online: true },
	Peer: { key: { ...PEER, ...peer } },
	...more,
});

it("explains only hosts reached through Tailscale, and only what it says", async () => {
	const why = async (...args: Parameters<typeof asked>) => {
		const found = await asked(...args).why("me@tower");
		return found && [found.why, found.link, found.since];
	};
	const offline = { Online: false, LastSeen: SEEN };
	assert.deepEqual(await why(running(offline)), ["offline", null, Date.parse(SEEN)]);
	assert.deepEqual(await why(running({ Online: false })), ["offline", null, null], "never seen");
	const expired = ["key-expired", "https://login.tailscale.com/admin/machines", null];
	assert.deepEqual(await why(running({ ...offline, Expired: true })), expired);
	assert.deepEqual(await why(running({ ...offline, KeyExpiry: "2020-01-01T00:00:00Z" })), expired);
	assert.equal(await why(running({})), undefined, "online");
	assert.equal(await why(running(offline), { addresses: ["192.168.1.9"] }), undefined, "another of that name");
	assert.equal(await why(running(offline, { Self: { Online: false } })), undefined, "this device is offline");
	for (const proxy of ["proxyjump gate", "proxycommand nc %h 22"])
		assert.equal(await why(running(offline), { config: `hostname tower\n${proxy}\n` }), undefined, proxy);
	// Stopped or signed out, its names lead nowhere.
	const none = { addresses: [] };
	assert.deepEqual(await why({ ...running({}), BackendState: "Stopped" }, none), ["tailscale-off", null, null]);
	const signedOut = { BackendState: "NeedsLogin", AuthURL: PAGE, Peer: null };
	const full = { ...none, config: "hostname tower.tail1.ts.net\n" };
	assert.deepEqual(await why(signedOut, full), ["tailscale-signed-out", PAGE, null]);
	assert.deepEqual(await why({ ...signedOut, AuthURL: "https://evil.example/a/x1" }, full), [
		"tailscale-signed-out",
		null,
		null,
	]);
	assert.equal(await why(signedOut, none), undefined, "a name that may be anyone's");
	assert.equal(await why(signedOut, { addresses: ["192.168.1.9"] }), undefined, "on the local network");
	const dead = ran("failed to connect to local Tailscale service; is Tailscale running?");
	assert.deepEqual(await why(dead, full), ["tailscale-off", null, null]);
	assert.equal(await why(ran("no such flag"), full), undefined);
	assert.equal(await why({ ok: true, out: "not json", err: "" }, full), undefined);
});

it("remembers a host seen through Tailscale once it is signed out", async () => {
	let status: object = running({});
	let addresses = ["100.64.0.1"];
	const tailscale = new Tailscale(
		async () => ({ ok: true, out: JSON.stringify(status), err: "" }),
		async () => ({ ok: true, out: "hostname tower\n", err: "" }),
		new Set(),
		async () => addresses,
	);
	assert.equal(await tailscale.why("me@tower"), undefined);
	status = { BackendState: "NeedsLogin", Peer: null };
	addresses = [];
	await new Promise((done) => setTimeout(done, 2_100));
	assert.equal((await tailscale.why("me@tower"))?.why, "tailscale-signed-out");
});

/** Real processes from here on: each stand-in command notes its call and follows the files in `at`. */
let at: string;
let memory: Memory;
let watcher: Watcher | undefined;
let last: Status | undefined;
let shown: Status[];

const HOST = JSON.stringify([{ name: "tower", destination: "me@tower", default: true, same_as: [] }]);
const SCRIPTS = {
	boxery: `case "$*" in
"host ls --json") echo '${HOST}';;
*) [ -f ${"$"}D/up ] && echo '[{"name":"a","state":"running"}]' || { cat ${"$"}D/boxery-says >&2; exit 1; };;
esac`,
	// Asks for a sign-in, a piece of the address at a time, and waits for it as Tailscale's does.
	ssh: `case "$*" in
-G*) echo "hostname $(cat $D/name)"; echo "told name" >> $D/asked;;
*) [ -f $D/up ] || [ -f $D/ssh-ok ] && exit 0
[ -f $D/ssh-says ] && { cat $D/ssh-says >&2; exit 255; }
printf '# To authenticate, visit: https://login.tailscale.com/a/ab' >&2; sleep 0.1; echo "$(wc -l < $D/asked | tr -d ' ')" >&2
echo $$ > $D/pid
while [ ! -f $D/up ] && [ ! -f $D/denied ]; do sleep 0.05; done
[ -f $D/up ];;
esac`,
	tailscale: `cat $D/status 2>/dev/null || exit 1
echo "told status" >> $D/asked`,
};

beforeEach(async () => {
	at = await mkdtemp(join(tmpdir(), "reach-"));
	memory = new Map();
	shown = [];
	for (const [name, script] of Object.entries(SCRIPTS)) {
		await writeFile(join(at, name), `#!/bin/sh\nD="${at}"\necho "${name} $*" >> "$D/asked"\n${script}\n`);
		await chmod(join(at, name), 0o755);
	}
	await put("boxery-says");
	await put("name", "tower.tail1.ts.net");
});
afterEach(async () => {
	watcher?.close();
	forget(memory);
	await rm(at, { recursive: true, force: true });
});

const put = (file: string, text = "") => writeFile(join(at, file), text);
function watch(tailscale = true): Watcher {
	watcher?.close();
	const command = (name: string) => runner(join(at, name));
	watcher = new Watcher(
		command("boxery"),
		command("ssh"),
		(now) => {
			last = now;
			shown.push(now);
		},
		memory,
		tailscale
			? new Tailscale(command("tailscale"), command("ssh"), new Set(), async () => ["100.64.0.1"])
			: undefined,
	);
	return watcher;
}
const found = () => (last?.kind === "hosts" ? last.hosts[0]?.found : undefined);
function why(): Unknown {
	const now = found();
	assert.ok(now?.kind === "unknown", JSON.stringify(now));
	return now;
}
/** As if the last check was long enough ago for another. */
function later(): void {
	const known = memory.get("tower");
	assert.ok(known);
	memory.set("tower", { ...known, at: Date.now() - 11_000 });
}
/** How often a login was tried, or what `of` names. */
const calls = async (of = "ssh -o") =>
	(await readFile(join(at, "asked"), "utf8")).split("\n").filter((line) => line.startsWith(of)).length;
async function until(holds: () => boolean): Promise<void> {
	for (let tries = 0; tries < 100 && !holds(); tries++) await new Promise((done) => setTimeout(done, 50));
	assert.ok(holds(), JSON.stringify(last));
}

it("offers the sign-in page while ssh waits for it, and lists the VMs by itself once signed in", async () => {
	const watching = watch();
	await watching.check(false);
	assert.deepEqual([why().why, /\/a\/ab\d+$/.test(why().link ?? "")], ["sign-in", true], "whole, though in pieces");
	const { link } = why();
	// A person's refresh or another press leaves the page they may be on.
	await watching.check(true);
	await watching.retry("tower");
	assert.deepEqual([await calls(), why().link], [1, link]);
	later();
	await put("up");
	await until(() => found()?.kind === "vms");
	assert.equal(await calls(), 1, "no login but that one");
	assert.equal(memory.get("tower")?.login, undefined);
});

it("takes the page off once ssh stops waiting, and gets a new one when asked", async (t) => {
	const watching = watch();
	await watching.check(false);
	const old = why().link;
	await put("denied");
	await until(() => why().link === null);
	assert.equal(why().why, "sign-in");
	assert.equal(await calls(), 1, "none is asked for by itself");
	await rm(join(at, "denied"));
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 11_000 });
	await watching.retry("tower");
	assert.ok(why().link !== null && why().link !== old);
	assert.equal(await calls(), 2);
});

it("keeps the sign-in over a page closed and opened again, as a phone does", async () => {
	await watch().check(false);
	const { link } = why();
	const again = watch();
	await again.check(false);
	assert.deepEqual([why().link, await calls()], [link, 1]);
	watcher?.close();
	await put("up");
	await until(() => memory.get("tower")?.signedIn === true);
	later();
	await watch().check(false);
	assert.equal(found()?.kind, "vms");
	// The plugin's end ends the ssh too.
	await rm(join(at, "up"));
	memory.clear();
	await watch().check(false);
	const over = memory.get("tower")?.login?.over;
	assert.ok(over);
	forget(memory);
	await over;
});

it("tries once however often a person presses, and not again at once", async (t) => {
	await put("ssh-says", TIMED_OUT);
	const watching = watch(false);
	await watching.check(false);
	assert.deepEqual([why().why, why().checking, await calls()], ["no-answer", false, 1]);
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
	const presses = [1, 2, 3].map(() => watching.retry("tower"));
	assert.equal(why().checking, true);
	await new Promise((done) => setImmediate(done));
	assert.equal(await calls(), 1, "not within ten seconds");
	t.mock.timers.tick(10_000);
	await Promise.all(presses);
	assert.deepEqual([why().checking, await calls()], [false, 2]);
	assert.equal(await calls("boxery --host"), 2, "Boxery's own ssh may get through");
});

it("says a host is offline without more logins, and checks it once it is back", async () => {
	await put("ssh-says", TIMED_OUT);
	const status = (peer: object) => put("status", JSON.stringify(running(peer)));
	await status({ Online: false, LastSeen: SEEN });
	const watching = watch();
	await watching.check(false);
	assert.deepEqual([why().why, why().since], ["offline", Date.parse(SEEN)]);
	await new Promise((done) => setTimeout(done, 2_100));
	await status({ Online: false, LastSeen: "2026-03-04T06:00:00Z" });
	await watching.check(false);
	assert.deepEqual([why().since, await calls()], [Date.parse("2026-03-04T06:00:00Z"), 1]);
	assert.equal(why().detail, TIMED_OUT.trim());
	await new Promise((done) => setTimeout(done, 2_100));
	// Long enough ago for another login.
	later();
	await status({});
	await rm(join(at, "ssh-says"));
	await put("up");
	await watching.check(false);
	assert.equal(found()?.kind, "vms");
});

it("drops the sign-in page of a host that went off, and picks up one that flaps", async () => {
	const status = (peer: object) => put("status", JSON.stringify(running(peer)));
	await status({});
	const watching = watch();
	await watching.check(false);
	const over = memory.get("tower")?.login?.over;
	assert.ok(why().link !== null && over);
	await status({ Online: false, LastSeen: SEEN });
	await new Promise((done) => setTimeout(done, 2_100));
	await watching.check(false);
	assert.deepEqual([why().why, why().link, why().since], ["offline", null, Date.parse(SEEN)]);
	await over;
	assert.equal(why().why, "offline");
	// Boxery fails as the host goes, and ssh gets through as it comes back.
	memory.clear();
	let lists = 0;
	const flapping = new Watcher(
		async (args) => {
			if (args[0] === "host") return { ok: true, out: HOST, err: "" };
			return ++lists === 1 ? ran("", { late: true }) : { ok: true, out: "[]", err: "" };
		},
		async () => ({ ok: true, out: "", err: "" }),
		(now) => {
			last = now;
		},
	);
	await flapping.check(false);
	flapping.close();
	assert.equal(found()?.kind, "vms");
});

it("believes a host that answers over what Tailscale says, and works without Tailscale", async () => {
	await put("ssh-says", "ssh: connect to host tower port 22: Connection refused");
	await put("status", JSON.stringify(running({ Online: false, LastSeen: SEEN })));
	await watch().check(false);
	assert.equal(why().why, "refused");
	for (const [says, reason] of [
		["ssh: connect to host tower port 22: Connection refused", "refused"],
		["me@tower: Permission denied (publickey).", "denied"],
		[undefined, "boxery-failed"],
	] as const) {
		memory.clear();
		if (says !== undefined) await put("ssh-says", says);
		else await Promise.all([put("ssh-ok"), put("boxery-says", "no backend")]);
		await put("status", JSON.stringify(running({ Online: false, LastSeen: SEEN })));
		await watch().check(false);
		const { detail } = why();
		const before = await calls();
		await watch().check(false);
		assert.deepEqual([why().why, why().detail, await calls()], [reason, detail, before], "its word is the older one");
		assert.ok(detail);
		// Seen after the host answered: it went off since.
		const LastSeen = new Date(Date.now() + 1_000).toISOString();
		await put("status", JSON.stringify(running({ Online: false, LastSeen })));
		await watch().check(false);
		assert.equal(why().why, "offline");
	}
	await rm(join(at, "ssh-ok"));
	memory.clear();
	await put("ssh-says", TIMED_OUT);
	await rm(join(at, "status"));
	await watch().check(false);
	assert.equal(why().why, "no-answer", "its command fails");
	memory.clear();
	await watch(false).check(false);
	assert.equal(why().why, "no-answer", "it isn't there");
});

it("says what Boxery there says where ssh gets through", async () => {
	await put("boxery-says", "env: '/home/me/.local/bin/boxery-host': No such file or directory");
	const reached = { ok: true, out: "", err: "" };
	const plain = new Watcher(
		runner(join(at, "boxery")),
		async () => reached,
		(now) => {
			last = now;
		},
	);
	await plain.check(false);
	plain.close();
	assert.equal(why().why, "no-boxery");
	assert.match(why().detail ?? "", /No such file/);
});

it("believes Boxery's own ssh where this one fails, as where there is none", async () => {
	let up = false;
	let lists = 0;
	const watching = new Watcher(
		async (args) => {
			if (args[0] === "host") return { ok: true, out: HOST, err: "" };
			lists++;
			return up ? { ok: true, out: "[]", err: "" } : ran("");
		},
		runner("/nowhere/ssh"),
		(now) => {
			last = now;
		},
		memory,
	);
	await watching.check(false);
	assert.deepEqual([why().why, lists], ["unknown", 1]);
	later();
	await watching.retry("tower");
	assert.deepEqual([why().why, lists], ["unknown", 2]);
	assert.match(why().detail ?? "", /nowhere.*(?:not found|No such file)/);
	up = true;
	later();
	await watching.retry("tower");
	watching.close();
	assert.equal(found()?.kind, "vms");
});

it("pauses too after a sign-in that changed nothing", async () => {
	let logins = 0;
	const watching = new Watcher(
		async (args) => (args[0] === "host" ? { ok: true, out: HOST, err: "" } : ran("")),
		async () => {
			logins++;
			const rest = new Promise<Ran>((done) => setTimeout(done, 5, { ok: true, out: "", err: "" }));
			return ran(ASKS, { rest });
		},
		(now) => {
			last = now;
		},
		memory,
	);
	await watching.check(false);
	await new Promise((done) => setTimeout(done, 300));
	watching.close();
	assert.equal(logins, 1);
});

const gone = (pid: number) => {
	try {
		process.kill(pid, 0);
		return false;
	} catch {
		return true;
	}
};
/** The waiting ssh, once there is another than `before`. */
async function waiting(before = 0): Promise<number> {
	for (let tries = 0; tries < 200; tries++) {
		const pid = Number(await readFile(join(at, "pid"), "utf8").catch(() => ""));
		if (pid > 0 && pid !== before) return pid;
		await new Promise((done) => setTimeout(done, 50));
	}
	return assert.fail("no ssh waits");
}

it("leaves no ssh waiting when its process is killed", async () => {
	const code = `import { runner } from ${JSON.stringify(new URL("../boxery.ts", import.meta.url).href)};
await runner(${JSON.stringify(join(at, "ssh"))})(["-o"], 60000);`;
	const server = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: "ignore" });
	const pid = await waiting();
	assert.ok(!gone(pid));
	server.kill("SIGKILL");
	await until(() => gone(pid));
});

it(
	"on a server: ends the waiting ssh at an apply and a stop, and remembers who is in the tailnet",
	{ timeout: 60_000 },
	async () => {
		const ROOT = fileURLToPath(new URL("../", import.meta.url));
		const PATH = process.env.PATH;
		// Not below node_modules: an apply takes nothing there for changed.
		const copy = join(at, "plugin");
		await mkdir(copy);
		let server: TestServer | undefined;
		try {
			for (const file of await readdir(ROOT))
				if (/\.(?:json|tsx?|css)$/.test(file)) await cp(join(ROOT, file), join(copy, file));
			const facet = (await readFile(join(copy, "server.ts"), "utf8")).replace("/usr/bin/ssh", join(at, "ssh"));
			await writeFile(join(copy, "server.ts"), facet);
			process.env.PATH = `${at}:${PATH}`;
			const t = await testServer({ plugins: [copy] }, context);
			server = t;
			/** A page of the owner's that shows the list until `seen`. */
			const page = async (seen: (now: Host["found"] | undefined) => boolean, refresh = false) => {
				const client = await t.client(await owner(t, context), context);
				try {
					await client.root(async (ctx) => {
						const held = await ctx.get(BoxeryStatus, {});
						if (refresh) await held.refresh(ctx);
						for (let tries = 0; tries < 300; tries++) {
							last = held.status.value;
							if (seen(found())) return;
							await new Promise((done) => setTimeout(done, 50));
						}
						assert.fail(JSON.stringify(last));
					}, context);
				} finally {
					await client.close(context);
				}
			};
			const signIn = (now: Host["found"] | undefined) => now?.kind === "unknown" && now.link !== null;
			await put("name", "100.64.0.1");
			await put("status", JSON.stringify(running({})));
			await put("up");
			await page((now) => now?.kind === "vms");
			// Both answers are out before they change: the plugin learns from the two together where the host is.
			for (const told of ["told name", "told status"]) {
				for (let tries = 0; tries < 200 && (await calls(told)) === 0; tries++)
					await new Promise((done) => setTimeout(done, 50));
				assert.ok((await calls(told)) > 0, told);
			}
			await put("name", "tower");
			await put("status", JSON.stringify({ BackendState: "NeedsLogin", Peer: null }));
			await put("ssh-says", "ssh: Could not resolve hostname tower: not known");
			await rm(join(at, "up"));
			await new Promise((done) => setTimeout(done, 2_100));
			await page((now) => now?.kind === "unknown" && now.why === "tailscale-signed-out", true);

			await rm(join(at, "ssh-says"));
			await put("status", JSON.stringify(running({})));
			// Code, as a comment builds the same.
			await writeFile(join(copy, "server.ts"), `${facet}console.debug("applied");\n`);
			await t.apply(context);
			await page(signIn);
			const first = await waiting();
			assert.ok(!gone(first), "over the page's end");
			await writeFile(join(copy, "server.ts"), `${facet}console.debug("applied again");\n`);
			await t.apply(context);
			await until(() => gone(first));
			await page(signIn);
			const second = await waiting(first);
			assert.ok(!gone(second));
			await t.stop(context);
			await until(() => gone(second));
		} finally {
			process.env.PATH = PATH;
			await server?.close(context);
		}
	},
);

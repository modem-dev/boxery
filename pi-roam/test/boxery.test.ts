import assert from "node:assert/strict";
import { it } from "node:test";
import { findBoxery, hostsOf, type Memory, type Ran, runner, vmsOf, Watcher } from "../boxery.ts";
import type { Host, Status } from "../contract.ts";
import { lastUse, namedIn, workIn } from "../last-use.ts";
import { signInOf } from "../reach.ts";

const ok = (value: unknown): Ran => ({ ok: true, out: JSON.stringify(value), err: "" });
const HOSTS = [
	{ name: "tower", destination: "me@tower", default: false, same_as: [] },
	{ name: "local", destination: "local", same_as: [] },
];

it("reads listings: running first, one name per host", () => {
	const vms = vmsOf(
		JSON.stringify([
			{ name: "a", state: "shut off" },
			{ name: "b", state: "idle", cpus: 4, mem: 8192 },
		]),
	);
	assert.deepEqual(
		vms.map(({ name, running }) => [name, running]),
		[
			["b", true],
			["a", false],
		],
	);
	const named = [
		{ name: "laptop", destination: "local", default: false, same_as: ["local"] },
		HOSTS[0],
		{ name: "local", destination: "local", default: true, same_as: ["laptop"] },
	];
	assert.deepEqual(hostsOf(JSON.stringify(named)), [
		{ name: "local", aliases: ["laptop"], default: true, destination: null },
		{ name: "tower", aliases: [], default: false, destination: "me@tower" },
	]);
	assert.equal(signInOf("visit: https://login.tailscale.com/a/ab12\n"), "https://login.tailscale.com/a/ab12");
	assert.equal(signInOf("https://evil.example/a/ab12"), null);
});

it("keeps a pool VM's lease", () => {
	const lease = { state: "leased", holder: "sam@mac", expires_at: 1793462400 };
	const [vm] = vmsOf(JSON.stringify([{ name: "pool1", state: "running", desktop: true, lease }]));
	assert.deepEqual(vm?.lease, { state: "leased", holder: "sam@mac", until: 1793462400_000 });
	assert.equal(vm?.desktop, true);
});

it("keeps who made a VM and when it was last connected to, where the host says", () => {
	const record = { created_by: "sam@mac via pi", created_at: 1798394606, last_connected_at: 1798395443 };
	const [told, untold] = vmsOf(
		JSON.stringify([
			{ name: "a", state: "running", ...record },
			{ name: "b", state: null },
		]),
	);
	assert.deepEqual(
		[told?.madeBy, told?.madeAt, told?.connectedAt],
		["sam@mac via pi", 1798394606_000, 1798395443_000],
	);
	assert.deepEqual([untold?.madeBy, untold?.madeAt, untold?.connectedAt], [null, null, null]);
	const agents = [undefined, null, { name: 7, session: {} }, { name: "pi", session: "s1", label: "", later: true }];
	assert.deepEqual(
		agents.map((agent) => vmsOf(JSON.stringify([{ name: "a", state: null, agent }]))[0]?.agent),
		[null, null, null, { name: "pi", session: "s1", label: null, later: true }],
	);
});

it("ends a stuck command with its children at the limit", async () => {
	const started = Date.now();
	assert.equal((await runner("/bin/sh")(["-c", "sleep 20 & sleep 20"], 200)).ok, false);
	assert.ok(Date.now() - started < 2_000);
});

it("keeps a host it can't reach unknown, and leaves it alone until asked", async () => {
	const calls: string[] = [];
	let last: Status | undefined;
	const watcher = new Watcher(
		async (args) => {
			calls.push(args.join(" "));
			if (args[0] === "host") return ok(HOSTS);
			if (args[1] === "local") return ok([{ name: "a", state: "running" }]);
			return { ok: false, out: "", err: "" };
		},
		async () => ({ ok: false, out: "", err: "visit: https://login.tailscale.com/a/x1" }),
		(status) => {
			last = status;
		},
	);
	const tries = () => calls.filter((call) => call.startsWith("--host tower")).length;
	await watcher.check(false);
	assert.ok(last?.kind === "hosts");
	const found = last.hosts[0]?.found;
	// This ssh ended, and its page with it.
	assert.ok(found?.kind === "unknown" && found.why === "sign-in" && found.link === null);
	assert.equal(last.hosts[1]?.found.kind, "vms");
	await watcher.check(false);
	assert.equal(tries(), 1);
});

it("starts afresh with a host that was removed or moved, and remembers a failed one", async () => {
	let hosts: unknown[] = HOSTS.slice(0, 1);
	let tries = 0;
	const run = async (args: readonly string[]) => {
		if (args[0] === "host") return ok(hosts);
		tries++;
		return { ok: false, out: "", err: "" };
	};
	const ssh = async () => ({ ok: false, out: "", err: "" });
	const memory: Memory = new Map();
	await new Watcher(run, ssh, () => {}, memory).check(false);
	const again = new Watcher(run, ssh, () => {}, memory);
	await again.check(false);
	assert.equal(tries, 1, "a page opened again leaves it alone");
	hosts = [{ ...HOSTS[0], destination: "me@elsewhere" }];
	await again.check(false);
	assert.equal(tries, 2, "moved");
	hosts = [];
	await again.check(false);
	hosts = HOSTS.slice(0, 1);
	await again.check(false);
	assert.equal(tries, 3, "removed and added again");
});

it("doesn't show an old listing as current when opened again later", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
	const memory: Memory = new Map();
	const run = async (args: readonly string[]) =>
		ok(args[0] === "host" ? HOSTS.slice(1) : [{ name: "a", state: "running" }]);
	const shown: (string | undefined)[] = [];
	const open = () =>
		new Watcher(run, run, (now) => shown.push(now.kind === "hosts" ? now.hosts[0]?.found.kind : now.kind), memory);
	await open().check(false);
	t.mock.timers.tick(30_000);
	await open().check(false);
	t.mock.timers.tick(3_600_000);
	await open().check(false);
	assert.deepEqual(shown, ["checking", "vms", "vms", "vms", "checking", "vms"]);
});

it("runs and shows nothing more once closed", async () => {
	const calls: string[] = [];
	const shown: Status[] = [];
	const watcher = new Watcher(
		async (args) => {
			calls.push(args.join(" "));
			watcher.close();
			return ok(HOSTS);
		},
		async () => ({ ok: false, out: "", err: "" }),
		(status) => shown.push(status),
	);
	await watcher.check(false);
	await watcher.check(true);
	assert.deepEqual([calls, shown], [["host ls --json"], []]);
	const closing = new AbortController();
	const started = Date.now();
	const running = runner("/bin/sh")(["-c", "sleep 20"], 20_000, closing.signal);
	closing.abort();
	assert.equal((await running).ok, false);
	assert.ok(Date.now() - started < 2_000);
});

const NAMES = new Set(["shot", "demo"]);

it("finds work in a VM, in the forms agents write", () => {
	assert.deepEqual(workIn("cd x && boxery --host tower run shot npm test", NAMES), {
		host: "tower",
		vm: "shot",
		cli: true,
	});
	assert.deepEqual(workIn("boxery ssh shot@tower", NAMES), { host: "tower", vm: "shot", cli: true });
	for (const [script, vm] of [
		["ssh -t demo.boxery uptime", "demo"],
		["boxery cp ./a shot:/tmp", "shot"],
		["boxery run shot a; boxery run demo b", "demo"],
		["timeout -k 5 60 boxery run demo make", "demo"],
		["if boxery run demo true; then echo ok; fi", "demo"],
		["for i in 1 2; do boxery run demo make; done", "demo"],
		['x="$(boxery run demo uname)"', "demo"],
		["boxery new --shape large demo", "demo"],
		["# don't\nboxery run demo ls 'x'", "demo"],
		["cat > a <<'E'\nboxery run shot ls\nE\nboxery run demo ls", "demo"],
		["cd app # it's the web app\nboxery run demo ls", "demo"],
		["node -e 'cout << name'\nboxery run demo ls", "demo"],
	] as const)
		assert.equal(workIn(script, NAMES)?.vm, vm, script);
});

it("takes no listing, lookalike or quoted text for work", () => {
	for (const none of [
		"boxery --host local ls --json",
		"boxery run shot-2 ls",
		"boxery stop shot",
		"grep 'boxery run shot' notes.md",
		"echo boxery run shot",
		"# boxery run shot ls",
		"cat > test.ts <<'E'\nboxery run shot ls\nE\n",
	])
		assert.equal(workIn(none, NAMES), undefined, none);
});

it("reads a large script at once", () => {
	const started = Date.now();
	workIn("cout << name;\n".repeat(20_000), NAMES);
	workIn(`node -e '${"cout << name ".repeat(20_000)}'`, NAMES);
	workIn('\\"'.repeat(100_000), NAMES);
	const code = `${"a".repeat(50_000)} ${'vm: "\\"'.repeat(20_000)}`;
	lastUse([called("codemode", { code })], [host("local", true, ["shot"])]);
	assert.ok(Date.now() - started < 200, `${Date.now() - started} ms`);
});

const host = (name: string, isDefault: boolean, vms: string[], aliases: string[] = []): Host => ({
	name,
	aliases,
	default: isDefault,
	remote: false,
	found: { kind: "vms", vms: vmsOf(JSON.stringify(vms.map((vm) => ({ name: vm, state: "running" })))) },
});
const called = (name: string, args: object, timestamp = 1, role = "assistant") => ({
	model: [{ role, timestamp, content: [{ type: "toolCall", name, arguments: args }] }],
});

it("takes the newest use from the agent's own calls, on the host it meant", () => {
	const hosts = [host("local", true, ["shot"], ["laptop"]), host("tower", false, ["shot", "demo"])];
	const used = (...entries: unknown[]) => lastUse(entries, hosts);
	const bash = (command: string, at?: number, role?: string) => called("bash", { command }, at, role);
	assert.deepEqual(
		used(bash("boxery run demo x", 3, "user"), bash("boxery run shot x", 2), bash("boxery run demo x")),
		{
			host: "local",
			vm: "shot",
			at: 2,
		},
	);
	assert.equal(used(bash("boxery --host tower run shot x"))?.host, "tower");
	assert.equal(used(bash("boxery --host laptop run shot x"))?.host, "local");
	assert.equal(used(bash("boxery run demo x")), undefined, "not on the default host");
	assert.equal(used(bash("ssh demo.boxery ls"))?.host, "tower");
	assert.equal(used(called("vm_bash", { vm: "shot", command: "ls" })), undefined, "on two hosts");
	const unread: Host = { ...host("local", true, []), found: { kind: "checking" } };
	const listed = [unread, host("tower", false, ["shot"])];
	assert.equal(lastUse([bash("boxery run shot x")], listed), undefined, "the default host isn't read yet");
	assert.equal(used(bash("boxery --host gone run shot x")), undefined);
});

it("finds vm_* tools, called directly or from a script", () => {
	const hosts = [host("local", true, ["shot"]), host("tower", false, ["demo"])];
	const used = (name: string, args: object) => lastUse([called(name, args)], hosts);
	assert.equal(used("vm_bash", { vm: "shot", command: "ls" })?.vm, "shot");
	assert.equal(used("vm_info", { action: "grants", vm: "shot" }), undefined);
	const script = (code: string) => used("codemode", { code });
	assert.equal(script('return await tools.mcp__boxery__vm_bash({ vm: "demo", command: "npm test" })')?.vm, "demo");
	assert.equal(script("await tools.mcp__boxery__vm_screenshot({ host: 'tower', vm: 'demo' })")?.host, "tower");
	assert.equal(script('await tools.mcp__boxery__vm_manage({ action: "use", vm: "shot" })')?.vm, "shot");
	assert.equal(script('await tools.mcp__boxery__vm_manage({ action: "rm", vm: "shot" })'), undefined);
	assert.equal(script('await tools.mcp__boxery__vm_info({ action: "snaps", vm: "shot" })'), undefined);
	assert.equal(script("await tools.bash({ command: `boxery --host tower run demo ls` })")?.vm, "demo");
	assert.equal(
		script(`await tools.mcp__boxery__vm_write({ vm: "demo", content: '{ "host": "0.0.0.0" }' })`)?.host,
		"tower",
	);
	assert.equal(script(`await tools.write({ path: "a.ts", content: 'vm_bash({ vm: "demo" })' })`), undefined);
	assert.equal(
		script('await tools.mcp__boxery__vm_bash({ vm: "demo" }); await tools.bash({ command: "ls" })')?.vm,
		"demo",
	);
});

it("finds Boxery outside the PATH", () => {
	assert.equal(findBoxery("/nowhere", "/nowhere"), undefined);
});

it("names the VMs of one call without a listing", () => {
	const named = (tool: string, args: object) => namedIn(tool, args).map(({ host, vm }) => [host, vm]);
	assert.deepEqual(named("bash", { command: "boxery run a ls; boxery --host tower run b ls" }), [
		[undefined, "a"],
		["tower", "b"],
	]);
	assert.deepEqual(named("bash", { command: "boxery new --shape large --headless demo" }), [[undefined, "demo"]]);
	for (const options of ["--label ci", "--agent codex --session abc123", "--headless --grant ssh-agent"])
		assert.deepEqual(named("bash", { command: `boxery new ${options} demo` }), [[undefined, "demo"]], options);
	assert.deepEqual(named("bash", { command: "boxery cp local:./x demo:/tmp/x; boxery cp ./y tower/b:in.zip" }), [
		[undefined, "demo"],
		["tower", "b"],
	]);
	assert.deepEqual(named("bash", { command: 'boxery run "$vm" ls; boxery ls; boxery rm demo' }), []);
	assert.deepEqual(named("mcp__boxery__vm_bash", { vm: "demo", host: "tower", command: "boxery run x ls" }), [
		["tower", "demo"],
	]);
	assert.deepEqual(named("codemode", { code: 'await tools.bash({ command: "boxery run demo ls" })' }), []);
});

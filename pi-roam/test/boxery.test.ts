import assert from "node:assert/strict";
import { it } from "node:test";
import { findBoxery, hostsOf, type Ran, runner, signInOf, vmsOf, Watcher } from "../boxery.ts";
import type { Host, Status } from "../contract.ts";
import { lastUse, workIn } from "../last-use.ts";

const ok = (value: unknown): Ran => ({ ok: true, out: JSON.stringify(value), err: "" });
const HOSTS = [
	{ name: "tower", destination: "me@tower", same_as: [] },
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
	assert.deepEqual(hostsOf(JSON.stringify([...HOSTS, { name: "mac", destination: "local", same_as: ["local"] }])), [
		{ name: "tower", destination: "me@tower" },
		{ name: "local", destination: null },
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
	assert.deepEqual(last.hosts[0]?.found, { kind: "unknown", signIn: "https://login.tailscale.com/a/x1" });
	assert.equal(last.hosts[1]?.found.kind, "vms");
	await watcher.check(false);
	assert.equal(tries(), 1);
	await watcher.check(true);
	assert.equal(tries(), 2);
});

it("finds work in a VM, not listings, lookalikes or the same words in other texts", () => {
	const names = ["shot", "modem-fresh"];
	assert.deepEqual(workIn("cd x && boxery --host tower run shot npm test", names), { host: "tower", vm: "shot" });
	assert.deepEqual(workIn("boxery ssh shot@tower", names), { host: "tower", vm: "shot" });
	assert.equal(workIn("ssh -t modem-fresh.boxery uptime", names)?.vm, "modem-fresh");
	assert.equal(workIn("boxery cp ./a shot:/tmp", names)?.vm, "shot");
	assert.equal(workIn("boxery run shot a; boxery run modem-fresh b", names)?.vm, "modem-fresh");
	for (const none of [
		"boxery --host local ls --json",
		"boxery run shot-2 ls",
		"boxery stop shot",
		"grep 'boxery run shot' notes.md",
		"echo boxery run shot",
		"cat > test.ts <<'E'\nboxery run shot ls\nE\n",
	])
		assert.equal(workIn(none, names), undefined, none);
});

it("takes the newest use from the agent's own calls", () => {
	const hosts: Host[] = [
		{
			name: "local",
			remote: false,
			found: { kind: "vms", vms: vmsOf('[{"name":"shot","state":"running"}]') },
		},
	];
	const entry = (role: string, timestamp: number) => ({
		model: [
			{
				role,
				timestamp,
				content: [{ type: "toolCall", name: "bash", arguments: { command: "boxery run shot ls" } }],
			},
		],
	});
	assert.deepEqual(lastUse([entry("user", 3), entry("assistant", 2), entry("assistant", 1)], hosts), {
		host: undefined,
		vm: "shot",
		at: 2,
	});
});

it("finds Boxery outside the PATH", () => {
	assert.equal(findBoxery("/nowhere", "/nowhere"), undefined);
});

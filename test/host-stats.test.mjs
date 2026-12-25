// How busy a host is (host/stats.mjs), and how the CLI and vm_info ask for it (core/host-stats.mjs).
// Runs the real boxery-host on this machine with the fake backend; everything else is a stub.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { registerHost } from "./fixtures/register-host.mjs";

const root = mkdtempSync(path.join(tmpdir(), "boxery-stats-"));
after(() => rmSync(root, { recursive: true, force: true }));
process.env.BOXERY_HOME = path.join(root, "registry");
const { busyReasons, parseMeminfo, parseProcStat, parseVmStat, usedPercent } = await import("../host/stats.mjs");
const { resolveHost, withHost } = await import("../core/boxery-core.mjs");
const { infoAction } = await import("../core/boxery-tools.mjs");

const ROOT = path.resolve(import.meta.dirname, "..");
const env = { ...process.env, HOME: root, BOXERY_CONF: path.join(root, "conf"), BOXERY_FAKE_DIR: path.join(root, "vms") };
/** @param {string} backend @param {string[]} args */
const host = (backend, ...args) => spawnSync(path.join(ROOT, "host/boxery-host"), ["stats", ...args], { env: { ...env, BOXERY_BACKEND: backend }, encoding: "utf8" });

test("CPU use counts guest time once, steal as used and IO wait as idle", () => {
	const a = parseProcStat("cpu  100 0 50 800 50 0 0 0 100 0\ncpu0 50 0 25 400 25 0 0 0 50 0\ncpu1 50 0 25 400 25 0 0 0 50 0\nintr 1\n");
	assert.deepEqual(a, { count: 2, busy: 150, total: 1000 });
	const b = parseProcStat("cpu  120 0 60 840 70 0 0 10 120 0\ncpu0 1 0 0 0 0 0 0 0 0 0\ncpu1 1 0 0 0 0 0 0 0 0 0\n");
	assert.equal(usedPercent(a, b), 40);
	assert.equal(usedPercent(a, a), 0, "no ticks between two reads");
});

test("available memory is what can be had without swapping", () => {
	assert.equal(parseMeminfo("MemTotal: 16000 kB\nMemFree:         100 kB\nMemAvailable:   8000 kB\n"), 8000 * 1024);
	assert.equal(parseMeminfo("MemTotal: 16000 kB\n"), null);
	const vm = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                               1000.\nPages active:                           300000.\nPages inactive:                         200000.\nPages speculative:                        3000.\nPages throttled:                             0.\n";
	assert.equal(parseVmStat(vm), 204000 * 16384);
	assert.equal(parseVmStat("something else"), null);
});

test("busy says which resource is short", () => {
	const ok = { cpu: { count: 4, used_percent: 50, load: [2, 2, 2] }, memory: { total_mib: 1000, available_mib: 100 }, disk: { path: "/", total_gib: 100, free_gib: 10 } };
	assert.deepEqual(busyReasons(ok), []);
	assert.deepEqual(busyReasons({ cpu: null, memory: null, disk: null }), []);
	assert.match(busyReasons({ ...ok, cpu: { count: 4, used_percent: 90, load: [2, 2, 2] } }).join(), /^CPU is 90% used$/);
	assert.match(busyReasons({ ...ok, cpu: { count: 4, used_percent: 50, load: [4, 2, 2] } }).join(), /^load is 4 on 4 CPUs$/);
	assert.match(busyReasons({ ...ok, memory: { total_mib: 1000, available_mib: 99 } }).join(), /memory/);
	assert.match(busyReasons({ ...ok, disk: { path: "/", total_gib: 100, free_gib: 9.9 } }).join(), /disk/);
});

test("boxery-host stats reads this machine, and writes nothing", () => {
	const r = host("fake", "--json");
	assert.equal(r.status, 0, r.stderr);
	const s = JSON.parse(r.stdout);
	assert.equal(s.schemaVersion, 1);
	assert.equal(s.status, s.reasons.length ? "busy" : "ok");
	assert.ok(s.cpu.count > 0 && s.cpu.used_percent >= 0 && s.cpu.used_percent <= 100 && s.cpu.load.length === 3, r.stdout);
	assert.ok(s.memory.available_mib > 0 && s.memory.available_mib <= s.memory.total_mib, r.stdout);
	assert.equal(s.disk.path, env.BOXERY_FAKE_DIR, "a directory that doesn't exist yet: the disk it will be on");
	assert.ok(s.disk.total_gib > 0 && s.disk.free_gib <= s.disk.total_gib, r.stdout);
	assert.match(host("fake").stdout, /^status: (ok|busy).*\ncpu: .*\nmemory: .*\ndisk: .*\n$/);
	assert.equal(host("fake", "--bogus").status, 1);
	assert.ok(!existsSync(env.BOXERY_CONF) && !existsSync(env.BOXERY_FAKE_DIR));
});

test("a hosted backend answers unknown, not this machine's numbers", () => {
	for (const backend of ["exe", "boat", "openshell"]) {
		const r = host(backend, "--json");
		assert.equal(r.status, 0, r.stderr);
		const s = JSON.parse(r.stdout);
		assert.deepEqual([s.status, s.cpu, s.memory, s.disk], ["unknown", null, null, null]);
		assert.match(s.reasons[0], /not on the boxery-host machine/);
		assert.match(host(backend).stdout, /^status: unknown \(VMs run on [^\n]*\n$/);
	}
});

test("vm_info host_stats returns the host's reading; an older host's error says to upgrade", async () => {
	/** @param {string} name @param {string} script */
	const stub = (name, script) => {
		const dir = path.join(root, name), bin = path.join(dir, "boxery-host");
		mkdirSync(dir);
		registerHost(/** @type {string} */ (process.env.BOXERY_HOME), name, dir);
		writeFileSync(bin, `#!/bin/sh\n${script}\n`); chmodSync(bin, 0o755);
		writeFileSync(path.join(dir, "config"), `HOST=local\nHOST_BIN='${bin}'\n`);
		return resolveHost(name);
	};
	const ask = (/** @type {ReturnType<typeof stub>} */ h) => withHost(h, () => infoAction({ action: "host_stats" }, { host: h }));
	const r = await ask(stub("new", `[ "$*" = "stats --json" ] && echo '{"schemaVersion":1,"status":"busy","reasons":["CPU is 97% used"]}'`));
	assert.deepEqual(r.structured, { stats: { schemaVersion: 1, status: "busy", reasons: ["CPU is 97% used"] } });
	assert.match(r.text, /CPU is 97% used/);
	const old = stub("old", "echo 'boxery-host: unknown command: stats (did you mean start?); see: boxery-host help' >&2; exit 1");
	await assert.rejects(ask(old), /host old runs a boxery without 'stats'; upgrade it: boxery --host old upgrade-host/);
	const cli = spawnSync(path.join(ROOT, "controller/boxery"), ["--host", "old", "host", "stats"], { env: process.env, encoding: "utf8" });
	assert.equal(cli.status, 1);
	assert.match(cli.stderr, /upgrade it: boxery --host old upgrade-host/);
});

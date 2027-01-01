// Real host dispatcher + SQLite + fake backend; kill actual supervisors at deterministic barriers.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
let L, O, runtime;
try { L = await import("../host/boxery-leases.mjs"); O = await import("../host/boxery-operations.mjs"); runtime = await import("../host/boxery-lifecycle.mjs"); }
catch (e) { if (!String(e.message).includes("sqlite")) throw e; }
const it = L ? test : test.skip;
const HOST = path.resolve(import.meta.dirname, "../host/boxery-host");
const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIleasekeyoneleasekeyone holder";
/** @typedef {import("node:child_process").ChildProcessWithoutNullStreams & { result: Promise<{ code: number | null, stdout: string, stderr: string }> }} HostChild */
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
let dir, conf, vms, env, db, children;
async function until(fn) {
	for (let i = 0; i < 400; i++) { if (fn()) return; await pause(25); }
	throw new Error("timed out waiting for lifecycle barrier");
}
function run(args, extra = {}, input, { keepInputOpen = false } = {}) {
	const child = /** @type {HostChild} */ (spawn(HOST, args, { env: { ...env, ...extra }, stdio: ["pipe", "pipe", "pipe"] }));
	children.push(child);
	let stdout = "", stderr = "";
	child.stdout.on("data", (d) => { stdout += d; });
	child.stderr.on("data", (d) => { stderr += d; });
	child.stdin.on("error", () => {});
	if (keepInputOpen) child.stdin.write(input);
	else child.stdin.end(input);
	child.result = new Promise((resolve, reject) => {
		child.on("error", reject);
		child.on("close", (code) => resolve({ code, stdout, stderr }));
	});
	return child;
}
async function ok(args, extra, input) {
	const r = await run(args, extra, input).result;
	assert.equal(r.code, 0, `${args.join(" ")}: ${r.stderr}`);
	return r.stdout.trim();
}
const barrier = (name, point) => path.join(vms, ".barriers", `${name}.${point}`);
const release = (name, point) => writeFileSync(`${barrier(name, point)}.release`, "go");
const token = (name) => JSON.parse(/** @type {any} */ (readFileSync(path.join(conf, "tokens.json"))))[name];
const locks = () => db.prepare("SELECT * FROM operation_locks").all();
// The operation paused at a barrier. The barrier file appears before the shell has written the id into
// it (redirection creates it first), so wait for an id that names a row.
/** @returns {Promise<any>} */
async function operationAt(name, point) {
	let op;
	await until(() => {
		const id = readFileSync(barrier(name, point), "utf8").trim();
		return (op = id ? db.prepare("SELECT * FROM operations WHERE id=?").get(id) : undefined) != null;
	});
	return op;
}
function cleanJournal() {
	assert.deepEqual(locks(), []);
	assert.equal(db.prepare("SELECT count(*) AS n FROM operations").get().n, 0);
	assert.equal(db.prepare("SELECT count(*) AS n FROM operation_intents").get().n, 0);
}

beforeEach(() => {
	if (!L) return;
	dir = mkdtempSync(path.join(tmpdir(), "boxery-operations-"));
	conf = path.join(dir, "conf"); vms = path.join(dir, "vms"); children = [];
	mkdirSync(conf); mkdirSync(vms); mkdirSync(path.join(dir, "bin"));
	writeFileSync(path.join(vms, ".base"), "");
	writeFileSync(path.join(conf, "mgmt_ed25519"), "");
	writeFileSync(path.join(conf, "mgmt_ed25519.pub"), KEY.replace("holder", "management"));
	writeFileSync(path.join(conf, "authorized_keys"), "");
	writeFileSync(path.join(dir, "bin", "ssh"), `#!/usr/bin/env bash
port=""; while [ $# -gt 0 ]; do case $1 in -p) port=$2; shift 2 ;; -o|-F|-i) shift 2 ;; -*) shift ;; *) break ;; esac; done
shift
case "$*" in *cloud-init*|*6080*) exit 0 ;; esac
for d in "$BOXERY_FAKE_DIR"/*/; do
  if [ "$(cat "$d/port" 2>/dev/null)" = "$port" ]; then
    if [ -n "\${BOXERY_TEST_KEY_PAUSE:-}" ]; then
      case "$*" in *authorized_keys.boxery*)
        mkdir -p "$BOXERY_FAKE_DIR/.barriers"
        b="$BOXERY_FAKE_DIR/.barriers/$(basename "$d").key"
        printf '%s\\n' "$BOXERY_OPERATION_ID" >"$b"
        while [ ! -e "$b.release" ]; do sleep 0.02; done ;;
      esac
    fi
    mkdir -p "$d/home"; cd "$d/home" && HOME="$d/home" exec bash -c "\${*:-true}"
  fi
done
exit 255
`, { mode: 0o755 });
	env = { ...process.env, BOXERY_CONF: conf, BOXERY_FAKE_DIR: vms, BOXERY_BACKEND: "fake", BOXERY_BOOT_ID: "test-boot", BOXERY_SSH_WAIT_TRIES: "1", PATH: `${path.join(dir, "bin")}:${process.env.PATH}` };
	db = L.open(path.join(conf, "leases.db"));
});
afterEach(async () => {
	if (!L) return;
	for (const child of children) if (child.exitCode == null) child.kill("SIGKILL");
	for (const op of db.prepare("SELECT * FROM operations").all()) {
		if (op.child && O.identity(op.child) === op.child_start) {
			try { process.kill(-op.child, "SIGKILL"); } catch {}
		}
	}
	await Promise.all(children.map((c) => c.result));
	db.close(); rmSync(dir, { recursive: true, force: true });
});

it("opt-in create timings are stderr-only, include failed stages and contain no credentials", async () => {
	const plain = await run(["new", "plain"]).result;
	assert.equal(plain.code, 0);
	assert.doesNotMatch(plain.stderr, /boxery-timing/);
	const result = await run(["new", "timed"], { BOXERY_TIMINGS: "1" }).result;
	assert.equal(result.code, 0, result.stderr);
	assert.match(result.stdout, /^timed 127\.0\.0\.1:\d+\n$/);
	const events = result.stderr.split("\n").filter((l) => l.startsWith("[boxery-timing] ")).map((l) => JSON.parse(l.slice(16)));
	assert.deepEqual(events.map((e) => e.stage), ["seed", "backend-new", "size", "endpoint", "ssh", "cloud-init", "desktop"]);
	for (const e of events) {
		assert.deepEqual(Object.keys(e), ["vm", "stage", "ms", "ok"]);
		assert.equal(e.vm, "timed"); assert.equal(e.ok, true); assert.ok(e.ms >= 0);
	}
	assert.ok(!result.stderr.includes(token("timed")));
	const failed = await run(["new", "broken"], { BOXERY_TIMINGS: "1", BOXERY_FAKE_FAIL_NEW: "1" }).result;
	assert.notEqual(failed.code, 0);
	assert.match(failed.stderr, /"stage":"backend-new","ms":\d+,"ok":false/);
	assert.doesNotMatch(failed.stderr, /"stage":"ssh"/);
	cleanJournal();
});

it("duplicate creates serialize preflight and cannot rotate or delete the winning identity", async () => {
	const first = run(["new", "same"], { BOXERY_FAKE_PAUSE: "new" });
	await until(() => existsSync(barrier("same", "new")));
	const original = token("same");
	const second = run(["new", "same"]);
	await pause(200);
	assert.equal(second.exitCode, null);
	assert.equal(token("same"), original);
	await ok(["new", "unrelated"]); // no long-lived global lock while the first VM boots
	release("same", "new");
	assert.equal((await first.result).code, 0);
	assert.equal((await second.result).code, 1);
	assert.equal(token("same"), original);
	assert.ok(existsSync(path.join(vms, "same", "user-data")));
	cleanJournal();
});

it("a killed supervisor's live worker is stopped before partial-create cleanup and name reuse", async () => {
	const first = run(["new", "same"], { BOXERY_FAKE_PAUSE: "new" });
	await until(() => existsSync(barrier("same", "new")));
	const op = await operationAt("same", "new"), oldToken = token("same");
	assert.ok(O.identity(op.child));
	first.kill("SIGKILL");
	await until(() => O.identity(op.owner) == null);
	// The worker remains alive until the successor fences its process group.
	assert.ok(O.identity(op.child));
	await ok(["new", "same"]);
	assert.equal(O.identity(op.child), null);
	assert.notEqual(token("same"), oldToken);
	release("same", "new");
	await pause(100);
	assert.ok(existsSync(path.join(vms, "same", "user-data")));
	cleanJournal();
});

it("recovery pins the original backend namespace rather than inheriting a successor's overrides", async () => {
	const create = run(["new", "same"], { BOXERY_FAKE_PAUSE: "new" });
	await until(() => existsSync(barrier("same", "new")));
	create.kill("SIGKILL"); await until(() => create.signalCode === "SIGKILL");
	const other = path.join(dir, "other-vms"); mkdirSync(other); writeFileSync(path.join(other, ".base"), "");
	await ok(["new", "same"], { BOXERY_FAKE_DIR: other });
	assert.equal(existsSync(path.join(vms, "same")), false, "old artifacts cleaned in their original namespace");
	assert.ok(existsSync(path.join(other, "same", "user-data")), "new request uses its own namespace");
	cleanJournal();
});

it("reconcile removes abandoned partial captures, preserves source data, and permits retry", async () => {
	await ok(["new", "src"]);
	writeFileSync(path.join(vms, "src", "home", "work"), "keep me");
	const capture = run(["snap", "src", "checkpoint"], { BOXERY_FAKE_PAUSE: "capture" });
	await until(() => existsSync(barrier("src", "capture")));
	capture.kill("SIGKILL");
	await until(() => capture.signalCode === "SIGKILL");
	await ok(["reconcile"]);
	assert.equal(existsSync(path.join(vms, ".images", "src@checkpoint.part")), false);
	assert.equal(readFileSync(path.join(vms, "src", "home", "work"), "utf8"), "keep me");
	await ok(["snap", "src", "checkpoint"]);
	cleanJournal();
});

it("failed recovery retains its journal and locks until a later retry succeeds", async () => {
	const create = run(["new", "same"], { BOXERY_FAKE_PAUSE: "new" });
	await until(() => existsSync(barrier("same", "new")));
	create.kill("SIGKILL"); await until(() => create.signalCode === "SIGKILL");
	const tokens = readFileSync(path.join(conf, "tokens.json"), "utf8");
	writeFileSync(path.join(conf, "tokens.json"), "invalid JSON");
	const failed = await run(["new", "same"]).result;
	assert.equal(failed.code, 1);
	assert.match(failed.stderr, /recovery failed/);
	assert.equal(locks().length, 1, "resource is not handed out after incomplete cleanup");
	assert.equal(existsSync(path.join(vms, "same")), false);
	writeFileSync(path.join(conf, "tokens.json"), tokens);
	await ok(["new", "same"]);
	cleanJournal();
});

it("crashed forks keep completed children but clean unfinished children and their temporary image", async () => {
	await ok(["new", "src"]);
	writeFileSync(path.join(vms, "src", "home", "work"), "source data");
	const fork = run(["fork", "src", "a", "b"], { BOXERY_FAKE_PAUSE: "new" });
	await until(() => existsSync(barrier("a", "new")) && existsSync(barrier("b", "new")));
	release("a", "new");
	await until(() => !db.prepare("SELECT data FROM operation_intents WHERE kind='create'").all().some((r) => JSON.parse(r.data)[0] === "a"));
	fork.kill("SIGKILL"); await until(() => fork.signalCode === "SIGKILL");
	await ok(["reconcile"]);
	assert.equal(readFileSync(path.join(vms, "a", "home", "work"), "utf8"), "source data");
	assert.equal(existsSync(path.join(vms, "b")), false);
	assert.equal(token("b"), undefined);
	assert.doesNotMatch(await ok(["images"]), /@fork-/);
	assert.ok(JSON.parse(await ok(["images", "--json"])).every((i) => typeof i.image === "string" && !i.image.includes("@fork-")));
	cleanJournal();
});

it("an image reader holds the source lock until the new VM is fully ready", async () => {
	await ok(["new", "src"]); await ok(["snap", "src", "one"]);
	const create = run(["new", "copy", "--from", "src@one"], { BOXERY_FAKE_PAUSE: "new" });
	await until(() => existsSync(barrier("copy", "new")));
	assert.deepEqual(locks().map((r) => r.resource).sort(), ["copy", "src"]);
	const remove = run(["snap-rm", "src", "one"]);
	await pause(200); assert.equal(remove.exitCode, null);
	release("copy", "new");
	assert.equal((await create.result).code, 0);
	assert.equal((await remove.result).code, 0);
	assert.ok(existsSync(path.join(vms, "copy", "user-data")));
	cleanJournal();
});

it("crashed deletion resumes image, token and grant cleanup after the VM is already gone", async () => {
	await ok(["new", "gone"]); await ok(["snap", "gone", "one"]);
	mkdirSync(path.join(conf, "edge")); writeFileSync(path.join(conf, "edge", "gone.json"), "{}");
	const remove = run(["rm", "gone"], { BOXERY_FAKE_PAUSE: "rm" });
	await until(() => existsSync(barrier("gone", "rm")));
	remove.kill("SIGKILL"); await until(() => remove.signalCode === "SIGKILL");
	await ok(["reconcile"]);
	assert.equal(token("gone"), undefined);
	assert.equal(existsSync(path.join(conf, "edge", "gone.json")), false);
	assert.equal(existsSync(path.join(vms, ".images", "gone@one")), false);
	cleanJournal();
});

it("acquire consumes one public-key line without waiting for stdin EOF", async () => {
	await ok(["new", "pool"]); await ok(["pool", "add", "pool"]);
	const acquire = run(["acquire", "--holder", "streaming-client"], {}, `${KEY}\n`, { keepInputOpen: true });
	await until(() => acquire.exitCode != null);
	const result = await acquire.result;
	assert.equal(result.code, 0, result.stderr);
	assert.match(result.stdout, /^pool l-[0-9a-f]{32} \d+\n$/);
	acquire.stdin.destroy();
	cleanJournal();
});

it("held-lock callbacks cannot execute guest effects without a lifecycle lock", async () => {
	await ok(["new", "pool"]);
	const before = token("pool");
	const result = await run(["__call", "_lease_reset", "pool", "2", "epoch"]).result;
	assert.equal(result.code, 1);
	assert.match(result.stderr, /lifecycle lock required/);
	assert.equal(token("pool"), before);
	cleanJournal();
});

it("lease CLI parsing keeps defaults and rejects missing, unknown or malformed options", () => {
	const flags = { "--holder": "holder", "--ttl": "ttl", "--wait": "wait" };
	const defaults = { holder: "", ttl: 1800, wait: 0 };
	assert.deepEqual(runtime.parseOptions([], defaults, flags), defaults);
	assert.deepEqual(runtime.parseOptions(["--holder", "alice", "--ttl", "60", "--wait", "0"], defaults, flags), { holder: "alice", ttl: 60, wait: 0 });
	for (const args of [["--ttl"], ["--ttl", "x"], ["--wait", "-1"], ["--unknown", "1"], ["toString", "1"], ["__proto__", "1"]]) {
		assert.throws(() => runtime.parseOptions(args, defaults, flags));
	}
});

it("reaper cannot change an acquiring generation while key installation owns the VM lock", async () => {
	await ok(["new", "pool"]); await ok(["pool", "add", "pool"]);
	const acquire = run(["acquire", "--holder", "alice"], { BOXERY_TEST_KEY_PAUSE: "1" }, KEY);
	await until(() => existsSync(barrier("pool", "key")));
	const before = L.get(db, "pool"); assert.equal(before.state, "ACQUIRING");
	const waiting = path.join(dir, "reap.waiting");
	const reap = run(["reap"], { BOXERY_NOW: String(Math.floor(Date.now() / 1000) + 4000), BOXERY_TEST_LOCK_WAIT: waiting });
	// Wait until reap has read the ACQUIRING row as a candidate and queued for its lock. A reap that reads
	// only after the commit sees a lease already expired by its clock and rightly resets it.
	await until(() => existsSync(waiting) && readFileSync(waiting, "utf8") !== "");
	assert.equal(readFileSync(waiting, "utf8"), "_reap_candidate pool\n");
	assert.equal(L.get(db, "pool").gen, before.gen);
	assert.equal(reap.exitCode, null);
	release("pool", "key");
	assert.equal((await acquire.result).code, 0);
	assert.equal((await reap.result).code, 0);
	assert.equal(L.get(db, "pool").state, "LEASED", "stale observed generation is not reset");
	cleanJournal();
});

it("abandoned key installation resets before the VM can be leased to someone else", async () => {
	await ok(["new", "pool"]); await ok(["pool", "add", "pool"]);
	const acquire = run(["acquire", "--holder", "alice"], { BOXERY_TEST_KEY_PAUSE: "1" }, KEY);
	await until(() => existsSync(barrier("pool", "key")));
	const op = await operationAt("pool", "key");
	// The outer acquire process waits for a nested supervisor; kill that supervisor explicitly.
	process.kill(op.owner, "SIGKILL");
	await until(() => O.identity(op.owner) == null);
	await ok(["reconcile"]);
	assert.equal(O.identity(op.child), null);
	assert.equal(L.get(db, "pool").state, "FREE");
	const next = await ok(["acquire", "--holder", "bob"], {}, KEY.replace("holder", "next-holder"));
	assert.match(next, /^pool l-/);
	cleanJournal();
});

it("reset holds its lock through readiness and finish; stale callbacks cannot clear a new holder's grants", async () => {
	await ok(["new", "pool"]); await ok(["pool", "add", "pool"]);
	const lease = (await ok(["acquire", "--holder", "alice"], {}, KEY)).split(" ")[1];
	const reset = run(["release", lease], { BOXERY_FAKE_PAUSE: "reimage" });
	await until(() => existsSync(barrier("pool", "reimage")));
	const old = L.get(db, "pool"); assert.equal(old.state, "RESETTING");
	assert.equal(L.claim(db, "bob", 600, KEY), null);
	release("pool", "reimage"); assert.equal((await reset.result).code, 0);
	await ok(["acquire", "--holder", "bob"], {}, KEY);
	await ok(["edge-set", "pool"], {}, '{"api.example.com":{"headers":{"Authorization":"Bearer next"}}}');
	await ok(["__call", "lease_reset", "pool", String(old.gen), old.epoch]);
	assert.ok(existsSync(path.join(conf, "edge", "pool.json")));
	assert.equal(L.get(db, "pool").state, "LEASED");
	cleanJournal();
});

it("a pool VM's proxy token lives exactly as long as a lease, and its grants belong to that lease", async () => {
	const guestToken = () => readFileSync(path.join(vms, "pool", "home", ".boxery", "token"), "utf8");
	const edge = () => JSON.parse(readFileSync(path.join(conf, "edge", "pool.json"), "utf8"));
	const ROUTES = '{"api.example.com":{"headers":{"Authorization":"Bearer x"}}}';
	await ok(["new", "pool"]);
	const pet = token("pool"); assert.equal(typeof pet, "string");
	await ok(["pool", "add", "pool"]);
	assert.equal(token("pool"), undefined, "a free pool VM has no valid token");
	assert.notEqual((await run(["edge-set", "pool"], {}, ROUTES).result).code, 0, "no grants without a lease");

	const alice = (await ok(["acquire", "--holder", "alice"], {}, KEY)).split(" ")[1];
	const first = token("pool");
	assert.equal(first.lease, alice);
	assert.notEqual(first.secret, pet);
	assert.equal(guestToken(), `pool:${first.secret}`, "the guest holds the lease's token");
	assert.match(readFileSync(path.join(vms, "pool", "home", ".config", "opencode", "opencode.json"), "utf8"), new RegExp(first.secret));
	await ok(["edge-set", "pool", "--lease", alice], {}, ROUTES);
	assert.equal(edge().lease, alice);
	await ok(["release", alice]);
	assert.equal(token("pool"), undefined, "release revokes the lease's token");
	assert.equal(existsSync(path.join(conf, "edge", "pool.json")), false);

	const bob = (await ok(["acquire", "--holder", "bob"], {}, KEY)).split(" ")[1];
	assert.equal(token("pool").lease, bob);
	assert.notEqual(token("pool").secret, first.secret, "every lease gets a new token");
	await ok(["edge-set", "pool"], {}, ROUTES);
	assert.equal(edge().lease, bob, "routes are stamped with the current lease");
	for (const routes of [ROUTES, "{}"]) {
		const stale = await run(["edge-set", "pool", "--lease", alice], {}, routes).result;
		assert.notEqual(stale.code, 0); assert.match(stale.stderr, /not pool's current lease/);
	}
	assert.equal(edge().lease, bob, "a stale holder neither replaces nor clears the next holder's routes");
	// A lease that began before tokens were per lease (host upgraded mid-lease): unstamped routes still match it.
	writeFileSync(path.join(conf, "tokens.json"), JSON.stringify({ pool: "legacy" }));
	await ok(["edge-set", "pool"], {}, ROUTES);
	assert.equal(edge().lease, undefined);

	await ok(["pool", "rm", "pool", "--force"]);
	const back = token("pool");
	assert.equal(typeof back, "string", "back to a pet: a token of its own");
	assert.equal(guestToken(), `pool:${back}`);
	assert.equal(existsSync(path.join(conf, "edge", "pool.json")), false, "the lease's routes leave with it");

	// Leaving the pool while stopped: no token until the next start issues one.
	await ok(["pool", "add", "pool"]); await ok(["stop", "pool"]);
	await ok(["pool", "rm", "pool"]);
	assert.equal(token("pool"), undefined);
	await ok(["start", "pool"]);
	assert.equal(guestToken(), `pool:${token("pool")}`);
	cleanJournal();
});

it("a pool VM's llm: grants are host state of the lease: stamped, refused when stale, gone on release", async () => {
	const file = path.join(conf, "edge", "pool.json");
	const edge = () => JSON.parse(readFileSync(file, "utf8"));
	const LLM = '{"llm":["chatgpt"]}';
	await ok(["new", "pool"]);
	await ok(["pool", "add", "pool"]);
	assert.notEqual((await run(["edge-set", "pool"], {}, LLM).result).code, 0, "no llm grant on a free pool VM");
	assert.equal(existsSync(file), false);

	const alice = (await ok(["acquire", "--holder", "alice"], {}, KEY)).split(" ")[1];
	await ok(["edge-set", "pool", "--lease", alice], {}, LLM);
	assert.deepEqual(edge(), { hosts: {}, llm: ["chatgpt"], lease: alice }, "llm-only grants are written, stamped with the lease");
	await ok(["release", alice]);
	assert.equal(existsSync(file), false, "release takes the lease's llm grants with it");

	const bob = (await ok(["acquire", "--holder", "bob"], {}, KEY)).split(" ")[1];
	const stale = await run(["edge-set", "pool", "--lease", alice], {}, LLM).result;
	assert.notEqual(stale.code, 0, "alice's controller can't grant llm on bob's lease");
	assert.equal(existsSync(file), false);
	await ok(["edge-set", "pool", "--lease", bob], {}, '{"llm":["ollama","anthropic"]}');
	assert.deepEqual(edge(), { hosts: {}, llm: ["anthropic", "ollama"], lease: bob });
	await ok(["edge-set", "pool", "--lease", bob], {}, '{"llm":[]}');
	assert.equal(existsSync(file), false, "an empty llm list with no routes clears the file");
	await ok(["pool", "rm", "pool", "--force"]);
	cleanJournal();
});

it("reconcile retries a killed reset immediately rather than waiting for the stale timeout", async () => {
	await ok(["new", "pool"]); await ok(["pool", "add", "pool"]);
	const lease = (await ok(["acquire", "--holder", "alice"], {}, KEY)).split(" ")[1];
	writeFileSync(path.join(vms, "pool", "home", "dirty"), "work");
	const reset = run(["release", lease], { BOXERY_FAKE_PAUSE: "reimage" });
	await until(() => existsSync(barrier("pool", "reimage")));
	const op = await operationAt("pool", "reimage"); process.kill(op.owner, "SIGKILL");
	await until(() => O.identity(op.owner) == null);
	await ok(["reconcile"]);
	assert.equal(L.get(db, "pool").state, "FREE");
	assert.equal(existsSync(path.join(vms, "pool", "home", "dirty")), false);
	cleanJournal();
});

it("drift reconciliation fences missing pool VMs but preserves unfamiliar machines and images", async () => {
	await ok(["new", "pool"]); await ok(["pool", "add", "pool"]);
	await ok(["new", "pet"]); await ok(["snap", "pet", "keep"]);
	rmSync(path.join(vms, "pool"), { recursive: true });
	mkdirSync(path.join(vms, "unmanaged"));
	writeFileSync(path.join(vms, "unmanaged", "state"), "running");
	writeFileSync(path.join(vms, "unmanaged", "port"), "22999");
	mkdirSync(path.join(vms, ".images", "unknown@keep"));
	await ok(["reconcile"]);
	assert.equal(L.get(db, "pool").state, "BROKEN");
	assert.equal(token("pool"), undefined);
	assert.ok(existsSync(path.join(vms, "pet")));
	assert.ok(existsSync(path.join(vms, "unmanaged")));
	assert.ok(existsSync(path.join(vms, ".images", "unknown@keep")));
	assert.ok(existsSync(path.join(vms, ".images", "pet@keep")));
	cleanJournal();
});

it("drift reconciliation reads the whole inventory once and rechecks only VMs missing from it", async () => {
	for (const name of ["a", "b", "c"]) await ok(["new", name]);
	const calls = path.join(dir, "calls.log");
	await ok(["reconcile"], { BOXERY_FAKE_CALLS: calls });
	// Present in that one read: no VM needs a locked recheck (each is a worker process and a backend call).
	assert.deepEqual(readFileSync(calls, "utf8").split("\n").filter(Boolean), ["backend_list"]);
	for (const name of ["a", "b", "c"]) assert.ok(existsSync(path.join(vms, name)));
	cleanJournal();
});

it("fork resources are deduplicated, sorted, and include all image dependencies", () => {
	assert.deepEqual(O.resources("fork", ["z", "b", "a", "--mem", "1024"]), ["a", "b", "z"]);
	assert.deepEqual(O.resources("new", ["a", "--from", "z@snapshot"]), ["a", "z"]);
	assert.throws(() => O.resources("new", ["a", "--from", "../../bad"]), /invalid image/);
});

// ---------------------------------------------------------------- auto-delete (host/auto-delete.mjs)
const DAY = 86_400;
const epoch = () => Math.floor(Date.now() / 1000);
const vmDir = (name) => existsSync(path.join(vms, name));
const setState = (name, state) => writeFileSync(path.join(vms, name, "state"), `${state}\n`);
const autoDeleteOf = async (name) => JSON.parse(await ok(["ls", "--json"])).find((v) => v.name === name).auto_delete;
/** As if the reaper had been watching NAME stopped for DAYS more. */
const age = (name, days) => db.prepare("UPDATE vm_records SET stopped_since = stopped_since - ? WHERE name = ?").run(Math.round(days * DAY), name);
/** A stopped VM that opted in, seen stopped for DAYS. */
async function stoppedFor(name, days) {
	await ok(["new", name, "--auto-delete"]);
	await ok(["stop", name]);
	await ok(["reap"]);
	age(name, days);
}

it("auto-delete: VMs are kept unless they opt in; one that did goes after 7 days stopped, with its token and record", async () => {
	await ok(["new", "keep"]);
	await ok(["new", "temp", "--auto-delete"]);
	assert.equal(await autoDeleteOf("keep"), null);
	assert.deepEqual(await autoDeleteOf("temp"), { days: 7, stopped_since: null, deletes_at: null });
	await ok(["reap"]);
	assert.equal((await autoDeleteOf("temp")).stopped_since, null, "running: no time counts");
	await ok(["stop", "keep"]); await ok(["stop", "temp"]);
	await ok(["reap"]);
	const a = await autoDeleteOf("temp");
	assert.equal(a.deletes_at, a.stopped_since + 7 * DAY);
	age("temp", 6.9); await ok(["reap"]);
	assert.ok(vmDir("temp"), "not yet");
	age("temp", 0.2); await ok(["reap"]);
	assert.ok(!vmDir("temp"));
	assert.equal(token("temp"), undefined);
	assert.equal(db.prepare("SELECT count(*) AS n FROM vm_records WHERE name = 'temp'").get().n, 0);
	db.prepare("UPDATE vm_records SET stopped_since = 1, stopped_seen = ?").run(epoch());
	await ok(["reap"]);
	assert.ok(vmDir("keep"), "a VM that didn't opt in is never deleted");
	cleanJournal();
});

it("auto-delete: using the VM starts its time over, even when no reaper ran meanwhile", async () => {
	await stoppedFor("temp", 0);
	await ok(["snap", "temp", "s1"]);
	for (const use of [["start", "temp"], ["stop", "temp"], ["resize", "temp", "--cpus", "2"], ["revert", "temp", "s1"], ["fork", "temp", "copy"], ["snap-rm", "temp", "s1"]]) {
		db.prepare("UPDATE vm_records SET stopped_since = 1, stopped_seen = ? WHERE name = 'temp'").run(epoch());
		await ok(use);
		assert.equal((await autoDeleteOf("temp")).stopped_since, null, use[0]);
	}
	db.prepare("UPDATE vm_records SET stopped_since = 1, stopped_seen = ? WHERE name = 'temp'").run(epoch());
	await ok(["set-agent", "temp", "--label", "login bug"]);
	assert.equal((await autoDeleteOf("temp")).stopped_since, 1, "a label is no use of the VM");
	await ok(["start", "temp"]);
	await ok(["stop", "temp"]);
	await ok(["reap"]);
	assert.ok(vmDir("temp"));
});

it("auto-delete: time the reaper didn't watch isn't counted (host off, clock jump, either way)", async () => {
	await stoppedFor("temp", 6);
	await ok(["reap"], { BOXERY_NOW: String(epoch() + 30 * DAY) });
	assert.ok(vmDir("temp"), "a month nobody saw");
	const left = async () => { const a = await autoDeleteOf("temp"); return a.deletes_at - db.prepare("SELECT stopped_seen AS s FROM vm_records WHERE name = 'temp'").get().s; };
	assert.ok(Math.abs(await left() - DAY) < 60, "a day left, as before");
	await ok(["reap"]); // the clock was set back
	assert.ok(Math.abs(await left() - DAY) < 60);
	age("temp", 1.1); await ok(["reap"]);
	assert.ok(!vmDir("temp"));
});

it("auto-delete NAME [DAYS|off]: turns it on for an existing VM, changes it and turns it off", async () => {
	await ok(["new", "vm"]);
	await ok(["stop", "vm"]);
	await ok(["auto-delete", "vm"]);
	assert.equal((await autoDeleteOf("vm")).days, 7);
	await ok(["reap"]); age("vm", 3);
	await ok(["auto-delete", "vm", "2"]);
	assert.deepEqual(await autoDeleteOf("vm"), { days: 2, stopped_since: null, deletes_at: null }, "a change starts the time over");
	await ok(["reap"]); age("vm", 3);
	await ok(["auto-delete", "vm", "off"]);
	await ok(["reap"]);
	assert.ok(vmDir("vm"));
	for (const bad of ["0", "366", "-1", "x", "1.5"]) assert.notEqual((await run(["auto-delete", "vm", bad]).result).code, 0, bad);
	assert.match((await run(["auto-delete", "nope"]).result).stderr, /no such vm: nope/);
});

it("auto-delete: a VM with snapshots is kept, and gets its full time once they are gone; forks and pool VMs don't have it", async () => {
	await ok(["new", "temp", "--auto-delete"]);
	await ok(["fork", "temp", "copy"]);
	assert.equal(await autoDeleteOf("copy"), null);
	await ok(["snap", "temp", "s1"]);
	await ok(["stop", "temp"]);
	await ok(["reap"]); age("temp", 8); await ok(["reap"]);
	assert.ok(vmDir("temp"));
	await ok(["snap-rm", "temp", "s1"]);
	await ok(["reap"]);
	assert.ok(vmDir("temp"), "removing a snapshot doesn't take the VM with it");
	age("temp", 8); await ok(["reap"]);
	assert.ok(!vmDir("temp"));
	await ok(["auto-delete", "copy"]);
	await ok(["pool", "add", "copy"]);
	assert.equal(await autoDeleteOf("copy"), null);
	assert.match((await run(["auto-delete", "copy"]).result).stderr, /pool VM/);
});

it("auto-delete: a VM another operation holds is left alone, without waiting", async () => {
	await stoppedFor("temp", 0);
	await ok(["snap", "temp", "s1"]);
	const copy = run(["new", "copy", "--from", "temp@s1"], { BOXERY_FAKE_PAUSE: "new" });
	await until(() => existsSync(barrier("copy", "new")));
	rmSync(path.join(vms, ".images", "temp@s1"), { recursive: true }); // so that it isn't what keeps temp
	db.prepare("UPDATE vm_records SET stopped_since = 1, stopped_seen = ? WHERE name = 'temp'").run(epoch());
	await ok(["reap"]);
	assert.equal(copy.exitCode, null, "reap didn't wait for it");
	assert.ok(vmDir("temp"));
	release("copy", "new");
	assert.equal((await copy.result).code, 0);
});

it("auto-delete: everything is checked again under the VM's lock", async () => {
	const held = { BOXERY_LOCKS: ":temp:" };
	await stoppedFor("temp", 8);
	assert.notEqual((await run(["__call", "_auto_delete", "temp"]).result).code, 0, "needs the lock");
	const kept = async (why) => { await ok(["__call", "_auto_delete", "temp"], held); assert.ok(vmDir("temp"), why); };
	setState("temp", "running"); await kept("running");
	setState("temp", "in shutdown"); await kept("not quite stopped");
	setState("temp", "shut off");
	mkdirSync(path.join(vms, ".images", "temp@s1"), { recursive: true }); await kept("has a snapshot");
	rmSync(path.join(vms, ".images", "temp@s1"), { recursive: true });
	age("temp", -2); await kept("not due");
	age("temp", 2);
	db.prepare("UPDATE vm_records SET auto_delete_days = NULL WHERE name = 'temp'").run(); await kept("turned off");
});

it("auto-delete: a removal that fails is forgotten, never replayed on a VM that is still there, and leases still end", async () => {
	await ok(["new", "pool"]); await ok(["pool", "add", "pool"]);
	await ok(["acquire", "--holder", "h", "--ttl", "60"], {}, `${KEY}\n`);
	await stoppedFor("temp", 8);
	const later = { BOXERY_FAKE_FAIL_RM: "temp" };
	db.prepare("UPDATE vms SET expires_at = 1 WHERE name = 'pool'").run();
	const r = await run(["reap"], later).result;
	assert.match(r.stderr, /auto-delete of temp failed/);
	assert.ok(vmDir("temp"));
	cleanJournal();
	assert.equal(L.get(db, "pool").state, "FREE");
	await ok(["start", "temp"]); // not "no such vm": nothing is left to replay
	await ok(["reap"]);
	assert.ok(vmDir("temp"));
});

it("auto-delete: a removal killed after the VM is gone is finished", async () => {
	await stoppedFor("temp", 8);
	const reap = run(["reap"], { BOXERY_FAKE_PAUSE: "rm" });
	await until(() => existsSync(barrier("temp", "rm")));
	const op = await operationAt("temp", "rm");
	reap.kill("SIGKILL"); await until(() => reap.signalCode === "SIGKILL");
	assert.ok(op.child);
	assert.notEqual(token("temp"), undefined);
	await ok(["reap"]);
	assert.equal(token("temp"), undefined);
	assert.equal(db.prepare("SELECT count(*) AS n FROM vm_records WHERE name = 'temp'").get().n, 0);
	cleanJournal();
});

it("one operation that can't be recovered doesn't keep other VMs' leases from ending; reap still fails", async () => {
	await ok(["new", "pool"]); await ok(["pool", "add", "pool"]);
	await ok(["acquire", "--holder", "h", "--ttl", "60"], {}, `${KEY}\n`);
	await ok(["new", "broken"]);
	const env = { BOXERY_FAKE_FAIL_RM: "broken" };
	assert.notEqual((await run(["rm", "broken"], env).result).code, 0);
	db.prepare("UPDATE vms SET expires_at = 1 WHERE name = 'pool'").run();
	const r = await run(["reap"], env).result;
	assert.notEqual(r.code, 0);
	assert.match(r.stderr, /recovery failed/);
	assert.equal(L.get(db, "pool").state, "FREE");
	await ok(["reap"]); // the backend works again: the removal somebody asked for is finished
	assert.ok(!vmDir("broken"));
	cleanJournal();
});

it("the pre-upgrade copy of the store has no auto-delete: put back later, it deletes nothing", async () => {
	await stoppedFor("temp", 20);
	const hold = await O.holdExclusive(conf, Date.now() + 5000);
	const file = path.join(dir, "copy.db");
	hold.snapshot(file); hold.release();
	const copy = L.open(file);
	assert.deepEqual({ ...copy.prepare("SELECT auto_delete_days, stopped_since FROM vm_records WHERE name = 'temp'").get() }, { auto_delete_days: null, stopped_since: null });
	copy.close();
	assert.equal((await autoDeleteOf("temp")).days, 7, "the live store keeps it");
});

/** Journal an operation on NAME that died leaving this intent. */
function abandoned(name, kind, data = [name]) {
	const id = `dead-${name}`;
	db.prepare("INSERT INTO operations(id, command, resources, env, owner, owner_start, boot, created_at) VALUES(?,?,?,?,?,?,?,?)")
		.run(id, "test", JSON.stringify([name]), JSON.stringify({ BOXERY_CONF: conf, BOXERY_BACKEND: "fake" }), 1, "gone", "earlier-boot", 1);
	db.prepare("INSERT INTO operation_locks(resource, operation_id) VALUES(?,?)").run(name, id);
	db.prepare("INSERT INTO operation_intents(id, operation_id, kind, data) VALUES(?,?,?,?)").run(`i-${id}`, id, kind, JSON.stringify(data));
}
/** RUN's result; fails, rather than hanging the suite, if it takes over 20 s. */
const soon = (child) => Promise.race([child.result, pause(20_000).then(() => { throw new Error("hung"); })]);

it("a removal stuck on a VM that is gone: reap, acquire and rm fail instead of waiting for themselves", async () => {
	await ok(["new", "pool"]); await ok(["pool", "add", "pool"]);
	await ok(["acquire", "--holder", "h", "--ttl", "600"], {}, `${KEY}\n`);
	await ok(["new", "temp"]); await ok(["snap", "temp", "s1"]);
	const broken = { BOXERY_FAKE_FAIL_IMAGE_RM: "1" };
	assert.notEqual((await run(["rm", "temp"], broken).result).code, 0);
	assert.ok(!vmDir("temp")); assert.notEqual(token("temp"), undefined);
	assert.notEqual((await soon(run(["reap"], broken))).code, 0);
	assert.equal((await soon(run(["acquire", "--holder", "h2"], broken, `${KEY}\n`))).code, 4, "no free VM");
	assert.notEqual((await soon(run(["rm", "temp"], broken))).code, 0);
	await ok(["reap"]); // the backend works again
	assert.equal(token("temp"), undefined);
	cleanJournal();
});

it("a pool VM with a stuck operation doesn't keep another's expired lease from ending", async () => {
	for (const n of ["pa", "pb"]) {
		await ok(["new", n]); await ok(["pool", "add", n]);
		await ok(["acquire", "--holder", "h", "--ttl", "600"], {}, `${KEY}\n`);
	}
	abandoned("pa", "no-such-kind");
	db.prepare("UPDATE vms SET expires_at = 1").run();
	assert.notEqual((await soon(run(["reap"]))).code, 0);
	assert.equal(L.get(db, "pb").state, "FREE");
	assert.equal(L.get(db, "pa").state, "LEASED", "still held by what is stuck");
	// Nothing left to replay, but its work directory can't be removed (root can: skip).
	if (process.getuid?.() === 0) return;
	db.prepare("DELETE FROM operation_intents").run();
	const work = path.join(conf, "work", "dead-pa");
	mkdirSync(work, { recursive: true }); writeFileSync(path.join(work, "x"), ""); chmodSync(work, 0o500);
	try { assert.notEqual((await soon(run(["reap"]))).code, 0); } finally { chmodSync(work, 0o700); }
	await ok(["reap"]);
	assert.equal(L.get(db, "pa").state, "FREE");
});

it("auto-delete: an interrupted one doesn't take a VM that only looks gone, or when it can't tell", async () => {
	await ok(["new", "temp", "--auto-delete"]);
	abandoned("temp", "auto-delete");
	await ok(["reap"], { BOXERY_FAKE_NO_EXISTS: "1" });
	assert.ok(vmDir("temp"), "in the inventory: kept");
	abandoned("temp", "auto-delete");
	assert.notEqual((await soon(run(["reap"], { BOXERY_FAKE_FAIL_LIST: "1" }))).code, 0);
	assert.equal(locks().length, 1, "no inventory: tried again later");
	await ok(["reap"]);
	assert.ok(vmDir("temp"));
	cleanJournal();
});

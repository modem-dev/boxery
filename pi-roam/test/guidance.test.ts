// What agents are told of the host for heavy work, by what the host offers and where they work.
import assert from "node:assert/strict";
import { it } from "node:test";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { type At, atOf, guidance } from "../guidance.ts";
import { type Facts, Looker, seenOf } from "../host-facts.ts";
import { NEW_VMS, type NewVms, type Seen } from "../vm-host.ts";

const HERE: At = { kind: "device" };
const listed = (more: Partial<Extract<Seen, { kind: "listed" }>> = {}): Seen => ({
	kind: "listed",
	boxery: "/opt/bin/boxery",
	remote: true,
	names: ["tower"],
	pool: "yes",
	...more,
});
const told = (seen: Seen, at: At = HERE, host = "tower") => guidance(host, seen, at) ?? "";

it("borrows from a pool first, and recommends a larger one with evidence", () => {
	const text = told(listed());
	assert.match(text, /Borrow a VM from its pool first: `boxery --host tower lease acquire /);
	assert.ok(text.indexOf("lease acquire") < text.indexOf("boxery --host tower new NAME"));
	assert.match(text, /pool may be too small.*pool ls.*how long you waited.*host stats.*"unknown"/);
	assert.match(text, /only once they agree/);
	assert.match(text, /only letters, digits and/);
	assert.match(text, /use `bash -c '\.\.\.'`/);
	assert.match(text, /a machine or host they name wins/);
	assert.match(text, /can't be reached, say so/);
	assert.match(text, /`\/opt\/bin\/boxery`/);
});

it("speaks of no lease where the host has no pool, and has the agent look where that isn't known", () => {
	const none = told(listed({ pool: "no" }));
	assert.match(none, /It has no pool, so make a VM/);
	assert.doesNotMatch(none, /lease/);
	for (const seen of [listed({ pool: "unknown" }), { kind: "checking" } as const])
		assert.match(told(seen), /If it has a pool \(`boxery --host tower pool ls`/);
});

it("follows what the person chose for new VMs", () => {
	const text = (more: Partial<NewVms>, pool: "yes" | "no" | "unknown" = "yes") =>
		guidance("tower", listed({ pool }), HERE, { ...NEW_VMS, ...more }) ?? "";
	const [LEASE, NOT_HERE] = [/lease acquire/, /leave the heavy work: don't run it on this machine/];
	assert.equal(text({}), told(listed()));
	assert.match(text({}), /--wait 300 /);
	assert.doesNotMatch(text({}), NOT_HERE);
	assert.match(text({ wait: 60 }), /--wait 60 /);
	assert.match(text({ wait: 0 }), /lease acquire --ttl/);

	const always = text({ when: "always" });
	assert.match(always, /Make a VM of your own when you need one, without trying the pool: .* new NAME/);
	assert.doesNotMatch(always, LEASE);

	const ask = text({ when: "ask" });
	assert.ok(ask.search(LEASE) < ask.search(/ask the person each time before you make one/));
	assert.match(ask, /Once they agree to a new VM: .* new NAME/);
	const never = text({ when: "never", deleteDays: 7 });
	assert.match(never, /none comes free, don't make or fork one: tell the person/);
	for (const pool of ["yes", "no", "unknown"] as const) {
		assert.match(text({ when: "ask" }, pool), NOT_HERE);
		assert.match(text({ when: "never" }, pool), NOT_HERE);
		assert.doesNotMatch(text({ when: "never", deleteDays: 7 }, pool), / new NAME|auto-delete/);
	}
	assert.match(text({ when: "never" }, "no"), /no pool, and you may not make or fork VMs: tell the person/);
	assert.match(text({ when: "ask" }, "no"), /no pool, so ask the person each time/);
	assert.doesNotMatch(text({ when: "ask" }, "no"), LEASE);

	assert.doesNotMatch(text({}), /auto-delete/);
	for (const when of ["busy", "always", "ask"] as const)
		assert.match(text({ when, deleteDays: 1 }), /tower auto-delete NAME 1`.*stopped for a day/);
	assert.match(text({ deleteDays: 30 }, "no"), /auto-delete NAME 30`.*30 days/);
});

it("gives an agent already on the host commands for that machine", () => {
	for (const name of ["Tower", "tower.local"]) {
		const text = told(listed(), { kind: "other", name });
		assert.match(text, /This machine is that host/);
		assert.match(text, /`boxery host ls`: the host whose destination is `local`/);
		assert.match(text, /`boxery --host HOST lease acquire/);
		assert.match(text, /`boxery --host HOST sync NAME`/);
		assert.match(text, /ask the person to run `boxery setup local`/);
		// Its default may be another host.
		assert.doesNotMatch(text, /`boxery (?!host ls|setup|--host HOST )/);
		assert.doesNotMatch(text, /--host tower|\/opt\/bin/);
	}
	const elsewhere = told(listed(), { kind: "other", name: "tower-2" });
	assert.match(elsewhere, /boxery --host tower lease acquire/);
	assert.match(elsewhere, /doesn't list `tower` on this machine/);
	assert.doesNotMatch(elsewhere, /\/opt\/bin/);
});

it("tells the machine an agent works on by what the agents hold", () => {
	const held = (thing: string, kind: string, name: string) => ({ thing, kind, ref: { name: { value: name } } });
	const things = new Map([
		["a", [held("m1", ThisDevice.name, "This device")]],
		["b", [held("m2", "pi.radius.machine", "tower")]],
	]) as unknown as Parameters<typeof atOf>[0];
	const at = (machine?: string) => atOf(things, machine as Parameters<typeof atOf>[1]);
	assert.deepEqual(
		[at("m1"), at("m2"), at("m3"), at()],
		[HERE, { kind: "other", name: "tower" }, undefined, undefined],
	);
});

it("names this device's own host only to agents on this device", () => {
	const own = listed({ remote: false, names: ["local"] });
	assert.match(told(own, HERE, "local"), /boxery --host local lease acquire/);
	for (const seen of [own, { kind: "checking" }, { kind: "failed" }] as const) {
		assert.equal(guidance("local", seen, { kind: "other", name: "tower" }), undefined, "may be this device's own");
		assert.match(told(seen, HERE, "local"), /--host local/);
	}
});

it("sends no work to a host that is gone", () => {
	for (const [why, words] of [
		["host", /no longer lists it/],
		["boxery", /isn't installed/],
	] as const) {
		const text = told({ kind: "gone", why });
		assert.match(text, words);
		assert.doesNotMatch(text, /lease|--host/);
	}
});

const HOSTS = [
	{ name: "tower", destination: "me@tower.example.com", same_as: ["big"] },
	{ name: "local", destination: "local", default: true },
];

it("knows a host by its other names too, and by its machine's", () => {
	const facts: Facts = {
		boxery: "/b",
		failed: false,
		hosts: [{ name: "lab", aliases: ["big"], destination: "ssh://me@tower.example.com:22" }],
		pools: [{ host: "big", pool: false }],
	};
	assert.deepEqual(seenOf("big", facts), {
		kind: "listed",
		boxery: "/b",
		remote: true,
		names: ["lab", "big", "tower"],
		pool: "no",
	});
	assert.deepEqual(seenOf("old", facts), { kind: "gone", why: "host" });
	assert.deepEqual(seenOf("big", { ...facts, hosts: null }), { kind: "checking" });
	assert.deepEqual(seenOf("big", { ...facts, hosts: null, failed: true }), { kind: "failed" });
	assert.equal(seenOf("big", { ...facts, failed: true }).kind, "listed", "as last listed");
	assert.deepEqual(seenOf("big", { ...facts, boxery: null }), { kind: "gone", why: "boxery" });
});

it("keeps what it saw of a host that can't be reached, and leaves it alone for a while", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
	const asked: string[] = [];
	let up = true;
	const looker = new Looker(() => ({
		boxery: "/b",
		run: async (args) => {
			asked.push(args.join(" "));
			const pool = args.includes("pool");
			return { ok: !pool || up, out: JSON.stringify(pool ? [{ name: "pool1" }] : HOSTS), err: "" };
		},
	}));
	const pool = async (host = "tower") => {
		await looker.look(host, () => {});
		const seen = seenOf(host, looker.facts);
		return seen.kind === "listed" ? seen.pool : seen.kind;
	};
	const polled = () => asked.filter((args) => args === "--host tower pool ls --json").length;
	await Promise.all([pool(), pool()]);
	assert.equal(await pool(), "yes");
	assert.deepEqual(asked, ["host ls --json", "--host tower pool ls --json"]);
	up = false;
	t.mock.timers.tick(11 * 60_000);
	assert.equal(await pool(), "yes");
	assert.equal(await pool("local"), "unknown");
	t.mock.timers.tick(11 * 60_000);
	await pool();
	assert.equal(polled(), 2, "not asked again so soon after a failure");
	assert.equal(await pool("gone"), "gone");
	assert.ok(!asked.some((args) => args.includes("--host gone")));
});

it("says when Boxery can't list its hosts, until it can", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
	let answer = { ok: false, out: "", err: "host lab is not complete" };
	const looker = new Looker(() => ({ boxery: "/b", run: async () => answer }));
	const seen = async () => {
		await looker.look("tower", () => {});
		return seenOf("tower", looker.facts).kind;
	};
	assert.equal(await seen(), "failed");
	answer = { ok: true, out: "no JSON", err: "" };
	t.mock.timers.tick(61_000);
	assert.equal(await seen(), "failed");
	answer = { ok: true, out: JSON.stringify(HOSTS), err: "" };
	t.mock.timers.tick(61_000);
	assert.equal(await seen(), "listed");
});

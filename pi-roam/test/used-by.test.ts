import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import type { Host, SessionUse, Vm } from "../contract.ts";
import { lastBy, makerOf, usedBy } from "../used-by.ts";

const MINUTE = 60_000;
const [ann, sam] = [ids.session("ann"), ids.session("sam")];
const NOW = 1_800_000_000_000;

const vm = (more: Partial<Vm> = {}): Vm => ({
	name: "demo",
	running: true,
	lease: null,
	desktop: false,
	cpus: null,
	memMiB: null,
	madeBy: null,
	agent: null,
	madeAt: null,
	connectedAt: null,
	...more,
});
const host = (name: string, isDefault: boolean, vms: Vm[]): Host => ({
	name,
	aliases: [`${name}-alias`],
	default: isDefault,
	remote: !isDefault,
	found: { kind: "vms", vms },
});
const use = (session: SessionUse["session"], ago: number, more: Partial<SessionUse> = {}): SessionUse => ({
	vm: "demo",
	host: "local",
	session,
	at: epochOf(NOW - ago),
	...more,
});

it("takes the newest use, on the host the call meant", () => {
	const hosts = [host("local", true, [vm()]), host("tower", false, [vm()])];
	const uses = [use(ann, 9 * MINUTE), use(sam, MINUTE, { host: "tower-alias" }), use(ann, 0, { host: "" })];
	assert.equal(lastBy(vm(), "local", hosts, uses)?.session, ann);
	assert.equal(
		lastBy(vm(), "local", hosts, uses)?.at,
		NOW - 9 * MINUTE,
		"the call named no host, and two have the VM",
	);
	assert.equal(lastBy(vm(), "tower", hosts, uses)?.session, sam);
	assert.equal(lastBy(vm({ name: "other" }), "local", hosts, uses), undefined);
	const again = vm({ madeAt: NOW - 5 * MINUTE });
	assert.equal(lastBy(again, "local", hosts, uses), undefined, "made again under its old name");
});

it("names a session only while nobody connected after it", () => {
	const by = { session: ann, at: NOW - 10 * MINUTE };
	assert.equal(usedBy(vm(), by).kind, "session");
	assert.equal(usedBy(vm({ connectedAt: NOW - 11 * MINUTE }), by).kind, "session");
	assert.equal(usedBy(vm({ connectedAt: NOW }), by).kind, "unknown");
	assert.deepEqual(usedBy(vm({ connectedAt: NOW, madeBy: "ann@mac" }), by), { kind: "made" });
});

it("goes by the lease in the pool", () => {
	const by = { session: ann, at: NOW };
	const lease = { state: "leased", holder: "sam@mac", until: null };
	assert.equal(usedBy(vm({ lease: { state: "free", holder: null, until: null } }), by).kind, "free");
	assert.equal(usedBy(vm({ lease }), by).kind, "leased", "the host doesn't tell of connections");
	assert.equal(usedBy(vm({ lease, connectedAt: NOW }), by).kind, "session");
	assert.equal(usedBy(vm({ lease, connectedAt: NOW }), undefined).kind, "leased");
	assert.equal(usedBy(vm({ lease: { ...lease, holder: null } }), undefined).kind, "unknown");
});

it("takes a maker's session only from Pi Roam's own mark, and only a well-formed one", () => {
	const id = "0199c0de-1a2b-7c3d-8e4f-5a6b7c8d9ea0";
	const agent = { name: "pi-roam", session: id, label: null, later: false };
	assert.equal(makerOf(vm({ agent })), id);
	assert.equal(makerOf(vm({ agent: { ...agent, name: "pi" } })), undefined, "the pi command's sessions are not here");
	assert.equal(makerOf(vm({ agent: { ...agent, session: `${id},${id}` } })), undefined);
	assert.equal(makerOf(vm()), undefined);
	assert.equal(usedBy(vm({ agent }), undefined).kind, "made", "without user@machine too");
});

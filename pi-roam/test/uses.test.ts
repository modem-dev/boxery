// The worker's reports on a real server, from an agent on a faux model.
import assert from "node:assert/strict";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import {
	builtInPlugin,
	refused,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestHarnessOptions,
	type TestServer,
	testHarness,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { UseReports } from "../contract.ts";
import { UsesStore } from "../uses.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
/** The plugin without its `node_modules`, whose Pi Roam holds plugins: a server takes none inside another. */
let copy: string;
before(async () => {
	// An agent of Pi Roam running these tests may have been signed itself.
	for (const name of ["BOXERY_AGENT", "BOXERY_SESSION", "BOXERY_LABEL"]) delete process.env[name];
	copy = await mkdtemp(join(ROOT, "node_modules/plugin-"));
	for (const file of await readdir(ROOT))
		if (/\.(?:json|tsx?|css)$/.test(file)) await cp(join(ROOT, file), join(copy, file));
});
after(() => rm(copy, { recursive: true, force: true }));

let t: TestServer;
let h: TestHarness;
beforeEach(async () => {
	t = await testServer({ plugins: [copy, TEST_MODEL_PROVIDER] }, context);
	const location = { machine: await device(), folder: t.home } as NonNullable<TestHarnessOptions["location"]>;
	h = await testHarness(
		t,
		{ plugins: [copy, builtInPlugin("environments"), builtInPlugin("tools")], location },
		context,
	);
});
afterEach(async () => {
	try {
		await h?.close(context);
	} finally {
		await t?.close(context);
	}
});

const kept = () =>
	t.host.root(async (ctx) => (await (await ctx.get(UsesStore, {})).uses.all.page({}, 100, ctx)).items, context);
const device = () =>
	t.host.root(async (ctx) => (await ctx.get(OneThing, { kind: ThisDevice.name })).thing.value, context);

it("keeps the newest use of each VM, only of this device's, and drops a removed session's", async () => {
	const machine = (await device()) as Parameters<typeof report>[0];
	await report(machine, "demo");
	await report(machine, "demo");
	await report("another-machine" as typeof machine, "far");
	assert.deepEqual(
		(await kept()).map(({ vm, session }) => [vm, session]),
		[["demo", h.session]],
	);
	await refused(
		t.host.root(async (ctx) => (await ctx.get(UseReports, {})).used({ machine, vms: [] }, ctx), context),
		"forbidden",
	);
	const things = await thingsStore(t.host, context);
	await things.removeWorkspace({ workspace: h.workspace }, context);
	for (let tries = 0; tries < 100 && (await kept()).length > 0; tries++) await new Promise((r) => setTimeout(r, 50));
	assert.deepEqual(await kept(), []);
});

async function report(machine: Parameters<Awaited<ReturnType<typeof reports>>["used"]>[0]["machine"], vm: string) {
	await h.host.root(
		async (ctx) => (await ctx.get(UseReports, {})).used({ machine, vms: [{ vm, host: "", cli: true }] }, ctx),
		context,
	);
}
const reports = () => h.host.root((ctx) => ctx.get(UseReports, {}), context);

it("signs a command that makes a VM with the session, and no other", async () => {
	const bash = (command: string) =>
		fauxAssistantMessage([fauxToolCall("bash", { command })], { stopReason: "toolUse" });
	const say = 'echo "[$BOXERY_AGENT $BOXERY_SESSION]"';
	h.respond([
		bash(`true || boxery new demo; ${say}`),
		bash(`true || boxery ls; ${say}`),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	assert.equal((await h.ask("Make a VM.", context)).status, "done");
	const [made, listed] = h.results().map(({ text }) => text);
	assert.match(made ?? "", new RegExp(`\\[pi-roam ${h.session}\\]`));
	assert.match(listed ?? "", /\[ \]/);
	assert.deepEqual(h.errors, []);
});

it("hears of a VM from the agent's own command", async () => {
	h.respond([
		fauxAssistantMessage([fauxToolCall("bash", { command: "true || boxery --host tower run demo ls" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	assert.equal((await h.ask("Use the VM.", context)).status, "done");
	assert.deepEqual(
		(await kept()).map(({ vm, host, cli, session }) => ({ vm, host, cli, session })),
		[{ vm: "demo", host: "tower", cli: true, session: h.session }],
	);
	assert.deepEqual(h.errors, []);
});

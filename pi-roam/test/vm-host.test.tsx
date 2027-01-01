// The setting's row on page stand-ins.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { NEW_VMS, type NewVms, type Seen, VmHostKind } from "../vm-host.ts";
import { VmHostSettings } from "../vm-host-form.tsx";
import web from "../web.tsx";

const pi = ids.workspace("pi");
const setting = ids.thing<typeof VmHostKind>("0199c0d1-1a2b-7c3d-8e4f-5a6b7c8d9e01");

let page: PageStandIns;
afterEach(() => page.close(context));

function Settings({ readOnly }: { readonly readOnly: boolean }) {
	const hold = useThing(VmHostKind, pi, setting, []);
	return hold.kind === "ready" ? <VmHostSettings held={hold.held} readOnly={readOnly} /> : null;
}

const TOWER: Seen = { kind: "listed", boxery: "/b", remote: true, names: ["tower"], pool: "yes" };

type Options = { readonly edit?: boolean; readonly readOnly?: boolean; readonly newVms?: Partial<NewVms> };

async function open(host: string | null, seen: Seen, { edit = true, readOnly = false, newVms = {} }: Options = {}) {
	const ticks = edit ? ["edit", "read"] : ["read"];
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [{ thing: setting, kind: VmHostKind.name, name: "VM host", ticks }],
			},
			serve: [
				standIn(VmHostKind, ({ self }) => ({
					host: () => standInValue(host).watch(self),
					seen: () => standInValue(seen).watch(self),
					choices: () => standInValue(["local", "tower"]).watch(self),
					newVms: () => standInValue({ ...NEW_VMS, ...newVms }).watch(self),
					choose: async () => null,
					setNewVms: async () => null,
				})),
			],
			builtIns: ["things"],
			facets: [{ name: "modem.boxery", facet: web }],
		},
		context,
	);
	page.render(<Settings readOnly={readOnly} />);
}
const row = (name: string) => page.screen.getByRole("combobox", { name: new RegExp(`^${name}`) });
const rows = () =>
	page.screen
		.queryAllByRole("combobox")
		.map((each) => each.getAttribute("aria-labelledby")?.split(" ")[0])
		.map((id) => document.getElementById(id ?? "")?.textContent);
const chosen = () => page.log.calls.filter(({ method }) => method === "choose").map(({ args }) => args);

it("offers Boxery's hosts, and none", async () => {
	await open("tower", TOWER);
	await page.screen.findByText("Agents borrow a VM from the pool on tower first.");
	await page.user.click(row("Host for heavy work"));
	const options = (await page.screen.findAllByRole("option")).map((option) => option.textContent);
	assert.deepEqual(options, ["None", "local", "tower"]);
	await page.user.click(page.screen.getByRole("option", { name: "None" }));
	assert.deepEqual(chosen(), [{ host: null }]);
});

it("is Boxery's page, with the setting named and explained", async () => {
	await open(null, { kind: "checking" });
	await page.screen.findByText("Host for heavy work");
	await page.screen.findByText(/^Agents run installs, builds, tests and browsers in VMs there/);
	await page.screen.findByText("With none, agents choose where to run heavy work.");
});

it("shows only the rows for new VMs that matter", async () => {
	const [HOST, NEW, WAIT, DELETE] = [
		"Host for heavy work",
		"New VMs",
		"Wait for a pool VM",
		"Delete stopped VMs after",
	];
	const bare: Seen = { ...TOWER, pool: "no" };
	for (const [host, seen, newVms, shown] of [
		[null, { kind: "checking" }, {}, [HOST]],
		["tower", TOWER, {}, [HOST, NEW, WAIT, DELETE]],
		["tower", TOWER, { when: "always" }, [HOST, NEW, DELETE]],
		["tower", TOWER, { when: "never" }, [HOST, NEW, WAIT]],
		["tower", bare, {}, [HOST, NEW, DELETE]],
		["tower", bare, { when: "never" }, [HOST, NEW]],
	] as const) {
		await page?.close(context);
		await open(host, seen, { newVms });
		await page.screen.findByText(/replaces the whole page/);
		assert.deepEqual(rows(), shown);
	}
	await page.screen.findByText("tower has no pool. Without new VMs, agents ask you before heavy work.");
});

it("sends only the choice made", async () => {
	await open("tower", TOWER);
	for (const [name, option] of [
		["New VMs", "Whenever they need one"],
		["Wait for a pool VM", "Don't wait"],
		["Delete stopped VMs after", "7 days"],
	] as const) {
		await waitFor(() => row(name));
		await page.user.click(row(name));
		await page.user.click(await page.screen.findByRole("option", { name: option }));
	}
	const sent = page.log.calls.filter(({ method }) => method === "setNewVms").map(({ args }) => args);
	assert.deepEqual(sent, [{ when: "always" }, { wait: 0 }, { deleteDays: 7 }]);
});

it("keeps showing a host Boxery no longer lists, and says so", async () => {
	await open("old", { kind: "gone", why: "host" });
	await page.screen.findByText("Boxery on this device no longer lists old. Choose another.");
	assert.match(row("Host for heavy work").textContent ?? "", /old/);
});

it("offers no choice to a reader, or where it shows from above", async () => {
	for (const as of [{ edit: false }, { readOnly: true }]) {
		await page?.close(context);
		await open("tower", TOWER, as);
		await page.screen.findByText("tower");
		assert.ok(page.screen.queryByRole("combobox") === null);
	}
});

it("says that Boxery couldn't list its hosts, chosen or not", async () => {
	for (const host of ["tower", null]) {
		await page?.close(context);
		await open(host, { kind: "failed" });
		await page.screen.findByText("Boxery couldn't list its hosts.");
		assert.ok(page.screen.queryByText(/^Checking/) === null);
	}
});

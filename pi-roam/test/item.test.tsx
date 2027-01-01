// The item on page stand-ins: its words and its list.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import {
	allow,
	BACKGROUND_CONTEXT as context,
	epochNow,
	epochPlus,
	invalid,
	ordered,
	type ThingId,
} from "@earendil-works/pi-roam/v1";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standInRows, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import { BoxeryPart } from "../boxery-item.tsx";
import { BoxeryStatus, SessionUse, type Status, type Unknown, type Vm } from "../contract.ts";
import { unknown } from "../reach.ts";
import { VmHostKind } from "../vm-host.ts";
import web from "../web.tsx";

type ConversationKey = NonNullable<ComposerButtonProps["where"]["conversation"]>;

const pi = ids.workspace("pi");
const session = ids.session("0199c0d1-1a2b-7c3d-8e4f-5a6b7c8d9e01");
// (a session's id is a UUID)
const other = ids.session("0199c0d2-1a2b-7c3d-8e4f-5a6b7c8d9e02");
const MAIN = "1" as ConversationKey;

/** The conversation's methods the row never calls. */
const unused = async (): Promise<never> => {
	throw invalid("args", "not served here");
};

let page: PageStandIns;
let transcript: unknown[] = [];
let status: Status;
let uses: SessionUse[] = [];
/** The hosts tried again. */
let retried: string[] = [];
/** Boxery's settings as this session has them: what Global's is there, and one of its own. */
let settings: { readonly thing: ThingId; readonly hidden?: boolean }[] = [];
const UseOrder = ordered(SessionUse, { key: ["vm", "host"] });
const ticks: "read"[] = ["read"];

async function open(conversation: ConversationKey | undefined = MAIN, inSession = true) {
	const rows = standInRows("uses", UseOrder, uses);
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [
					{
						workspace: session,
						kind: ids.kind("pi.sessions.session"),
						name: "Work",
						things: settings.map((each) => ({ ...each, kind: VmHostKind.name, name: "Boxery", ticks: ["read"] })),
					},
					{ workspace: other, kind: ids.kind("pi.sessions.session"), name: "Fix the login page" },
				],
			},
			as: { person: ids.person("ann"), name: "Ann", owner: true },
			serve: [
				{ serve: rows.serve },
				{
					serve: (host) =>
						host.serve(
							BoxeryStatus,
							(_params, _principal, _admitted, self) => ({
								status: standInValue(status).watch(self),
								uses: rows.list(self, "uses").value,
								refresh: async () => null,
								checkHost: async ({ host }) => {
									retried.push(host);
									return null;
								},
							}),
							{ admit: (_params, _principal, self) => self.derive([], () => allow({})) },
						),
				},
				{
					session,
					serve: (host) =>
						host.serve(
							AgentConversation,
							(_params, _principal, _admitted, self) => ({
								view: () => standInValue(null).watch(self),
								returned: () => standInValue([]).watch(self),
								submit: unused,
								entries: async () => ({ items: transcript, more: false }),
								image: unused,
								withdraw: unused,
								take: unused,
								abort: unused,
								compact: unused,
								cancelCompaction: unused,
							}),
							{ admit: (_params, _principal, self) => self.derive([], () => allow({ granted: ticks })) },
						),
				},
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "modem.boxery", facet: web }],
			address: `/w/${session}`,
		},
		context,
	);
	const where = inSession ? { workspace: session, session, conversation } : { workspace: pi };
	page.render(<BoxeryPart focus={() => {}} insert={() => {}} where={where} />);
}

type Lease = { state: string; holder: string | null; until: number | null };
const vm = (name: string, running: boolean, lease: Lease | null = null): Vm => ({
	name,
	running,
	lease,
	desktop: false,
	cpus: 4,
	memMiB: 8192,
	madeBy: null,
	agent: null,
	madeAt: null,
	connectedAt: null,
});
const hosts = (running: boolean): Status => ({
	kind: "hosts",
	hosts: [
		{
			name: "tower",
			aliases: [],
			default: false,
			remote: true,
			found: unknown("sign-in", { link: "https://login.tailscale.com/a/x1" }),
		},
		{ name: "local", aliases: [], default: true, remote: false, found: { kind: "vms", vms: [vm("shot", running)] } },
	],
});

beforeEach(() => {
	transcript = [];
	uses = [];
	retried = [];
	settings = [];
});
afterEach(() => page.close(context));

const button = (name: string) => page.screen.findByRole("button", { name });

it("never calls an unchecked host off, and offers its sign-in", async () => {
	status = hosts(false);
	await open();
	await page.user.click(await button("VMs off, tower not checked"));
	assert.equal(
		(await page.screen.findByRole("link", { name: "Reconnect" })).getAttribute("href"),
		"https://login.tailscale.com/a/x1",
	);
	assert.deepEqual(page.errors, []);
});

it("says why a host couldn't be checked, in full on focus or a press, and tries again", async () => {
	const row = (name: string, found: Unknown) => ({ name, aliases: [], default: false, remote: true, found });
	const detail = "ssh: connect to host tower port 22: Operation timed out";
	status = {
		kind: "hosts",
		hosts: [
			row("tower", unknown("offline", { since: Date.now() - 8 * 3_600_000, detail })),
			row("busy", { ...unknown("no-answer"), checking: true }),
			row("old", unknown("key-expired", { link: "https://login.tailscale.com/admin/machines" })),
			row("stale", unknown("sign-in")),
		],
	};
	await open();
	await page.user.click(await button("VMs off, tower not checked"));
	const lines = (await page.screen.findAllByRole("heading", { level: 3 })).map(
		(heading) => heading.parentElement?.textContent,
	);
	assert.deepEqual(lines, [
		"towerOffline, last seen 8 hours agoTry again",
		"busyNo answerChecking…",
		"oldTailscale key expiredOpen Tailscale",
		"staleSign-in neededTry again",
	]);
	const reason = await button("Offline, last seen 8 hours ago");
	reason.focus();
	await page.user.keyboard("{Enter}");
	assert.equal(reason.getAttribute("aria-expanded"), "true");
	await page.screen.findByText(detail);
	await page.screen.findByText(/^Tailscale last saw tower 8 hours ago\./);
	await page.user.click(await button("Checking…"));
	const again = page.screen.getAllByRole("button", { name: "Try again" })[0];
	assert.ok(again);
	await page.user.click(again);
	await waitFor(() => assert.deepEqual(retried, ["tower"]));
	assert.deepEqual(page.errors, []);
});

it("tells a running VM from one this session uses", async () => {
	status = hosts(true);
	await open();
	await button("1 VM running");
	await page.close(context);
	transcript = [
		{
			model: [
				{
					role: "assistant",
					timestamp: Date.now(),
					content: [{ type: "toolCall", name: "bash", arguments: { command: "boxery run shot ls" } }],
				},
			],
		},
	];
	await open();
	await page.user.click(await button("Using shot"));
	// The transcript doesn't say on which machine: whose VM it is, the server alone says.
	await page.screen.findByText("Unknown");
	assert.ok(page.screen.queryByText("This session") === null);
});

it("opens Boxery's settings in effect here from its header", async () => {
	const [far, near] = [
		ids.thing("0199c0d3-0000-7000-8000-000000000001"),
		ids.thing("0199c0d3-0000-7000-8000-000000000002"),
	];
	for (const [listed, opened] of [
		[[{ thing: far }, { thing: near }], near],
		[[{ thing: far, hidden: true }], far],
	] as const) {
		await page?.close(context);
		status = hosts(true);
		settings = [...listed];
		await open();
		await page.user.click(await button("1 VM running"));
		await page.user.click(await button("Boxery settings"));
		assert.equal(page.history.url, `/at/w/${session}/t/${opened}/settings`);
		// The list closes, once its fade is over.
		await waitFor(() => assert.ok(page.screen.queryByRole("heading", { name: "Boxery VMs" }) === null));
	}
	assert.deepEqual(page.errors, []);
});

it("shows on a new session's screen", async () => {
	status = hosts(true);
	await open(undefined, false);
	await page.user.click(await button("1 VM running"));
	await page.screen.findByText("shot");
});

it("says which are free, leased and off, the off ones folded", async () => {
	const lease = { state: "leased", holder: "ann@mac", until: null };
	const free = { state: "free", holder: null, until: null };
	const vms = [vm("pool1", true, free), vm("pool2", true, lease), vm("old", false)];
	status = {
		kind: "hosts",
		hosts: [{ name: "tower", aliases: [], default: false, remote: true, found: { kind: "vms", vms } }],
	};
	await open();
	await page.user.click(await button("1 VM free"));
	await page.screen.findByText("2 on · 16 GB");
	await page.screen.findByText("Free");
	await page.screen.findByText("ann@mac");
	await page.screen.findByText("Leased");
	await page.user.click(await button("What these mean"));
	await page.screen.findByText("In the pool and not leased. An agent can use it now.");
	assert.ok(page.screen.queryByText("old") === null);
	await page.user.click(await button("1 off"));
	await page.screen.findByText("old");
	assert.deepEqual(page.errors, []);
});

it("says when no host is set up", async () => {
	status = { kind: "hosts", hosts: [] };
	await open();
	await page.user.click(await button("No VM hosts"));
	await page.screen.findByText("Set one up with boxery setup.");
});

it("names who used a VM last, and tells the rest on hover", async () => {
	const now = epochNow();
	const vms: Vm[] = [
		vm("mine", true),
		{ ...vm("theirs", true), madeBy: "ann@mac via pi", connectedAt: now },
		vm("secret", true),
		{ ...vm("made", true), madeBy: "ann@tower" },
		vm("bare", true),
		vm("pool1", true, { state: "free", holder: null, until: null }),
	];
	status = {
		kind: "hosts",
		hosts: [{ name: "tower", aliases: [], default: true, remote: true, found: { kind: "vms", vms } }],
	};
	const use = (name: string, by: SessionUse["session"]) => ({
		vm: name,
		host: "tower",
		session: by,
		at: epochPlus(now, -60_000),
	});
	// The page's person has no place for s3: its session is archived, removed or not shared with them.
	uses = [use("mine", session), use("theirs", other), use("secret", ids.session("s3")), use("pool1", other)];
	await open();
	await page.user.click(await button("1 VM free"));
	for (const text of ["This session", "Another session", "ann@tower", "Unknown"]) await page.screen.findByText(text);
	const theirs = await page.screen.findByRole("link", { name: "Fix the login page" });
	assert.match(theirs.getAttribute("href") ?? "", new RegExp(other));
	assert.equal(page.screen.getAllByText("Fix the login page").length, 1, "a free VM is nobody's");
	await page.user.hover(theirs);
	await page.screen.findByText("1 minute ago");
	await page.screen.findByText("ann@mac via pi");
	assert.deepEqual(page.errors, []);
});

it("names the session that made a VM as a link, and only where the reader may open it", async () => {
	const by = (name: string, agent: Partial<NonNullable<Vm["agent"]>>): Vm => ({
		...vm(name, true),
		madeBy: "ann@tower",
		agent: { name: "pi-roam", session: null, label: null, later: false, ...agent },
	});
	const vms = [
		by("roam", { session: other }),
		by("here", { session }),
		by("hidden", { session: "0199c0de-1a2b-7c3d-8e4f-5a6b7c8d9ea0" }),
		by("labelled", { session: "0199c0de-1a2b-7c3d-8e4f-5a6b7c8d9eb0", label: "login bug" }),
		by("odd", { session: "../x,y" }),
		by("cli", { name: "pi", session: "0199c0df-1a2b-7c3d-8e4f-5a6b7c8d9ec0", later: true }),
		by("client", { name: "claude-code" }),
	];
	status = {
		kind: "hosts",
		hosts: [{ name: "tower", aliases: [], default: true, remote: true, found: { kind: "vms", vms } }],
	};
	await open();
	await page.user.click(await button("7 VMs running"));
	const link = await page.screen.findByRole("link", { name: "Fix the login page" });
	assert.match(link.getAttribute("href") ?? "", new RegExp(other));
	const others = ["another Pi session", "another Pi session (login bug)", "pi-roam (../x,y)", "ann@tower"];
	for (const text of ["this session", ...others]) await page.screen.findByText(text);
	assert.equal(page.screen.getAllByRole("link").length, 1);
	await page.user.hover(await page.screen.findByText("pi (0199c0df)"));
	await page.screen.findByText("pi (0199c0df-1a2b-7c3d-8e4f-5a6b7c8d9ec0)");
	await page.screen.findByText("Agent and session were added later.");
	assert.deepEqual(page.errors, []);
});

it("opens a VM's details with a press on its name, for a keyboard or touch, and says its signs in words", async () => {
	const lease = { state: "leased", holder: "ann@mac", until: Date.now() + 3_600_000 };
	const vms = [
		{ ...vm("pool1", true, lease), desktop: true },
		vm("odd", true, { ...lease, state: "broken", holder: null }),
	];
	const at = { aliases: [], default: false, remote: true };
	status = {
		kind: "hosts",
		hosts: [
			{ name: "exe", ...at, found: { kind: "vms", vms: [] } },
			{ name: "tower", ...at, found: { kind: "vms", vms } },
			{ name: "spare", ...at, found: { kind: "checking" } },
			{ name: "lost", ...at, found: unknown("unknown") },
		],
	};
	await open();
	await page.user.click(await button("2 VMs running"));
	const sections = (await page.screen.findAllByRole("heading", { level: 3 })).map(
		(heading) => heading.parentElement?.textContent,
	);
	assert.deepEqual(sections, ["exeNo VMs", "tower2 on · 16 GB", "spareChecking…", "lostCouldn't checkTry again"]);
	await page.screen.findByText("broken");
	assert.ok(page.screen.queryByText("Unknown") === null, "the pool's word says more");
	const name = await button("pool1, Leased, desktop");
	assert.equal(name.getAttribute("aria-expanded"), "false");
	name.focus();
	await page.user.keyboard("{Enter}");
	await page.screen.findByText(/^Leased, in the pool, until /);
	await page.screen.findByText("Screen and browser");
	assert.equal(name.getAttribute("aria-expanded"), "true");
	assert.deepEqual(page.errors, []);
});

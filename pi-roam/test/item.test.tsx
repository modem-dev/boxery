// The item on page stand-ins: its words and its list.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, BACKGROUND_CONTEXT as context, invalid } from "@earendil-works/pi-roam/v1";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { BoxeryPart } from "../boxery-item.tsx";
import { BoxeryStatus, type Status } from "../contract.ts";
import web from "../web.tsx";

type ConversationKey = NonNullable<ComposerButtonProps["where"]["conversation"]>;

const pi = ids.workspace("pi");
const session = ids.session("s1");
const MAIN = "1" as ConversationKey;

/** The conversation's methods the row never calls. */
const unused = async (): Promise<never> => {
	throw invalid("args", "not served here");
};

let page: PageStandIns;
let transcript: unknown[] = [];
let status: Status;
const ticks: "read"[] = ["read"];

async function open(conversation: ConversationKey | undefined = MAIN, inSession = true) {
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: session, kind: ids.kind("pi.sessions.session"), name: "Work" }],
			},
			as: { person: ids.person("ann"), name: "Ann", owner: true },
			serve: [
				{
					serve: (host) =>
						host.serve(
							BoxeryStatus,
							(_params, _principal, _admitted, self) => ({
								status: standInValue(status).watch(self),
								refresh: async () => null,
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
const vm = (name: string, running: boolean, lease: Lease | null = null) => ({
	name,
	running,
	lease,
	desktop: false,
	cpus: 4,
	memMiB: 8192,
});
const hosts = (running: boolean): Status => ({
	kind: "hosts",
	hosts: [
		{
			name: "tower",
			aliases: [],
			default: false,
			remote: true,
			found: { kind: "unknown", signIn: "https://login.tailscale.com/a/x1" },
		},
		{ name: "local", aliases: [], default: true, remote: false, found: { kind: "vms", vms: [vm("shot", running)] } },
	],
});

beforeEach(() => {
	transcript = [];
});
afterEach(() => page.close(context));

const button = (name: string) => page.screen.findByRole("button", { name });

it("never calls an unchecked host off, and offers its sign-in", async () => {
	status = hosts(false);
	await open();
	await page.user.click(await button("VMs off, tower not checked"));
	await page.screen.findByText("Not used in this session recently");
	assert.equal(
		(await page.screen.findByRole("link", { name: "Sign in" })).getAttribute("href"),
		"https://login.tailscale.com/a/x1",
	);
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
	await button("Using shot");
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
	await page.screen.findByText("2 on · 16 GB RAM");
	await page.screen.findByText("Free");
	await page.screen.findByText("by ann@mac");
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

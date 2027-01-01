// What the setting needs to know of Boxery's hosts: their names, and whether the chosen one has a pool. Checked only while
// somebody holds the setting, and seldom: a pool comes or goes with an admin's command.
import {
	arr,
	bool,
	type FacetHost,
	method,
	nul,
	obj,
	type PiRoamPrincipal,
	type Static,
	str,
	union,
	untilAborted,
} from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { findBoxery, hostsOf, LOCAL_LIMIT, REMOTE_LIMIT, type Run, runner } from "./boxery.ts";
import { boxeryPlugin } from "./plugin.ts";
import { Choice, NEW_VMS, NewVms, type Seen, VmHostKind } from "./vm-host.ts";

const LISTED_FOR = 60_000;
const POOL_FOR = 10 * 60_000;
/** After a failure: each try of a host wanting a sign-in asks Tailscale for a new one. */
const FAILED_FOR = 15 * 60_000;
/** How often a holder asks; most asks find nothing due. */
const ASK_EVERY = 60_000;

const Facts = obj({
	/** Where Boxery is on this device; null: not installed. */
	boxery: union([str(), nul()]),
	/** Null until listed once; as last listed after a failure. */
	hosts: union([arr(obj({ name: str(), aliases: arr(str()), destination: union([str(), nul()]) })), nul()]),
	/** Whether the last try to list them failed. */
	failed: bool(),
	/** The hosts whose pool was seen, as last seen. */
	pools: arr(obj({ host: str(), pool: bool() })),
});
export type Facts = Static<typeof Facts>;

export const HostFacts = boxeryPlugin.local("host-facts", {
	version: 1,
	params: {},
	members: {
		facts: Facts,
		/** Checks what is due: the list of hosts, and `host`'s pool. */
		look: method(obj({ host: Choice })),
	},
});

const Chosen = boxeryPlugin.thingValue(VmHostKind, "choice", {
	version: 1,
	schema: obj({ host: Choice }),
	empty: { host: null },
});

/** A value of its own: a change of one never writes the other. */
const ChosenNewVms = boxeryPlugin.thingValue(VmHostKind, "new-vms", { version: 1, schema: NewVms, empty: NEW_VMS });

/** The fields of `change` over `now`. */
const changed = (now: NewVms, { when, wait, deleteDays }: Partial<{ [K in keyof NewVms]: NewVms[K] | undefined }>) => ({
	when: when ?? now.when,
	wait: wait ?? now.wait,
	deleteDays: deleteDays ?? now.deleteDays,
});

/** What `facts` says of the chosen `name`. */
export function seenOf(name: string, { boxery, hosts, failed, pools }: Facts): Seen {
	if (boxery === null) return { kind: "gone", why: "boxery" };
	if (hosts === null) return { kind: failed ? "failed" : "checking" };
	const host = hosts.find((each) => each.name === name || each.aliases.includes(name));
	if (host === undefined) return { kind: "gone", why: "host" };
	const pool = pools.find((each) => each.host === name)?.pool;
	return {
		kind: "listed",
		boxery,
		remote: host.destination !== null,
		names: [
			...new Set([host.name, ...host.aliases, ...(host.destination === null ? [] : [machineIn(host.destination)])]),
		],
		pool: pool === undefined ? "unknown" : pool ? "yes" : "no",
	};
}

/** The machine an ssh destination names: "tower" for "me@tower.example.com"; an IP address as it is. */
function machineIn(destination: string): string {
	const at = destination
		.replace(/^ssh:\/\//, "")
		.replace(/^.*@/, "")
		.replace(/:\d+$/, "");
	return /^[\d.]+$|:/.test(at) ? at : (at.split(".")[0] ?? at);
}

function found() {
	const boxery = findBoxery();
	return boxery === undefined ? undefined : { boxery, run: runner(boxery) };
}

/** Boxery's answers, each kept until it is due again. One for the plugin's life, so a page opened again asks no host. */
export class Looker {
	#facts: Facts;
	readonly #find: () => { readonly boxery: string; readonly run: Run } | undefined;
	readonly #due = new Map<string, number>();
	readonly #asking = new Map<string, Promise<void>>();

	constructor(find = found) {
		this.#find = find;
		this.#facts = { boxery: find()?.boxery ?? null, hosts: null, failed: false, pools: [] };
	}

	get facts(): Facts {
		return this.#facts;
	}

	async look(host: string | null, show: (facts: Facts) => void): Promise<void> {
		// Looked for each time: Boxery may be installed, or gone, since.
		const now = this.#find();
		this.#facts = { ...this.#facts, boxery: now?.boxery ?? null };
		if (now === undefined) return show(this.#facts);
		const { run } = now;
		await this.#once("", async () => {
			const hosts = await run(["host", "ls", "--json"], LOCAL_LIMIT)
				.then(({ ok, out }) => (ok ? hostsOf(out) : undefined))
				.catch(() => undefined);
			this.#facts = {
				...this.#facts,
				failed: hosts === undefined,
				hosts:
					hosts?.map(({ name, aliases, destination }) => ({ name, aliases, destination })) ?? this.#facts.hosts,
			};
			return LISTED_FOR;
		});
		show(this.#facts);
		const at =
			host === null
				? undefined
				: this.#facts.hosts?.find(({ name, aliases }) => name === host || aliases.includes(host));
		if (host === null || at === undefined) return;
		await this.#once(`${host} ${at.destination}`, async () => {
			const { ok, out } = await run(
				["--host", host, "pool", "ls", "--json"],
				at.destination === null ? LOCAL_LIMIT : REMOTE_LIMIT,
			);
			if (!ok) return FAILED_FOR;
			const pool = (JSON.parse(out) as unknown[]).length > 0;
			this.#facts = {
				...this.#facts,
				pools: [...this.#facts.pools.filter((each) => each.host !== host), { host, pool }],
			};
			return POOL_FOR;
		});
		show(this.#facts);
	}

	/** Runs `ask` when `key` is due, one at a time; it answers how long it holds. An answer it can't read is a failure. */
	async #once(key: string, ask: () => Promise<number>): Promise<void> {
		const under = this.#asking.get(key);
		if (under !== undefined) return under;
		if ((this.#due.get(key) ?? 0) > Date.now()) return;
		const asking = ask()
			.catch(() => FAILED_FOR)
			.then((holds) => {
				this.#due.set(key, Date.now() + holds);
				this.#asking.delete(key);
			});
		this.#asking.set(key, asking);
		return asking;
	}
}

export function serveVmHost(host: FacetHost<PiRoamPrincipal>): void {
	const looker = new Looker();
	host.serve(HostFacts, (_params, self) => {
		const facts = self.writable<Facts>(looker.facts);
		return {
			facts: self.derive([facts], ([now]) => now),
			look: async ({ host }) => {
				await looker.look(host, (now) => facts.set(now));
				return null;
			},
		};
	});
	thingServer(host, VmHostKind, {
		values: [Chosen, ChosenNewVms],
		implement: ({ thing, granted, self }) => {
			const chosen = Chosen.at(self, thing);
			const newVms = ChosenNewVms.at(self, thing);
			const known = self.get(HostFacts, {});
			self.onLive(async (ctx) => {
				const look = () => {
					const { host } = chosen.value.value;
					// Unset, only a person who may choose needs the hosts.
					if (host !== null || granted.has("edit")) void known.look({ host }, ctx).catch(() => {});
				};
				look();
				const timer = setInterval(look, ASK_EVERY);
				const watch = await chosen.value.watch(ctx);
				try {
					watch.start(async () => look());
					await untilAborted(ctx);
				} finally {
					clearInterval(timer);
					await watch.stop();
				}
			});
			return {
				host: () => self.derive([chosen.value], ([{ host }]) => host),
				seen: () =>
					self.derive(
						[chosen.value, known.facts],
						([{ host }, facts]): Seen =>
							host === null
								? { kind: facts.hosts === null && facts.failed ? "failed" : "checking" }
								: seenOf(host, facts),
					),
				choices: () => self.derive([known.facts], ([{ hosts }]) => hosts?.map(({ name }) => name) ?? null),
				newVms: () => newVms.value,
				setNewVms: (change, ctx) => newVms.update((now) => changed(now, change), ctx),
				choose: async ({ host }, ctx) => {
					await chosen.update(() => ({ host }), ctx);
					return null;
				},
			};
		},
		making: async ({ thing, input }, ctx) => {
			await Chosen.start(thing, { host: input.host ?? null }, ctx);
			if (input.newVms !== undefined) await ChosenNewVms.start(thing, changed(NEW_VMS, input.newVms), ctx);
		},
	});
}

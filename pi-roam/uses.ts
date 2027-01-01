// Which session last worked in each VM: its worker tells after each tool call, and one row a VM is kept here.
import {
	allow,
	constant,
	deny,
	EpochMs,
	epochNow,
	epochPlus,
	eq,
	type FacetHost,
	lt,
	method,
	obj,
	type PiRoamPrincipal,
	queries,
	query,
	SessionId,
	str,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { findBoxery, hostsOf, LOCAL_LIMIT, runner } from "./boxery.ts";
import { SessionUse, UseReports } from "./contract.ts";
import { boxeryPlugin } from "./plugin.ts";

/** A use this old says nothing about who has the VM now. */
const KEPT = 30 * 24 * 60 * 60_000;
/** How long the CLI's default host is taken to stay the same. */
const DEFAULT_FOR = 30_000;

/** The uses kept: the newest of each VM as calls name it. */
export const UsesStore = boxeryPlugin.local("uses", {
	version: 1,
	params: {},
	members: {
		uses: queries(SessionUse, { all: obj({}) }),
		record: method(obj({ vm: str(), host: str(), session: SessionId })),
		forgetSession: method(obj({ session: SessionId })),
	},
});

const Uses = boxeryPlugin.table("vm-uses", {
	version: 1,
	columns: { vm: str(), host: str(), session: SessionId, at: EpochMs },
	key: ["vm", "host"],
});

/** The host a command without `--host` goes to, asked of Boxery now and then; "" where it can't say. */
function defaultHosts(): () => Promise<string> {
	let last: { readonly at: number; readonly name: Promise<string> } | undefined;
	const ask = async () => {
		const boxery = findBoxery();
		if (boxery === undefined) return "";
		try {
			const { out } = await runner(boxery)(["host", "ls", "--json"], LOCAL_LIMIT);
			return hostsOf(out).find((each) => each.default)?.name ?? "";
		} catch {
			return "";
		}
	};
	return () => {
		if (last === undefined || last.at + DEFAULT_FOR < Date.now()) last = { at: Date.now(), name: ask() };
		return last.name;
	};
}

export function serveUses(host: FacetHost<PiRoamPrincipal>): void {
	const defaultHost = defaultHosts();
	host.serve(UsesStore, (_params, self) => {
		const uses = self.table(Uses);
		return {
			uses: self.queries(
				uses,
				{ map: (row) => row },
				// The key: every row, one for each VM used in the last month.
				{ all: (_args: Record<never, never>) => query(Uses) },
			),
			record: (use, ctx) =>
				self.tx(async (tx) => {
					const at = epochNow();
					tx.put(uses, { ...use, at });
					tx.deleteWhere(uses, (row) => lt(row.at, epochPlus(at, -KEPT)));
					return null;
				}, ctx),
			forgetSession: ({ session }, ctx) =>
				self.tx(async (tx) => {
					tx.deleteWhere(uses, (row) => eq(row.session, session));
					return null;
				}, ctx),
		};
	});
	host.serve(
		UseReports,
		(_params, _principal, { session }, self) => {
			const store = self.get(UsesStore, {});
			const device = self.get(OneThing, { kind: ThisDevice.name });
			return {
				used: async ({ machine, vms }, ctx) => {
					// Another machine has Boxery hosts of its own, which may give the same names to other VMs.
					if (machine !== device.thing.value) return null;
					// The default now: later it may be another host, with a VM of the same name.
					for (const { vm, host, cli } of vms)
						await store.record({ vm, host: host === "" && cli ? await defaultHost() : host, session }, ctx);
					return null;
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(
					principal.kind === "worker"
						? allow({ session: principal.session })
						: deny("boxery: a session's worker only"),
				),
		},
	);
}

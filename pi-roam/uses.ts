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
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { NAMED_VM, SessionUse, UseReports } from "./contract.ts";
import { boxeryPlugin } from "./plugin.ts";

/** A use this old says nothing about who has the VM now. */
const KEPT = 30 * 24 * 60 * 60_000;

/** The uses kept: the newest of each VM as calls name it. */
export const UsesStore = boxeryPlugin.local("uses", {
	version: 1,
	params: {},
	members: {
		uses: queries(SessionUse, { all: obj({}) }),
		record: method(obj({ ...NAMED_VM, session: SessionId })),
		forgetSession: method(obj({ session: SessionId })),
	},
});

const Uses = boxeryPlugin.table("uses", {
	version: 1,
	columns: { ...NAMED_VM, session: SessionId, at: EpochMs },
	key: ["vm", "host"],
});

export function serveUses(host: FacetHost<PiRoamPrincipal>): void {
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
					for (const vm of vms) await store.record({ ...vm, session }, ctx);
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

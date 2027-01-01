// Boxery's status on the server, for the owner alone: it runs only while a page shows it. Beside it, which session
// worked in which VM (`uses.ts`), and the settings (`host-facts.ts`).
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { admitOwner } from "@earendil-works/pi-roam/v1/server";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { findBoxery, type Memory, runner, Watcher } from "./boxery.ts";
import { BoxeryStatus, type Status } from "./contract.ts";
import { serveVmHost } from "./host-facts.ts";
import { serveUses, UsesStore } from "./uses.ts";

export default defineFacet((host, self) => {
	serveUses(host);
	serveVmHost(host);
	self.contribute(SessionRemoved, async (session, ctx) => {
		await (await ctx.get(UsesStore, {})).forgetSession({ session }, ctx);
	});
	const memory: Memory = new Map();
	host.serve(
		BoxeryStatus,
		(_params, _principal, _admitted, self) => {
			const uses = self.get(UsesStore, {});
			const boxery = findBoxery();
			const status = self.writable<Status>({ kind: boxery === undefined ? "missing" : "checking" });
			const watcher =
				boxery === undefined
					? undefined
					: new Watcher(runner(boxery), runner("/usr/bin/ssh"), (now) => status.set(now), memory);
			self.open(
				async () => watcher?.start(),
				() => watcher?.close(),
			);
			return {
				status: self.derive([status], ([now]) => now),
				uses: self.list("uses", [[uses.uses.all, {}]]).value,
				refresh: async () => {
					await watcher?.check(true);
					return null;
				},
			};
		},
		{ admit: admitOwner },
	);
});

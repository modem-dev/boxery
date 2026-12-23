// Boxery's status on the server, for the owner alone. It runs only while a page shows it.
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { admitOwner } from "@earendil-works/pi-roam/v1/server";
import { findBoxery, type Memory, runner, Watcher } from "./boxery.ts";
import { BoxeryStatus, type Status } from "./contract.ts";

export default defineFacet((host) => {
	const memory: Memory = new Map();
	host.serve(
		BoxeryStatus,
		(_params, _principal, _admitted, self) => {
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
				refresh: async () => {
					await watcher?.check(true);
					return null;
				},
			};
		},
		{ admit: admitOwner },
	);
});

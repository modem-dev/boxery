// Boxery's status on the server, for the owner alone: it runs only while a page shows it. Beside it, which session
// worked in which VM (`uses.ts`), and the settings (`host-facts.ts`).
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { admitOwner } from "@earendil-works/pi-roam/v1/server";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { findBoxery, forget, type Memory, runner, Watcher } from "./boxery.ts";
import { BoxeryStatus, type Status } from "./contract.ts";
import { serveVmHost } from "./host-facts.ts";
import { boxeryPlugin } from "./plugin.ts";
import { findTailscale, TAILSCALE_ENV, Tailscale } from "./reach.ts";
import { serveUses, UsesStore } from "./uses.ts";

export default defineFacet((host, self) => {
	serveUses(host);
	serveVmHost(host);
	self.contribute(SessionRemoved, async (session, ctx) => {
		await (await ctx.get(UsesStore, {})).forgetSession({ session }, ctx);
	});
	const memory: Memory = new Map();
	const inTailnet = new Set<string>();
	// Sign-ins waited for outlive the page, not the plugin.
	contribute(host, boxeryPlugin.id("sign-ins"), (self) => {
		self.open(async () => memory, forget);
	});
	const ssh = runner("/usr/bin/ssh");
	host.serve(
		BoxeryStatus,
		(_params, _principal, _admitted, self) => {
			const uses = self.get(UsesStore, {});
			const boxery = findBoxery();
			const tailscale = findTailscale();
			const status = self.writable<Status>({ kind: boxery === undefined ? "missing" : "checking" });
			const watcher =
				boxery === undefined
					? undefined
					: new Watcher(
							runner(boxery),
							ssh,
							(now) => status.set(now),
							memory,
							tailscale === undefined
								? undefined
								: new Tailscale(runner(tailscale, TAILSCALE_ENV), ssh, inTailnet),
						);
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
				checkHost: async ({ host }) => {
					await watcher?.retry(host);
					return null;
				},
			};
		},
		{ admit: admitOwner },
	);
});

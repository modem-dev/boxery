// How busy the selected host is: `boxery-host stats` (host/stats.mjs), for `boxery host stats` and
// vm_info host_stats.
import { currentHost } from "./boxery-core.mjs";
import { hostRun } from "./profile.mjs";
import { upgradeHint } from "./versions.mjs";
/** @import { HostRunOpts } from "./profile.mjs" */

/** `boxery-host stats ARGS` on the selected host. @param {string[]} args @param {HostRunOpts} [opts] */
export async function hostStats(args, opts = {}) {
	try { return await hostRun(["stats", ...args], { timeout: 30_000, ...opts }); }
	catch (e) {
		if (!/unknown command: stats\b/.test(/** @type {Error} */ (e).message)) throw e;
		const { name } = opts.host ?? currentHost();
		throw new Error(`host ${name} runs a boxery without 'stats'; upgrade it: ${upgradeHint(name)}`);
	}
}

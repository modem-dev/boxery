// Auto-delete: a VM whose owner opted in (new --auto-delete, or the auto-delete command) is removed once it
// has been stopped for that many days. Never a running VM, a pool VM, or one with snapshots.
// The reaper (boxery-host reap, every minute) runs sweepAutoDelete: it notes when it first sees such a VM
// stopped, forgets that when it sees it in any other state, and removes it when the time is up. Any command
// that changes or copies the VM starts the time over too (host/cli.mjs, __dispatch). The removal checks
// everything again under the VM's lifecycle lock, so a command that got there first wins.
import { now } from "./boxery-leases.mjs";
import { hostUsage } from "./help.mjs";
import { fail, hint, log, validName } from "./util.mjs";
import { autoDeleteAt, clearStopped, noteStopped, setAutoDelete, vmRecord, vmRecords } from "./vm-records.mjs";
import { AUTO_DELETE_DAYS, removeVm, stoppedAs } from "./vms.mjs";
/** @import { Runtime } from "./runtime.mjs" */

const MAX_DAYS = 365;

/** auto-delete NAME [DAYS|off] @param {Runtime} rt @param {string[]} args */
export async function autoDelete(rt, [name, value = String(AUTO_DELETE_DAYS), ...rest]) {
	if (!name || rest.length) fail(hostUsage("auto-delete"));
	validName(name);
	const days = value === "off" ? null : /^[0-9]{1,3}$/.test(value) ? Number(value) : NaN;
	if (days !== null && !(days >= 1 && days <= MAX_DAYS)) fail(`auto-delete takes a number of days from 1 to ${MAX_DAYS}, or off`);
	if (!await rt.vms.exists(name)) fail(`no such vm: ${name}`);
	if (days === null) {
		setAutoDelete(rt.db(), name, null);
		log(`${name} is kept until you remove it`);
		return;
	}
	if (rt.poolRow(name)) fail(`${name} is a pool VM: it is reset after each lease, not deleted`);
	setAutoDelete(rt.db(), name, days); // the time starts now, even for a VM stopped long ago
	log(`${name} will be deleted once it has been stopped for ${days} day(s); keep it with: ${hint(`auto-delete ${name} off`)}`);
}

/** One reaper pass. lock runs a held-lock callback for a VM. One VM's failure doesn't stop the others.
 *  @param {Runtime} rt @param {(name: string, callback: string, argv: string[]) => Promise<unknown>} lock */
export async function sweepAutoDelete(rt, lock) {
	const db = rt.db();
	const opted = Object.entries(vmRecords(db)).flatMap(([name, r]) => (r.auto_delete_days != null ? [name] : []));
	if (!opted.length) return; // the usual case costs no backend call
	const states = new Map((await rt.vms.list()).map((v) => [v.name, v.state]));
	/** @type {string[]} */
	const due = [];
	for (const name of opted) {
		const state = states.get(name);
		if (state === undefined) continue; // gone from the backend: drift repair's
		if (!stoppedAs(rt, state) || rt.poolRow(name)) { clearStopped(db, name); continue; }
		noteStopped(db, name, now());
		if (isDue(rt, name)) due.push(name);
	}
	if (!due.length) return;
	const images = await rt.vms.images();
	for (const name of due) {
		if (hasImages(images, name)) continue; // kept while it has snapshots
		// In use by another operation: that starts its time over, and waiting for it would hold up the reaper.
		if (db.prepare("SELECT 1 FROM operation_locks WHERE resource IN (?, '*')").get(name)) continue;
		try { await lock(name, "_auto_delete", [name]); }
		catch (e) { log(`auto-delete of ${name} failed: ${/** @type {Error} */ (e).message}; the next run looks again`); }
	}
}
/** @param {Runtime} rt @param {string} name */
const isDue = (rt, name) => { const at = autoDeleteAt(vmRecord(rt.db(), name)); return at != null && at <= now(); };
/** @param {{ image: string }[]} images @param {string} name */
const hasImages = (images, name) => images.some((i) => i.image.startsWith(`${name}@`));

/** Held-lock callback: remove NAME if it is still due. @param {Runtime} rt @param {string} name */
export async function autoDeleteHeld(rt, name) {
	rt.requireLock(name);
	if (!isDue(rt, name) || rt.poolRow(name)) return;
	const vm = (await rt.vms.list()).find((v) => v.name === name);
	if (!vm || !stoppedAs(rt, vm.state) || hasImages(await rt.vms.images(), name)) return;
	log(`${name} has been stopped for ${vmRecord(rt.db(), name).auto_delete_days} day(s): deleting it (auto-delete)`);
	await removeVm(rt, name, "auto-delete");
}

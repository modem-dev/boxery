// How busy this machine is right now (`boxery-host stats`): CPU, memory, and the disk VMs are stored on.
// Read when asked: no daemon, no history, no VM inventory and no guest, so asking costs the host next to
// nothing. CPU use needs two reads of the kernel's counters; the process sleeps in between.
import { readFileSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { cpus, loadavg, totalmem } from "node:os";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { BACKENDS, declared } from "../backends/index.mjs";
import { hostUsage } from "./help.mjs";
import { fail, print, sleep } from "./util.mjs";
/** @import { Runtime } from "./runtime.mjs" */

/** Cumulative CPU time over all CPUs, in any one unit. @typedef {{ count: number, busy: number, total: number }} CpuTimes */
/** @typedef {{ count: number, used_percent: number, load: number[] }} CpuStats */
/** @typedef {{ total_mib: number, available_mib: number }} MemoryStats */
/** @typedef {{ path: string, total_gib: number, free_gib: number }} DiskStats */
/** docs/cli.md. @typedef {{ schemaVersion: 1, status: "ok" | "busy" | "unknown", reasons: string[], cpu: CpuStats | null, memory: MemoryStats | null, disk: DiskStats | null }} HostStats */

const SAMPLE_MS = 500;
const MIB = 1024 ** 2, GIB = 1024 ** 3;
/** Past any of these the host is `busy` (docs/hosts.md). */
const BUSY = { cpuPercent: 90, memoryPercent: 10, diskGib: 10 };

/** /proc/stat → CPU times. Guest time is already part of user time; waiting for IO is idle.
 *  @param {string} text @returns {CpuTimes} */
export function parseProcStat(text) {
	const [user = 0, nice = 0, system = 0, idle = 0, iowait = 0, irq = 0, softirq = 0, steal = 0] = (/^cpu +(.*)$/m.exec(text)?.[1] ?? "").split(" ").map(Number);
	const busy = user + nice + system + irq + softirq + steal;
	return { count: text.match(/^cpu\d+ /gm)?.length ?? 0, busy, total: busy + idle + iowait };
}

/** /proc/meminfo → bytes that programs can still get without swapping, or null. @param {string} text */
export function parseMeminfo(text) {
	const kib = /^MemAvailable: +(\d+) kB$/m.exec(text)?.[1];
	return kib === undefined ? null : Number(kib) * 1024;
}

/** macOS vm_stat → the same. Its free pages alone are always few: inactive and speculative ones are
 *  given up on demand. @param {string} text */
export function parseVmStat(text) {
	const size = /page size of (\d+) bytes/.exec(text)?.[1];
	const pages = ["free", "inactive", "speculative"].map((k) => new RegExp(`^Pages ${k}: +(\\d+)\\.$`, "m").exec(text)?.[1]);
	return size === undefined || pages.includes(undefined) ? null : pages.reduce((sum, n) => sum + Number(n), 0) * Number(size);
}

/** @returns {CpuTimes} */
function cpuTimes() {
	// (not os.cpus() on Linux: it also reads every CPU's clock speed, which is slow on large hosts)
	if (process.platform === "linux") return parseProcStat(readFileSync("/proc/stat", "utf8"));
	const all = cpus();
	let busy = 0, idle = 0;
	for (const { times: t } of all) { busy += t.user + t.nice + t.sys + t.irq; idle += t.idle; }
	return { count: all.length, busy, total: busy + idle };
}

/** @returns {MemoryStats | null} */
function memory() {
	let available = null;
	try {
		available = process.platform === "linux" ? parseMeminfo(readFileSync("/proc/meminfo", "utf8"))
			: parseVmStat(execFileSync("/usr/bin/vm_stat", { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }));
	} catch { /* unknown */ }
	return available === null ? null : { total_mib: Math.round(totalmem() / MIB), available_mib: Math.round(available / MIB) };
}

/** The filesystem DIR is on, or will be on once it exists. @param {string} dir @returns {Promise<DiskStats | null>} */
async function disk(dir) {
	const gib = (/** @type {number} */ bytes) => Math.round((bytes / GIB) * 10) / 10;
	for (let at = path.resolve(dir); ; at = path.dirname(at)) {
		try {
			const s = await statfs(at);
			return { path: dir, total_gib: gib(s.blocks * s.bsize), free_gib: gib(s.bavail * s.bsize) };
		} catch (e) {
			if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT" || at === path.dirname(at)) return null;
		}
	}
}

/** Percent of CPU time used between two reads. @param {CpuTimes} a @param {CpuTimes} b */
export const usedPercent = (a, b) => (b.total > a.total ? Math.min(100, Math.max(0, Math.round(((b.busy - a.busy) / (b.total - a.total)) * 100))) : 0);

/** Why a host with these numbers is busy; none: it isn't. @param {Pick<HostStats, "cpu" | "memory" | "disk">} s */
export function busyReasons({ cpu, memory: mem, disk: d }) {
	const reasons = [];
	if (cpu && cpu.used_percent >= BUSY.cpuPercent) reasons.push(`CPU is ${cpu.used_percent}% used`);
	if (cpu && cpu.load[0] >= cpu.count) reasons.push(`load is ${cpu.load[0]} on ${cpu.count} CPUs`);
	if (mem && mem.available_mib * 100 < mem.total_mib * BUSY.memoryPercent) reasons.push(`only ${mem.available_mib} of ${mem.total_mib} MiB memory is available`);
	if (d && d.free_gib < BUSY.diskGib) reasons.push(`only ${d.free_gib} GiB of disk is free`);
	return reasons;
}

/** @param {Runtime} rt @returns {Promise<HostStats>} */
async function hostStats(rt) {
	// VMs on a provider's machines: this machine's numbers would say nothing about them.
	const c = declared(rt.backend) ? BACKENDS[rt.backend].capabilities.hostStats : null;
	if (c?.status === "unsupported") return { schemaVersion: 1, status: "unknown", reasons: [c.note], cpu: null, memory: null, disk: null };
	const dir = await rt.vms.storageDir();
	const [mem, space] = [memory(), dir ? await disk(dir) : null];
	// Last, so that what this command itself does isn't in the sample.
	const before = cpuTimes();
	await sleep(SAMPLE_MS);
	const after = cpuTimes();
	const now = { cpu: { count: after.count, used_percent: usedPercent(before, after), load: loadavg().map((l) => Math.round(l * 100) / 100) }, memory: mem, disk: space };
	const reasons = busyReasons(now);
	return { schemaVersion: 1, status: reasons.length ? "busy" : "ok", reasons, ...now };
}

/** @param {Runtime} rt @param {string[]} args */
export async function stats(rt, args) {
	if (args.some((a) => a !== "--json") || args.length > 1) fail(hostUsage("stats"));
	const s = await hostStats(rt);
	if (args.includes("--json")) return print(JSON.stringify(s));
	const gib = (/** @type {number} */ mib) => (mib / 1024).toFixed(1);
	print([
		`status: ${s.status}${s.reasons.length ? ` (${s.reasons.join("; ")})` : ""}`,
		...(s.status === "unknown" ? [] : [
			s.cpu ? `cpu:    ${s.cpu.used_percent}% of ${s.cpu.count} CPUs used; load ${s.cpu.load.join(" ")}` : "cpu:    unknown",
			s.memory ? `memory: ${gib(s.memory.available_mib)} of ${gib(s.memory.total_mib)} GiB available` : "memory: unknown",
			s.disk ? `disk:   ${s.disk.free_gib} of ${s.disk.total_gib} GiB free (${s.disk.path})` : "disk:   unknown",
		]),
	].join("\n"));
}

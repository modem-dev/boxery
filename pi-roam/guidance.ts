// What an agent is told about the host for heavy work. Only facts that seldom change: a load or a count of free VMs here
// would be old when read, and would change the prompt with every check.
import type { ThingId } from "@earendil-works/pi-roam/v1";
import { type Machine, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { Holding, InterfaceHeld } from "@earendil-works/pi-roam/v1/worker/harness";
import { NEW_VMS, type NewVms, type Seen } from "./vm-host.ts";

/** The machine a conversation works on: the one Pi runs on, or another by its name in Pi. */
export type At = { readonly kind: "device" } | { readonly kind: "other"; readonly name: string };

/** Where `machine` is, by the `things` the agents hold: they hold the machines they work on. None: no machine. */
export function atOf(things: Holding["things"] | undefined, machine: ThingId | undefined): At | undefined {
	const found = [...(things?.values() ?? [])].flat().find(({ thing }) => thing === machine);
	if (found === undefined) return undefined;
	if (found.kind === ThisDevice.name) return { kind: "device" };
	// (a conversation works only on a machine)
	return { kind: "other", name: (found as unknown as InterfaceHeld<typeof Machine>).ref.name.value };
}

/** The section for the chosen `host`; none where its VMs can't be reached from. */
export function guidance(host: string, seen: Seen, at: At, newVms: NewVms = NEW_VMS): string | undefined {
	if (seen.kind === "gone") {
		if (at.kind === "other") return undefined;
		const why = seen.why === "boxery" ? "Boxery isn't installed on this device" : "Boxery no longer lists it";
		return `The default host for heavy work (installs, builds, test suites, browsers) is \`${host}\`, but ${why}. When you have heavy work, tell the person once that this setting needs a look. Don't choose another host in its place yourself.`;
	}
	// Names on another machine are its own: a host that is only this device's, or may be, can't be named there.
	if (at.kind === "other" && (seen.kind !== "listed" || !seen.remote)) return undefined;
	const there = at.kind === "other" && seen.kind === "listed" && isOne(at.name, seen.names);
	// What Boxery there calls its own machine is not known here, and without a name its default may be another host.
	const boxery = `boxery --host ${there ? "HOST" : host}`;
	const pool = seen.kind === "listed" ? seen.pool : "unknown";
	return [
		`Run heavy work (installs, builds, test suites, browsers) in a VM on the Boxery host \`${host}\`, never directly on this machine. That is the person's default: a machine or host they name wins. Light work (reading, editing, git) stays here, and so does work that needs macOS, this machine's kind of CPU, or files that may not leave it.`,
		there
			? "- This machine is that host, so its VMs are here. Find its own name once with `boxery host ls`: the host whose destination is `local`. Write that name for HOST below, in every command (the `vm_*` tools: `host`); without it another host may be used. If none is listed, say so and ask the person to run `boxery setup local` on this machine; if several are, ask which to use. If `boxery` isn't on the PATH, try `bash -lc`."
			: `- Give every command \`--host ${host}\` as below (the \`vm_*\` tools: \`host: "${host}"\`); without it another host may be used.${seen.kind === "listed" && at.kind === "device" ? ` If \`boxery\` isn't on the PATH, it is \`${seen.boxery}\`.` : ""}${at.kind === "other" ? ` If \`boxery host ls\` doesn't list \`${host}\` on this machine, treat it as out of reach.` : ""}`,
		...vms(boxery, pool, newVms),
		`- \`${boxery} sync NAME\` puts your checkout in the VM's \`~/project\`, and \`${boxery} run NAME COMMAND ARG...\` runs one command there; for \`cd\`, pipes or \`&&\`, use \`bash -c '...'\`.`,
		"- Keep the same VM for follow-up work, and give it back when the work is done. Never use, change or remove a VM that isn't yours.",
		there
			? "- If Boxery fails, say so and ask. Don't run the work on the machine itself instead."
			: `- If \`${host}\` can't be reached, say so. Then run at most one heavy job at a time here, and don't choose another host yourself.`,
	].join("\n");
}

/** How to get a VM, by whether the host has a pool and what the person chose for new ones. */
function vms(boxery: string, pool: "yes" | "no" | "unknown", { when, wait, deleteDays }: NewVms): string[] {
	const make = `\`${boxery} new NAME --headless\`, with a name that says what it is for; \`${boxery} rm NAME\` when done`;
	const evidence = `the host's free CPU, memory and disk from \`${boxery} host stats\` ("unknown" if this Boxery has no such command; don't guess)`;
	const expire =
		deleteDays === 0 || when === "never"
			? []
			: [
					`- Right after you make a VM, run \`${boxery} auto-delete NAME ${deleteDays}\`: Boxery then deletes it, disk and all, once it has been stopped for ${days(deleteDays)}. Only stopped time counts, so \`${boxery} stop NAME\` when you pause. If the command fails, tell the person.`,
				];
	const room = `- If the host has no room for it, tell the person, with ${evidence}, and say which old stopped VMs (\`${boxery} ls\`) could go. Remove others' VMs only once they agree.`;
	if (when === "always")
		return [`- Make a VM of your own when you need one, without trying the pool: ${make}.`, room, ...expire];
	if (pool === "no")
		return {
			busy: [`- It has no pool, so make a VM: ${make}.`, room, ...expire],
			ask: [
				`- It has no pool, so ask the person each time before you make a VM, with ${evidence}. Once they agree: ${make}. ${NOT_HERE}`,
				...expire,
			],
			never: [
				`- It has no pool, and you may not make or fork VMs: tell the person what you need one for. ${NOT_HERE}`,
			],
		}[when];
	const borrow = `\`${boxery} lease acquire ${wait === 0 ? "" : `--wait ${wait} `}--ttl 3600 --holder WORK\` prints its name (WORK: a short name for the work, only letters, digits and \`._@-\`). Renew it as you work (\`${boxery} lease renew NAME --ttl 3600\`), then \`${boxery} lease release NAME\`. Released or expired, it is wiped: copy out what you need first.`;
	const shown = `how many of its VMs are leased (\`${boxery} pool ls\`), how long you waited, and ${evidence}`;
	const recommend = `Recommend a number of VMs that fits the host, or which old stopped VMs (\`${boxery} ls\`) could go. Change the pool or remove others' VMs only once they agree.`;
	const none = pool === "yes" ? "none comes free" : "it has no pool, or none comes free";
	return [
		pool === "yes"
			? `- Borrow a VM from its pool first: ${borrow}`
			: `- If it has a pool (\`${boxery} pool ls\` lists VMs), borrow one first: ${borrow}`,
		...{
			busy: [
				`- ${pool === "yes" ? "Only if none comes free" : "With no pool, or none free"}, make one: ${make}.`,
				`- If no VM came free and you needed one, the pool may be too small. Tell the person, with evidence: ${shown}. ${recommend}`,
				...expire,
			],
			ask: [
				`- If ${none}, ask the person each time before you make one, with evidence: ${shown}. ${recommend} Once they agree to a new VM: ${make}. ${NOT_HERE}`,
				...expire,
			],
			never: [
				`- If ${none}, don't make or fork one: tell the person, with evidence: ${shown}. ${recommend} ${NOT_HERE}`,
			],
		}[when],
	];
}

/** Where agents may be left without a VM. */
const NOT_HERE = "Until they answer, leave the heavy work: don't run it on this machine instead.";

const days = (count: number) => (count === 1 ? "a day" : `${count} days`);

/** Whether Pi's name for a machine is one of the host's: "Tower" and "tower.local" are "tower". */
function isOne(machine: string, names: readonly string[]): boolean {
	const plain = machine.trim().toLowerCase();
	return names.some((name) => [plain, plain.split(".")[0]].includes(name.toLowerCase()));
}

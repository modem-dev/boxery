// Boxery's hosts and VMs as the page follows them, for this Pi's owner.
import {
	arr,
	bool,
	EpochMs,
	listOf,
	lit,
	method,
	nul,
	num,
	obj,
	oneOf,
	Server,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { boxeryPlugin } from "./plugin.ts";

/**
 * A pool VM's lease, as Boxery's pool says it: "free" may be leased now. `until` is in epoch milliseconds. Another
 * state (being reset, broken) is kept in Boxery's word.
 */
export const Lease = obj({ state: str(), holder: union([str(), nul()]), until: union([num(), nul()]) });

/**
 * The agent that made a VM, as Boxery's host recorded it: text anyone with the host can write. `session` is a session
 * here only for the agent `PI_ROAM`; `later`: it was said after the VM was made.
 */
export const Agent = obj({
	name: union([str(), nul()]),
	session: union([str(), nul()]),
	label: union([str(), nul()]),
	later: bool(),
});

/** What this plugin has Boxery call an agent of Pi Roam, whose sessions have names and links here. */
export const PI_ROAM = "pi-roam";

/**
 * A VM: `lease` is null outside the pool, the rest null where the host doesn't say. `madeBy` is a label, as
 * "ann@mac via pi"; `connectedAt` is the last new ssh connection, anyone's. Times are epoch milliseconds.
 */
export const Vm = obj({
	name: str(),
	running: bool(),
	lease: union([Lease, nul()]),
	desktop: bool(),
	cpus: union([num(), nul()]),
	memMiB: union([num(), nul()]),
	madeBy: union([str(), nul()]),
	agent: union([Agent, nul()]),
	madeAt: union([num(), nul()]),
	connectedAt: union([num(), nul()]),
});
export type Vm = Static<typeof Vm>;

/**
 * A host that couldn't be checked, never shown as "off", and why. `link` is the page of login.tailscale.com that may
 * help, as long as it works; `since`, when Tailscale last saw it, in epoch milliseconds; `detail`, what ssh or Boxery
 * said; `checking`: a person asked to try again.
 */
export const Unknown = obj({
	kind: lit("unknown"),
	why: oneOf(
		"sign-in",
		"tailscale-off",
		"tailscale-signed-out",
		"key-expired",
		"offline",
		"no-answer",
		"no-route",
		"no-name",
		"refused",
		"denied",
		"host-key",
		"no-boxery",
		"boxery-slow",
		"boxery-failed",
		"unknown",
	),
	link: union([str(), nul()]),
	since: union([num(), nul()]),
	detail: union([str(), nul()]),
	checking: bool(),
});
export type Unknown = Static<typeof Unknown>;

/** A host and what its last check found. */
export const Host = obj({
	name: str(),
	/** Other names registered for the same host. */
	aliases: arr(str()),
	/** Where a command without `--host` goes. */
	default: bool(),
	remote: bool(),
	found: union([obj({ kind: lit("checking") }), obj({ kind: lit("vms"), vms: arr(Vm) }), Unknown]),
});
export type Host = Static<typeof Host>;

export const Status = union([
	obj({ kind: lit("checking") }),
	obj({ kind: lit("missing") }),
	obj({ kind: lit("failed") }),
	obj({ kind: lit("hosts"), hosts: arr(Host) }),
]);
export type Status = Static<typeof Status>;

/**
 * A VM as a call names it, whether or not there is one. `host` is "" where the call named none: the CLI then means its
 * default host (`cli`), while ssh and the `vm_*` tools don't say.
 */
export const NamedVm = obj({ vm: str(), host: str(), cli: bool() });

/**
 * The session whose agents last worked in a VM, and when. `host` is "" where the call didn't say. The page names the
 * session, only to who may open it.
 */
export const SessionUse = obj({ vm: str(), host: str(), session: SessionId, at: EpochMs });
export type SessionUse = Static<typeof SessionUse>;

/** Live while a page shows it; `refresh` checks every host now, `checkHost` one. */
export const BoxeryStatus = boxeryPlugin.remote("status", {
	version: 3,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { status: Status, uses: listOf(SessionUse) },
	methods: { refresh: method(), checkHost: method(obj({ host: str() })) },
});

/** A session's worker tells which VMs its agents just worked in, from which machine. */
export const UseReports = boxeryPlugin.remote("use-reports", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	state: {},
	methods: { used: method(obj({ machine: MachineId, vms: arr(NamedVm) })) },
});

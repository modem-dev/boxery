// Boxery's hosts and VMs as the page follows them, for this Pi's owner.
import { arr, bool, lit, method, nul, num, obj, Server, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { boxeryPlugin } from "./plugin.ts";

/**
 * A pool VM's lease, as Boxery's pool says it: "free" may be leased now. `until` is in epoch milliseconds. Another
 * state (being reset, broken) is kept in Boxery's word.
 */
export const Lease = obj({ state: str(), holder: union([str(), nul()]), until: union([num(), nul()]) });

/** A VM: `lease` is null outside the pool, its size null where the backend doesn't say. */
export const Vm = obj({
	name: str(),
	running: bool(),
	lease: union([Lease, nul()]),
	desktop: bool(),
	cpus: union([num(), nul()]),
	memMiB: union([num(), nul()]),
});
export type Vm = Static<typeof Vm>;

/**
 * A host and what its last check found. `unknown` is never shown as "off": `signIn` is the page that lets this Mac in
 * again, where Tailscale asked for one.
 */
export const Host = obj({
	name: str(),
	/** Other names registered for the same host. */
	aliases: arr(str()),
	/** Where a command without `--host` goes. */
	default: bool(),
	remote: bool(),
	found: union([
		obj({ kind: lit("checking") }),
		obj({ kind: lit("vms"), vms: arr(Vm) }),
		obj({ kind: lit("unknown"), signIn: union([str(), nul()]) }),
	]),
});
export type Host = Static<typeof Host>;

export const Status = union([
	obj({ kind: lit("checking") }),
	obj({ kind: lit("missing") }),
	obj({ kind: lit("failed") }),
	obj({ kind: lit("hosts"), hosts: arr(Host) }),
]);
export type Status = Static<typeof Status>;

/** Live while a page shows it; `refresh` checks every host now. */
export const BoxeryStatus = boxeryPlugin.remote("status", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { status: Status },
	methods: { refresh: method() },
});

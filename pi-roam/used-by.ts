// Who a VM is with, as far as is known: never a guess, so what can't be told stays unknown.
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { type Host, PI_ROAM, type SessionUse, type Vm } from "./contract.ts";
import { hostOf } from "./last-use.ts";

/** A session that worked in a VM, and when it last did. */
export type By = { readonly session: SessionId; readonly at: number };

/**
 * What the list says of a VM: the session that used it last, else who leases it, else who made it. `free`: nobody has
 * it, so there is no one to name.
 */
export type UsedBy =
	| { readonly kind: "free" }
	| ({ readonly kind: "session" } & By)
	| { readonly kind: "leased"; readonly holder: string }
	| { readonly kind: "made" }
	| { readonly kind: "unknown" };

/** How much later than a session's use a connection may be and still be that session's: two clocks, and a call's start. */
const SLACK = 2 * 60_000;

/** The newest use of `vm` on `host` among `uses`; one from before the VM was made was of another by that name. */
export function lastBy(vm: Vm, host: string, hosts: readonly Host[], uses: readonly SessionUse[]): By | undefined {
	let last: By | undefined;
	for (const use of uses) {
		if (use.vm !== vm.name || use.at <= (last?.at ?? vm.madeAt ?? 0)) continue;
		const named = { vm: use.vm, host: use.host === "" ? undefined : use.host };
		if (hostOf(use.cli ? { ...named, cli: true } : named, hosts) === host)
			last = { session: use.session, at: use.at };
	}
	return last;
}

/**
 * Who `vm` is with. A session doesn't count once someone connected after it; for a leased VM it counts only where the
 * host tells of connections, as the lease may be another's since.
 */
export function usedBy(vm: Vm, by: By | undefined): UsedBy {
	if (vm.lease?.state === "free") return { kind: "free" };
	const current = vm.connectedAt === null ? vm.lease === null : by !== undefined && vm.connectedAt <= by.at + SLACK;
	if (by !== undefined && current) return { kind: "session", ...by };
	if (vm.lease?.holder) return { kind: "leased", holder: vm.lease.holder };
	return vm.madeBy === null && vm.agent === null ? { kind: "unknown" } : { kind: "made" };
}

/**
 * The Pi Roam session that made `vm`, if one did. Its id names one session anywhere, so another Pi's is found here as
 * little as one that is gone. Only a well-formed id is asked about: anyone with the host could have written it.
 */
export function makerOf({ agent }: Vm): SessionId | undefined {
	if (agent?.name !== PI_ROAM || agent.session === null) return undefined;
	// A session's id is a UUID, checked here where the text comes in.
	return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(agent.session)
		? (agent.session as SessionId)
		: undefined;
}

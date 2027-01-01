// Who has a VM: a session's name where the reader may open it, and in words all that is known.
import { epochOf, type SessionId } from "@earendil-works/pi-roam/v1";
import { useLinks, useTargetNames } from "@earendil-works/pi-roam/v1/web";
import { useMemo } from "react";
import styles from "./boxery.module.css";
import type { Host, SessionUse, Vm } from "./contract.ts";
import type { Use } from "./last-use.ts";
import { ago, type Say, useSay } from "./say.ts";
import { type By, lastBy, makerOf, usedBy } from "./used-by.ts";
import type { Tone } from "./vm-row.tsx";

/** A session as this reader may know it: `opens` where they may open it, not only pass through to one below; `hidden` where it is gone or not shared with them. */
type Named =
	| { readonly kind: "here" | "loading" | "hidden" }
	| { readonly kind: "named"; readonly name: string; readonly opens: boolean };

/** What the rows share: which session worked in a VM last, and what to call it. */
export type Used = {
	readonly by: (vm: Vm, host: string) => By | undefined;
	readonly named: (session: SessionId) => Named;
};

/** `here` is the session the list is shown in, `own` what its transcript says it used last. */
export function useUsed(
	hosts: readonly Host[],
	uses: readonly SessionUse[],
	here: SessionId | undefined,
	own: Use | undefined,
): Used {
	const all = useMemo(
		() =>
			here === undefined || own?.at === undefined
				? uses
				: [...uses, { vm: own.vm, host: own.host, cli: false, session: here, at: epochOf(own.at) }],
		[uses, here, own],
	);
	const sessions = useMemo(() => {
		const makers = hosts.flatMap(({ found }) => (found.kind === "vms" ? found.vms.map(makerOf) : []));
		return [...new Set([...all.map(({ session }) => session), ...makers])].filter((each) => each !== undefined);
	}, [all, hosts]);
	const names = useTargetNames({ workspaces: sessions });
	return {
		by: (vm, host) => lastBy(vm, host, hosts, all),
		named: (session) => {
			if (session === here) return { kind: "here" };
			const row = names.workspaces.get(session);
			if (row === undefined) return { kind: names.loading ? "loading" : "hidden" };
			return { kind: "named", name: row.name, opens: row.present };
		},
	};
}

type CellProps = {
	readonly vm: Vm;
	readonly host: string;
	readonly used: Used;
	readonly state: { readonly tone: Tone; readonly word: string };
};

/** Who has a VM, or that it is free. A session the reader may open is a link to it. */
export function UsedByCell({ vm, host, used, state: { tone, word: state } }: CellProps) {
	const t = useSay();
	const links = useLinks();
	const who = usedBy(vm, used.by(vm, host));
	if (who.kind === "free")
		return (
			<span className={styles.usedBy} data-tone={tone}>
				{state}
			</span>
		);
	const session = who.kind === "session" ? who.session : who.kind === "made" ? makerOf(vm) : undefined;
	const named = session && used.named(session);
	const busy = tone === "busy" ? <span data-tone={tone}>{state}</span> : null;
	// The pool's word says more than that nobody is known.
	if (who.kind === "unknown") return <span className={styles.usedBy}>{busy ?? t("unknownUse")}</span>;
	const word =
		who.kind === "session"
			? sessionWord(used.named(who.session), t)
			: who.kind === "leased"
				? who.holder
				: makerWord(vm, named, t);
	return (
		<span className={styles.usedBy}>
			{who.kind === "made" ? <span>{t("madeByWord")}</span> : null}
			{session !== undefined && named?.kind === "named" && named.opens ? (
				<a className={styles.who} href={links.href({ kind: "workspace", workspace: session })}>
					{word}
				</a>
			) : (
				<span className={styles.who} data-kind={who.kind}>
					{word}
				</span>
			)}
			{busy}
		</span>
	);
}

function sessionWord(named: Named, t: Say): string {
	if (named.kind === "named") return named.name;
	if (named.kind === "loading") return "…";
	return t(named.kind === "here" ? "thisSession" : "hiddenSession");
}

/** Who made `vm`: its session here, else its agent with a label or the start of its session's id, else user@machine. */
function makerWord({ agent, madeBy }: Vm, named: Named | undefined, t: Say): string {
	if (named?.kind === "named" || named?.kind === "loading") return sessionWord(named, t);
	if (named?.kind === "here") return t("madeHere");
	// The id of a session that is hidden here is no use to its reader.
	const which = agent?.label ?? (named === undefined ? agent?.session?.slice(0, 8) : undefined);
	const name = named === undefined ? (agent?.name ?? t("anAgent")) : t("madeHidden");
	if (agent === null || (named === undefined && which === undefined)) return madeBy ?? name;
	return t("agentNamed", name, which);
}

/** All that is known of who had `vm`: also a session that someone connected after, which the cell doesn't name. */
export function whoRows(vm: Vm, host: string, used: Used, t: Say): readonly (readonly [string, string])[] {
	const last = used.by(vm, host);
	const maker = makerOf(vm);
	const rows: (readonly [string, string])[] = [];
	const full = (session: SessionId) => {
		const named = used.named(session);
		const word = sessionWord(named, t);
		return named.kind === "hidden" ? `${word}. ${t("hiddenSessionHint")}` : word;
	};
	if (last !== undefined) rows.push([t("session"), full(last.session)], [t("lastUsed"), ago(last.at)]);
	if (vm.connectedAt !== null) rows.push([t("connected"), ago(vm.connectedAt)]);
	if (vm.lease?.holder) rows.push([t("leasedByWord"), vm.lease.holder]);
	if (maker !== undefined) rows.push([t("makerSession"), full(maker)]);
	else if (vm.agent?.session)
		rows.push([t("makerSession"), t("agentNamed", vm.agent.name ?? t("anAgent"), vm.agent.session)]);
	if (vm.agent?.label) rows.push([t("label"), vm.agent.label]);
	const made = vm.madeBy ?? vm.agent?.name;
	if (made) rows.push([t("made"), t("whoWhen", made, vm.madeAt === null ? undefined : ago(vm.madeAt))]);
	if (vm.agent?.later) rows.push([t("note"), t("saidLater")]);
	return rows.length === 0 && vm.lease?.state !== "free" ? [[t("usedBy"), t("unknownUseHint")]] : rows;
}

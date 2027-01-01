// Boxery's page on a place's Settings, and the form that makes a nearer one.
import type { ThingId } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	type MakeProps,
	PickRow,
	RowList,
	RowNote,
	type ThingSettingsProps,
	useAction,
	useMakeState,
	useOverriddenStart,
	useWatch,
} from "@earendil-works/pi-roam/v1/web";
import { LimitRow } from "@earendil-works/pi-roam/v1/web/harness";
import { useState } from "react";
import { type Say, useSay } from "./say.ts";
import { NEW_VMS, type NewVms, type Seen, VmHostKind, type When } from "./vm-host.ts";

/** The row's value for no host: never a host's name. */
const NONE = "";

type RowProps = {
	readonly host: string | null;
	/** None: not known, or not this person's to choose from. */
	readonly choices: readonly string[] | null | undefined;
	readonly onPick: ((host: string | null) => void) | undefined;
	readonly pending?: boolean;
};

function HostRow({ host, choices, onPick, pending = false }: RowProps) {
	const t = useSay();
	// A chosen host Boxery no longer lists stays in the list, or the row would show another as chosen.
	const names = [...new Set([...(choices ?? []), ...(host === null ? [] : [host])])];
	return (
		<PickRow
			data={{ "data-boxery-vm-host": "" }}
			description={t("vmHostHint")}
			label={t("vmHost")}
			onPick={onPick === undefined ? undefined : (name) => onPick(name === NONE ? null : name)}
			options={[{ value: NONE, label: t("vmHostNone") }, ...names.map((name) => ({ value: name, label: name }))]}
			pending={pending}
			presentation="dropdown"
			value={host ?? NONE}
		/>
	);
}

const WAITS = [0, 60, 300, 900] as const;
const DELETE_DAYS = [0, 1, 7, 30] as const;

type NewVmsProps = {
	readonly newVms: NewVms;
	readonly pool: "yes" | "no" | "unknown";
	readonly onChange: ((change: Partial<NewVms>) => void) | undefined;
	readonly pending?: boolean;
};

/** Only the rows that change what agents are told: no wait without a pool to wait for, no end for VMs never made. */
function NewVmsRows({ newVms: { when, wait, deleteDays }, pool, onChange, pending = false }: NewVmsProps) {
	const t = useSay();
	// Without a pool, "busy" and "always" are one choice.
	const need: { value: When; label: string }[] =
		pool === "no"
			? [{ value: when === "always" ? "always" : "busy", label: t("whenNoPool") }]
			: [
					{ value: "busy", label: t("whenBusy") },
					{ value: "always", label: t("whenAlways") },
				];
	const whens = [
		...need,
		{ value: "ask" as const, label: t("whenAsk") },
		{ value: "never" as const, label: t("whenNever") },
	];
	return (
		<>
			<PickRow
				data={{ "data-boxery-new-vms": "" }}
				label={t("newVms")}
				onPick={onChange === undefined ? undefined : (picked) => onChange({ when: picked })}
				options={whens}
				pending={pending}
				presentation="dropdown"
				value={when}
			/>
			{pool === "no" || when === "always" ? null : (
				<LimitRow
					format={(seconds) => t("waitFor", seconds)}
					label={t("wait")}
					onPick={onChange === undefined ? undefined : (picked) => onChange({ wait: picked })}
					pending={pending}
					presets={WAITS}
					value={wait}
				/>
			)}
			{when === "never" ? null : (
				<LimitRow
					format={(count) => t("deleteDays", count)}
					label={t("deleteAfter")}
					onPick={onChange === undefined ? undefined : (picked) => onChange({ deleteDays: picked })}
					pending={pending}
					presets={DELETE_DAYS}
					value={deleteDays}
				/>
			)}
		</>
	);
}

/** What the rows above can't say in their names. */
function NewVmsNotes({ when }: { readonly when: When }) {
	const t = useSay();
	return (
		<>
			<RowNote>{t("newVmsNote")}</RowNote>
			{when === "never" ? null : <RowNote>{t("deleteNote")}</RowNote>}
		</>
	);
}

const poolOf = (seen: Seen | null) => (seen?.kind === "listed" ? seen.pool : "unknown");

/** What is known of the chosen host, and what that means with `when`, in a line. */
function seenLine(host: string, seen: Seen, when: When, t: Say): string {
	if (seen.kind === "checking") return t("vmHostChecking", host);
	if (seen.kind === "failed") return t("failed");
	if (seen.kind === "gone") return seen.why === "boxery" ? t("missing") : t("vmHostGone", host);
	if (when === "always" && seen.pool !== "no") return t("vmHostSkips", host);
	if (when === "never" && seen.pool === "no") return t("vmHostNoVm", host);
	return t(({ yes: "vmHostPool", no: "vmHostNoPool", unknown: "vmHostUnknown" } as const)[seen.pool], host);
}

type SettingsProps = Pick<ThingSettingsProps<typeof VmHostKind>, "held" | "readOnly">;

export function VmHostSettings({ held, readOnly }: SettingsProps) {
	const t = useSay();
	const host = useWatch(held.can.read?.host);
	const seen = useWatch(held.can.read?.seen);
	const choices = useWatch(held.can.edit?.choices);
	const newVms = useWatch(held.can.read?.newVms);
	const edit = readOnly ? undefined : held.can.edit;
	const action = useAction(held);
	const others = useAction(held);
	if (host === undefined || seen === undefined || newVms === undefined) return null;
	return (
		<div aria-busy={action.pending || others.pending}>
			<RowList>
				<HostRow
					choices={choices}
					host={host}
					onPick={
						edit === undefined ? undefined : (next) => void action.run((ctx) => edit.choose({ host: next }, ctx))
					}
					pending={action.pending}
				/>
				{host === null ? null : (
					<NewVmsRows
						newVms={newVms}
						onChange={
							edit === undefined ? undefined : (change) => void others.run((ctx) => edit.setNewVms(change, ctx))
						}
						pending={others.pending}
						pool={poolOf(seen)}
					/>
				)}
			</RowList>
			<ErrorLine text={action.error ?? others.error} />
			{host === null && seen.kind === "failed" ? <RowNote>{t("failed")}</RowNote> : null}
			<RowNote>{host === null ? t("vmHostUnset") : seenLine(host, seen, newVms.when, t)}</RowNote>
			{host === null ? null : <NewVmsNotes when={newVms.when} />}
			<RowNote>{t("overrideNote")}</RowNote>
		</div>
	);
}

type FormProps = MakeProps<{ readonly host?: string | null; readonly newVms?: Partial<NewVms> }>;

/** Override here: starts from the one in effect, whose hosts it offers. */
export function VmHostMake({ overrides, ...props }: FormProps) {
	return overrides === undefined ? <Form {...props} start={EMPTY} /> : <FromThing {...props} thing={overrides} />;
}

type Start = {
	readonly host: string | null;
	readonly choices: readonly string[] | null;
	readonly newVms: NewVms;
	/** What is known of `host`: nothing yet of another one picked here. */
	readonly seen: Seen | null;
};
const EMPTY: Start = { host: null, choices: null, newVms: NEW_VMS, seen: null };
const READ = ["host", "choices", "newVms", "seen"] as const;

function FromThing({ thing, ...props }: FormProps & { readonly thing: ThingId }) {
	const { start } = useOverriddenStart(
		VmHostKind,
		props.workspace,
		thing,
		READ,
		({ host, choices, newVms, seen }): Start => ({ host, choices, newVms, seen }),
		EMPTY,
	);
	return start === undefined ? null : <Form {...props} start={start} />;
}

function Form({ onState, start, blocked }: FormProps & { readonly start: Start }) {
	const t = useSay();
	const [host, setHost] = useState(start.host);
	const [newVms, setNewVms] = useState(start.newVms);
	useMakeState(onState, () => ({ kind: "ready", input: { host, newVms } }), [host, newVms]);
	return (
		<>
			<RowList>
				<HostRow choices={start.choices} host={host} onPick={blocked ? undefined : setHost} />
				{host === null ? null : (
					<NewVmsRows
						newVms={newVms}
						onChange={blocked ? undefined : (change) => setNewVms({ ...newVms, ...change })}
						pool={poolOf(host === start.host ? start.seen : null)}
					/>
				)}
			</RowList>
			{host === null ? null : <NewVmsNotes when={newVms.when} />}
			<RowNote>{t("overrideNote")}</RowNote>
		</>
	);
}

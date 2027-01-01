// A VM's line in the list: its state as a shape, its name, who has it and its size. Pointing at the line, or focusing
// its name, shows the rest in words; pressing the name opens the same below it, for touch.
import { Tooltip } from "@earendil-works/elanor-react";
import { ComputerIcon, LockIcon, TaskAltIcon } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import styles from "./boxery.module.css";
import type { Vm } from "./contract.ts";
import type { Use } from "./last-use.ts";
import { type Say, untilOf, useSay } from "./say.ts";
import { type Used, UsedByCell, whoRows } from "./used-by-cell.tsx";

/** What a VM is up to, as far as Boxery knows: only a pool VM can be said to be free. */
export type Tone = "here" | "free" | "busy" | "on" | "off";

/** A tone's sign: another shape for each, so that colour is never the only one. */
export function StateSign({ tone }: { readonly tone: Tone }) {
	return (
		<span aria-hidden="true" className={styles.sign} data-tone={tone}>
			{tone === "free" ? <TaskAltIcon /> : tone === "busy" ? <LockIcon /> : <span className={styles.dot} />}
		</span>
	);
}

type VmProps = { readonly vm: Vm; readonly host: string; readonly use: Use | undefined; readonly used: Used };

export function VmRow({ vm, host, use, used }: VmProps) {
	const t = useSay();
	const [open, setOpen] = useState(false);
	const { tone, word } = stateOf(vm, isHere(vm, host, use), t);
	const size = sizeOf(vm, t);
	const rows = [
		[t("state"), stateLine(vm, word, t)],
		...whoRows(vm, host, used, t),
		...(size === undefined ? [] : [[t("sizeWord"), size.full] as const]),
		...(vm.desktop ? [[t("desktopWord"), t("desktopHas")] as const] : []),
	] as const;
	return (
		<>
			<Tooltip.Root disabled={open}>
				<Tooltip.Trigger
					render={
						<div className={styles.vm} data-running={vm.running ? "" : undefined}>
							<StateSign tone={tone} />
							<button aria-expanded={open} className={styles.name} onClick={() => setOpen(!open)} type="button">
								<span className={styles.nameText}>{vm.name}</span>
								<span className={styles.unseen}>, {word}</span>
								{vm.desktop ? (
									<>
										<ComputerIcon aria-hidden="true" className={styles.kind} />
										<span className={styles.unseen}>, {t("desktop")}</span>
									</>
								) : null}
							</button>
							<UsedByCell host={host} state={{ tone, word }} used={used} vm={vm} />
							<span className={styles.size}>
								<span aria-hidden="true">{size?.short}</span>
								<span className={styles.unseen}>{size?.full}</span>
							</span>
						</div>
					}
				/>
				<Tooltip.Portal>
					<Tooltip.Positioner side="right" sideOffset={12}>
						<Tooltip.Popup>
							<Details rows={rows} />
						</Tooltip.Popup>
					</Tooltip.Positioner>
				</Tooltip.Portal>
			</Tooltip.Root>
			{open ? (
				<div className={styles.opened}>
					<Details rows={rows} />
				</div>
			) : null}
		</>
	);
}

function Details({ rows }: { readonly rows: readonly (readonly [string, string])[] }) {
	return (
		<dl className={styles.details}>
			{rows.map(([name, value]) => (
				<div key={name}>
					<dt>{name}</dt>
					<dd>{value}</dd>
				</div>
			))}
		</dl>
	);
}

/** Whether this session's agent last worked in `vm`, still running. */
export function isHere(vm: Vm, host: string, use: Use | undefined): boolean {
	return vm.running && use?.vm === vm.name && use.host === host;
}

function stateOf(vm: Vm, here: boolean, t: Say): { tone: Tone; word: string } {
	if (!vm.running) return { tone: "off", word: t("stopped") };
	if (here) return { tone: "here", word: t("here") };
	if (vm.lease === null) return { tone: "on", word: t("on") };
	if (vm.lease.state === "free") return { tone: "free", word: t("free") };
	// The pool's own word for a VM it is handing over, cleaning or has given up on.
	return { tone: "busy", word: vm.lease.state === "leased" ? t("leased") : vm.lease.state };
}

/** The state with what the line leaves out: that it is of the pool, and how long it is leased. */
function stateLine({ lease }: Vm, word: string, t: Say): string {
	const until = lease?.state === "leased" ? untilOf(lease, t) : undefined;
	return [word, lease === null ? undefined : t("inPool"), until].filter(Boolean).join(", ");
}

function sizeOf({ cpus, memMiB }: Vm, t: Say): { short: string; full: string } | undefined {
	if (cpus === null || memMiB === null) return undefined;
	const gib = Math.round(memMiB / 1024);
	return { short: t("sizeShort", cpus, gib), full: t("size", cpus, gib) };
}

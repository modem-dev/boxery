// The button below the message box of a session (or a new one's screen): a dot and a short status, opening the hosts
// and their VMs above it.
import { IconButton, Tooltip } from "@earendil-works/elanor-react";
import type { SessionId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import {
	ComputerIcon,
	ErrorLine,
	ExpandLessIcon,
	ExpandMoreIcon,
	InfoIcon,
	Popover,
	RefreshIcon,
	SettingsIcon,
	useAction,
	useHeld,
	useLinks,
	useManagedThings,
	useMe,
	usePopup,
} from "@earendil-works/pi-roam/v1/web";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useMemo, useState } from "react";
import styles from "./boxery.module.css";
import { BoxeryStatus, type Host, type SessionUse, type Status } from "./contract.ts";
import { lastUse, type Use } from "./last-use.ts";
import { type Say, useSay } from "./say.ts";
import { type Used, useUsed } from "./used-by-cell.tsx";
import { VmHostKind } from "./vm-host.ts";
import { isHere, StateSign, type Tone, VmRow } from "./vm-row.tsx";

type Conversation = NonNullable<ComposerButtonProps["where"]["conversation"]>;

const STATUS = ["status"] as const;
const USES = ["uses"] as const;
const NO_READ = [] as const;
const NO_HOSTS: readonly Host[] = [];
const NO_ENTRIES: readonly unknown[] = [];
const NO_USES: readonly SessionUse[] = [];

export function BoxeryPart({ where }: ComposerButtonProps) {
	const me = useMe();
	if (me?.kind !== "person" || !me.owner) return null;
	const { workspace, session, conversation } = where;
	if (session === undefined) return <Item use={undefined} workspace={workspace} />;
	return conversation === undefined ? null : (
		<InMain conversation={conversation} session={session} workspace={workspace} />
	);
}

type InSession = {
	readonly workspace: WorkspaceId;
	readonly session: SessionId;
	readonly conversation: Conversation;
};

/** Once per session: a subagent's composer draws none. */
function InMain({ workspace, session, conversation }: InSession) {
	const main = useMainConversation(session);
	return main.kind === "ready" && main.main === conversation ? (
		<SessionItem conversation={conversation} session={session} workspace={workspace} />
	) : null;
}

/** The item with what this session's agent last used, its transcript read twice a minute. */
function SessionItem({ workspace, session, conversation }: InSession) {
	const hosts = useHosts();
	const feed = useHeld(AgentConversation, { session, conversation }, NO_READ);
	const read = feed.kind === "ready" ? feed.held.can.read : undefined;
	const { run } = useAction(feed.kind === "ready" ? feed.held : undefined);
	const [entries, setEntries] = useState<readonly unknown[]>(NO_ENTRIES);
	useEffect(() => {
		if (read === undefined) return;
		const look = () =>
			run(async (ctx) => {
				setEntries((await read.entries({ limit: 100, order: "descending" }, ctx)).items);
			});
		look();
		const timer = setInterval(look, 30_000);
		return () => clearInterval(timer);
	}, [read, run]);
	const use = useMemo(() => lastUse(entries, hosts), [entries, hosts]);
	return <Item session={session} use={use} workspace={workspace} />;
}

/** The hosts as last checked. */
function useHosts(): readonly Host[] {
	const hold = useHeld(BoxeryStatus, {}, STATUS);
	const status = hold.kind === "ready" ? hold.held.data.status : undefined;
	return status?.kind === "hosts" ? status.hosts : NO_HOSTS;
}

type ItemProps = {
	/** Whose settings the gear opens. */
	readonly workspace: WorkspaceId;
	readonly use: Use | undefined;
	readonly session?: SessionId;
};

function Item({ workspace, use, session }: ItemProps) {
	const t = useSay();
	const popup = usePopup();
	const [explained, setExplained] = useState(false);
	const hold = useHeld(BoxeryStatus, {}, STATUS);
	const action = useAction(hold.kind === "ready" ? hold.held : undefined);
	const plain = hold.kind === "ready" ? hold.held.plain : undefined;
	const status: Status =
		hold.kind === "ready"
			? hold.held.data.status
			: hold.kind === "loading"
				? { kind: "checking" }
				: { kind: "failed" };
	const { tone, label, unknown } = summary(status, use, t);
	const problem = problemOf(status, t);
	const full = unknown === undefined ? label : t("offUnknown", unknown);
	return (
		<Popover.Root popup={popup}>
			<Popover.Trigger
				render={
					<button aria-label={full} className={styles.chip} type="button">
						<span className={styles.dot} data-tone={tone} />
						{label}
						{unknown === undefined ? null : <span className={styles.aside}>{t("hostAside", unknown)}</span>}
					</button>
				}
			/>
			<Popover.Portal>
				<Popover.Positioner align="center" collisionPadding={8} side="top" sideOffset={8}>
					<Popover.Popup aria-label={t("title")} className={styles.popup}>
						<header className={styles.head}>
							<h2 className={styles.title}>{t("title")}</h2>
							<span className={styles.column}>{hasVms(status) ? t("usedBy") : null}</span>
							<span className={styles.actions}>
								<IconButton
									aria-expanded={explained}
									aria-label={t("explain")}
									hierarchy="tertiary"
									onClick={() => setExplained(!explained)}
								>
									<InfoIcon />
								</IconButton>
								<SettingsButton onOpen={() => popup.onOpenChange(false)} workspace={workspace} />
								{status.kind === "missing" || plain === undefined ? null : (
									<IconButton
										aria-label={t("refresh")}
										hierarchy="tertiary"
										onClick={() => action.run((ctx) => plain.refresh(ctx))}
										disabled={action.pending}
									>
										<RefreshIcon />
									</IconButton>
								)}
							</span>
						</header>
						<div className={styles.list}>
							{explained ? <Meanings /> : null}
							{problem === undefined ? null : <p className={styles.note}>{problem}</p>}
							{status.kind === "hosts" ? <Hosts hosts={status.hosts} session={session} use={use} /> : null}
							<ErrorLine text={action.error} />
						</div>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

type SettingsButtonProps = { readonly workspace: WorkspaceId; readonly onOpen: () => void };

/** Opens Boxery's settings in effect here, read only where they come from above; those disabled here, where all are. */
function SettingsButton({ workspace, onOpen }: SettingsButtonProps) {
	const t = useSay();
	const links = useLinks();
	const listed = useManagedThings(workspace, { kind: VmHostKind });
	// Nearest last.
	const rows = listed.kind === "ready" ? listed.rows : [];
	const nearest = rows.findLast(({ hidden }) => !hidden) ?? rows.at(-1);
	if (nearest === undefined) return null;
	const open = () => {
		onOpen();
		links.open({ kind: "thing", workspace, thing: nearest.thing }, { kind: "settings" });
	};
	return (
		<Tooltip.Root>
			<Tooltip.Trigger
				render={
					<IconButton aria-label={t("settings")} hierarchy="tertiary" onClick={open}>
						<SettingsIcon />
					</IconButton>
				}
			/>
			<Tooltip.Portal>
				<Tooltip.Positioner>
					<Tooltip.Popup>{t("settings")}</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}

type HostsProps = { readonly hosts: readonly Host[]; readonly use: Use | undefined; readonly session?: SessionId };

/** Every host in Boxery's order, also one without a VM. */
function Hosts({ hosts, use, session }: HostsProps) {
	const hold = useHeld(BoxeryStatus, {}, USES);
	const uses = hold.kind === "ready" ? hold.held.data.uses.rows : NO_USES;
	const used = useUsed(hosts, uses, session);
	return hosts.map((host) => <HostPart host={host} key={host.name} use={use} used={used} />);
}

function hasVms(status: Status): boolean {
	return status.kind === "hosts" && status.hosts.some(({ found }) => found.kind === "vms" && found.vms.length > 0);
}

type HostProps = { readonly host: Host; readonly use: Use | undefined; readonly used: Used };

/** A host: what it runs and the memory given to that, its running VMs, and those off once asked for. */
function HostPart({ host: { name, found }, use, used }: HostProps) {
	const t = useSay();
	const [open, setOpen] = useState(false);
	const vms = found.kind === "vms" ? found.vms : [];
	const running = vms.filter((vm) => vm.running);
	const off = vms.filter((vm) => !vm.running);
	const gib = Math.round(running.reduce((sum, { memMiB }) => sum + (memMiB ?? 0), 0) / 1024);
	return (
		<section className={styles.host}>
			<div className={styles.hostHead}>
				<h3 className={styles.hostName}>{name}</h3>
				{found.kind === "checking" ? <span>{t("hostChecking")}</span> : null}
				{found.kind === "vms" && vms.length === 0 ? <span>{t("noVms")}</span> : null}
				{running.length > 0 ? <span>{t("hostOn", running.length, gib)}</span> : null}
				{found.kind === "unknown" ? (
					<span>
						{t(found.signIn === null ? "hostUnknown" : "hostSignIn")}
						{found.signIn === null ? null : (
							<a className={styles.link} href={found.signIn} rel="noreferrer" target="_blank">
								{t("signIn")}
							</a>
						)}
					</span>
				) : null}
				{off.length > 0 ? (
					<button
						aria-expanded={open}
						className={styles.more}
						data-boxery-off=""
						onClick={() => setOpen(!open)}
						type="button"
					>
						{t("offCount", off.length)}
						{open ? <ExpandLessIcon /> : <ExpandMoreIcon />}
					</button>
				) : null}
			</div>
			{(open ? [...running, ...off] : running).map((vm) => (
				<VmRow host={name} key={vm.name} use={use} used={used} vm={vm} />
			))}
		</section>
	);
}

/** What the list's signs and words mean, opened by the (i): a press, since a hover doesn't show everywhere. */
function Meanings() {
	const t = useSay();
	const rows = [
		["free", <StateSign key="" tone="free" />, t("free"), t("freeHint")],
		["busy", <StateSign key="" tone="busy" />, t("leased"), t("leasedHint")],
		["on", <StateSign key="" tone="on" />, t("on"), t("onHint")],
		["here", <StateSign key="" tone="here" />, t("here"), t("hereHint")],
		["off", <StateSign key="" tone="off" />, t("stopped"), t("offHint")],
		["desktop", <ComputerIcon aria-hidden="true" key="" />, t("desktopWord"), t("desktopHint")],
		["size", null, t("sizeShort", 4, 8), t("sizeHint")],
		["used", null, t("usedBy"), t("usedByHint")],
	] as const;
	return (
		<dl className={styles.meanings}>
			{rows.map(([key, sign, word, meaning]) => (
				<div key={key}>
					<dt>
						{sign}
						{word}
					</dt>
					<dd>{meaning}</dd>
				</div>
			))}
		</dl>
	);
}

/**
 * The button's words: the VM this session uses, else how many are free, else how many run. `unknown` is a host not
 * checked, named beside "off" so it never reads as off too.
 */
export function summary(
	status: Status,
	use: Use | undefined,
	t: Say,
): { tone: Tone; label: string; unknown?: string | undefined } {
	if (status.kind === "checking") return { tone: "off", label: t("checking") };
	if (status.kind !== "hosts") return { tone: "off", label: t("problem") };
	if (status.hosts.length === 0) return { tone: "off", label: t("noHosts") };
	const running = status.hosts.flatMap(({ name: host, found }) =>
		found.kind === "vms" ? found.vms.filter((vm) => vm.running).map((vm) => ({ host, vm })) : [],
	);
	if (use !== undefined && running.some(({ host, vm }) => isHere(vm, host, use)))
		return { tone: "here", label: t("using", use.vm) };
	const free = running.filter(({ vm }) => vm.lease?.state === "free").length;
	if (free > 0) return { tone: "free", label: t("freeCount", free) };
	if (running.length > 0)
		return {
			tone: running.every(({ vm }) => vm.lease !== null) ? "busy" : "on",
			label: t("running", running.length),
		};
	if (status.hosts.some(({ found }) => found.kind === "checking")) return { tone: "off", label: t("checking") };
	const unknown = status.hosts.find(({ found }) => found.kind === "unknown");
	return { tone: "off", label: t("off"), unknown: unknown?.name };
}

/** Why there is no list, where there is none. */
function problemOf(status: Status, t: Say): string | undefined {
	if (status.kind !== "hosts") return t(status.kind);
	return status.hosts.length === 0 ? t("noHostsHint") : undefined;
}

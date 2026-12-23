// The button below the message box of a session (or a new one's screen): a dot and a short status, opening the hosts
// and their VMs above it.
import { IconButton } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import {
	ErrorLine,
	ExpandLessIcon,
	ExpandMoreIcon,
	InfoIcon,
	Popover,
	RefreshIcon,
	useAction,
	useHeld,
	useMe,
	useMessages,
	usePopup,
} from "@earendil-works/pi-roam/v1/web";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useMemo, useState } from "react";
import styles from "./boxery.module.css";
import { BoxeryStatus, type Host, type Status, type Vm } from "./contract.ts";
import { lastUse, type Use } from "./last-use.ts";
import { messages } from "./messages.ts";

type Conversation = NonNullable<ComposerButtonProps["where"]["conversation"]>;

const STATUS = ["status"] as const;
const NO_READ = [] as const;
const NO_HOSTS: readonly Host[] = [];
const NO_ENTRIES: readonly unknown[] = [];

export function BoxeryPart({ where }: ComposerButtonProps) {
	const me = useMe();
	if (me?.kind !== "person" || !me.owner) return null;
	const { session, conversation } = where;
	if (session === undefined) return <Item use={undefined} />;
	return conversation === undefined ? null : <InMain conversation={conversation} session={session} />;
}

type InSession = { readonly session: SessionId; readonly conversation: Conversation };

/** Once per session: a subagent's composer draws none. */
function InMain({ session, conversation }: InSession) {
	const main = useMainConversation(session);
	return main.kind === "ready" && main.main === conversation ? (
		<SessionItem conversation={conversation} session={session} />
	) : null;
}

/** The item with what this session's agent last used, its transcript read twice a minute. */
function SessionItem({ session, conversation }: InSession) {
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
	return <Item inSession use={use} />;
}

/** The hosts as last checked. */
function useHosts(): readonly Host[] {
	const hold = useHeld(BoxeryStatus, {}, STATUS);
	const status = hold.kind === "ready" ? hold.held.data.status : undefined;
	return status?.kind === "hosts" ? status.hosts : NO_HOSTS;
}

type ItemProps = { readonly use: Use | undefined; readonly inSession?: boolean };

function Item({ use, inSession = false }: ItemProps) {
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
				<Popover.Positioner align="center" side="top" sideOffset={8}>
					<Popover.Popup aria-label={t("title")} className={styles.popup}>
						<header className={styles.head}>
							<div className={styles.words}>
								<h2 className={styles.title}>{t("title")}</h2>
								<p className={styles.quiet}>{line(status, inSession, use, t)}</p>
							</div>
							<IconButton
								aria-expanded={explained}
								aria-label={t("explain")}
								hierarchy="tertiary"
								onClick={() => setExplained(!explained)}
							>
								<InfoIcon />
							</IconButton>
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
						</header>
						{explained ? <Meanings /> : null}
						{status.kind === "hosts"
							? status.hosts.map((host) => <HostPart host={host} key={host.name} use={use} />)
							: null}
						<ErrorLine text={action.error} />
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

type HostProps = { readonly host: Host; readonly use: Use | undefined };

/** A host: what it runs and the memory given to that, its running VMs, then those off behind one line. */
function HostPart({ host: { name, found }, use }: HostProps) {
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
			</div>
			{running.map((vm) => (
				<VmRow here={isHere(vm, name, use)} key={vm.name} vm={vm} />
			))}
			{off.length > 0 ? (
				<button
					aria-expanded={open}
					className={styles.more}
					data-boxery-off=""
					onClick={() => setOpen(!open)}
					type="button"
				>
					{open ? <ExpandLessIcon /> : <ExpandMoreIcon />}
					{t("offCount", off.length)}
				</button>
			) : null}
			{open ? off.map((vm) => <VmRow here={false} key={vm.name} vm={vm} />) : null}
		</section>
	);
}

/** A VM: its name and what kind it is, its state in a word (and whose lease), its size. */
function VmRow({ vm, here }: { readonly vm: Vm; readonly here: boolean }) {
	const t = useSay();
	const { tone, word } = stateOf(vm, here, t);
	const kind = [vm.lease === null ? undefined : t("pool"), vm.desktop ? t("desktop") : undefined].filter(Boolean);
	const lease = vm.lease?.state === "leased" ? leaseLine(vm.lease, t) : undefined;
	return (
		<div className={styles.vm} data-running={vm.running ? "" : undefined}>
			<span className={styles.dot} data-tone={tone} />
			<span className={styles.vmText}>
				<span className={styles.vmName}>
					{vm.name}
					{kind.length === 0 ? null : <span className={styles.kind}> {kind.join(", ")}</span>}
				</span>
				{lease === undefined ? null : <span className={styles.quiet}>{lease}</span>}
			</span>
			{vm.running ? (
				<span className={styles.state} data-tone={tone}>
					{word}
				</span>
			) : null}
			<span className={styles.size}>{sizeOf(vm, t)}</span>
		</div>
	);
}

/** What the list's words mean, opened by the (i): a press, since a hover doesn't show everywhere. */
function Meanings() {
	const t = useSay();
	const rows = [
		[t("free"), t("freeHint")],
		[t("leased"), t("leasedHint")],
		[t("on"), t("onHint")],
		[t("here"), t("hereHint")],
		[t("stopped"), t("offHint")],
		[t("poolWord"), t("poolHint")],
		[t("desktopWord"), t("desktopHint")],
		[t("ram"), t("ramHint")],
	] as const;
	return (
		<dl className={styles.meanings}>
			{rows.map(([word, meaning]) => (
				<div key={word}>
					<dt>{word}</dt>
					<dd>{meaning}</dd>
				</div>
			))}
		</dl>
	);
}

/** The plugin's texts in the reader's language. */
function useSay() {
	return useMessages(messages).t;
}

type Say = ReturnType<typeof useSay>;

type Tone = "here" | "free" | "busy" | "on" | "off";

/** Whether this session's agent last worked in `vm`, still running. */
function isHere(vm: Vm, host: string, use: Use | undefined): boolean {
	return vm.running && use?.vm === vm.name && use.host === host;
}

/** What a VM is up to, as far as Boxery knows: only a pool VM can be said to be free. */
function stateOf(vm: Vm, here: boolean, t: Say): { tone: Tone; word: string } {
	if (!vm.running) return { tone: "off", word: t("stopped") };
	if (here) return { tone: "here", word: t("here") };
	if (vm.lease === null) return { tone: "on", word: t("on") };
	if (vm.lease.state === "free") return { tone: "free", word: t("free") };
	// The pool's own word for a VM it is handing over, cleaning or has given up on.
	return { tone: "busy", word: vm.lease.state === "leased" ? t("leased") : vm.lease.state };
}

/** Whose lease and until when, as far as the pool says. */
function leaseLine({ holder, until }: NonNullable<Vm["lease"]>, t: Say): string | undefined {
	const time =
		until === null ? undefined : new Date(until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
	return holder === null && time === undefined ? undefined : t("leaseLine", holder ?? undefined, time);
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

function sizeOf({ cpus, memMiB }: Vm, t: Say): string {
	return cpus === null || memMiB === null ? "" : t("size", cpus, Math.round(memMiB / 1024));
}

/** The line under the title: what is wrong, else this session's last use. */
function line(status: Status, inSession: boolean, use: Use | undefined, t: Say): string {
	if (status.kind !== "hosts") return t(status.kind);
	if (status.hosts.length === 0) return t("noHostsHint");
	return inSession ? usedLine(use, t) : t("start");
}

function usedLine(use: Use | undefined, t: Say): string {
	if (use === undefined) return t("notUsed");
	return use.at === undefined ? t("usedSome", use.vm) : t("usedHere", use.vm, ago(use.at));
}

function ago(at: number): string {
	const minutes = Math.round((at - Date.now()) / 60_000);
	const words = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
	if (minutes > -1) return "just now";
	if (minutes > -60) return words.format(minutes, "minute");
	return minutes > -1440
		? words.format(Math.round(minutes / 60), "hour")
		: words.format(Math.round(minutes / 1440), "day");
}

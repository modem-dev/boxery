// A host that couldn't be checked: why in a few words, and what may help. Pointing at the reason, or focusing it, shows
// the whole of it; pressing it opens the same below, for touch.
import { Tooltip } from "@earendil-works/elanor-react";
import { ErrorLine, useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { useId, useState } from "react";
import styles from "./boxery.module.css";
import { BoxeryStatus, type Unknown } from "./contract.ts";
import { ago, type Say, useSay } from "./say.ts";

const NO_READ = [] as const;

type UnknownHostProps = { readonly name: string; readonly found: Unknown };

export function UnknownHost({ name, found }: UnknownHostProps) {
	const t = useSay();
	const title = useId();
	const [open, setOpen] = useState(false);
	const [asked, setAsked] = useState(false);
	const hold = useHeld(BoxeryStatus, {}, NO_READ);
	const action = useAction(hold.kind === "ready" ? hold.held : undefined);
	const plain = hold.kind === "ready" ? hold.held.plain : undefined;
	const { why, link, since, detail, checking } = found;
	const reason = t("why", why, since === null ? undefined : ago(since));
	const retry = () => {
		if (checking || plain === undefined) return;
		setAsked(true);
		action.run((ctx) => plain.checkHost({ host: name }, ctx));
	};
	const more = <Whole detail={detail} hint={hintOf(found, name, t)} />;
	return (
		<section className={styles.host}>
			<div className={styles.hostHead} data-unknown="">
				<h3 className={styles.hostName} id={title}>
					{name}
				</h3>
				<Tooltip.Root disabled={open}>
					<Tooltip.Trigger
						render={
							<button
								aria-expanded={open}
								className={styles.reason}
								onClick={() => setOpen(!open)}
								type="button"
							>
								{reason}
							</button>
						}
					/>
					<Tooltip.Portal>
						<Tooltip.Positioner side="top" sideOffset={4}>
							<Tooltip.Popup>{more}</Tooltip.Popup>
						</Tooltip.Positioner>
					</Tooltip.Portal>
				</Tooltip.Root>
				{link === null || checking ? (
					<button
						aria-describedby={title}
						aria-disabled={checking}
						className={styles.help}
						onClick={retry}
						type="button"
					>
						{t(checking ? "hostChecking" : "tryAgain")}
					</button>
				) : (
					<a aria-describedby={title} className={styles.help} href={link} rel="noreferrer" target="_blank">
						{t("helps", why)}
					</a>
				)}
				<output className={styles.unseen}>{asked ? (checking ? t("hostChecking") : reason) : null}</output>
			</div>
			{open ? <div className={styles.whole}>{more}</div> : null}
			<ErrorLine text={action.error} />
		</section>
	);
}

function hintOf({ why, link, since }: Unknown, host: string, t: Say): string {
	if (why === "sign-in" && link === null) return t("signInOver", host);
	return t("whyHint", why, host, since === null ? undefined : ago(since));
}

/** The reason in a sentence, and the words of ssh or Boxery. */
function Whole({ hint, detail }: { readonly hint: string; readonly detail: string | null }) {
	return (
		<span className={styles.why}>
			<span>{hint}</span>
			{detail === null ? null : <span className={styles.said}>{detail}</span>}
		</span>
	);
}

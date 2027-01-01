// The words both parts of the list use: the plugin's texts, how long ago, and until when.
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import type { Vm } from "./contract.ts";
import { messages } from "./messages.ts";

/** The plugin's texts in the reader's language. */
export function useSay() {
	return useMessages(messages).t;
}

export type Say = ReturnType<typeof useSay>;

export function ago(at: number): string {
	const minutes = Math.round((at - Date.now()) / 60_000);
	const words = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
	if (minutes > -1) return "just now";
	if (minutes > -60) return words.format(minutes, "minute");
	return minutes > -1440
		? words.format(Math.round(minutes / 60), "hour")
		: words.format(Math.round(minutes / 1440), "day");
}

/** Until when a lease runs, where the pool says. */
export function untilOf({ until }: NonNullable<Vm["lease"]>, t: Say): string | undefined {
	return until === null
		? undefined
		: t("until", new Date(until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));
}

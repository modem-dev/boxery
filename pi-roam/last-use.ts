// Which VM a session's agent last worked in, from the shell commands and `vm_*` tools it ran. Only a command that starts
// with `boxery` or `ssh` counts: the same words in a file being written, a pattern or a quoted text are no use of a VM.
import type { Host } from "./contract.ts";

export type Use = { readonly host: string | undefined; readonly vm: string; readonly at: number | undefined };
type Found = Omit<Use, "at">;

const WORK = new Set(["ssh", "run", "sync", "desktop", "forward", "attach", "prompt", "start", "new"]);
const FAMILY: Readonly<Record<string, ReadonlySet<string>>> = {
	agent: new Set(["attach", "prompt"]),
	job: new Set(["logs", "wait"]),
};
/** Words that run the command after them. */
const BEFORE = /^(?:\w+=\S*|time|exec|env|nohup|command|sudo)$/;

/** The last VM of `names` that the shell text `script` works in. */
export function workIn(script: string, names: readonly string[]): Found | undefined {
	const known = new Set(names);
	let last: Found | undefined;
	for (const line of commandsOf(script)) {
		const words = line.split(/\s+/).filter(Boolean);
		while (words[0] !== undefined && BEFORE.test(words[0])) words.shift();
		const command = words.shift()?.replace(/^.*\//, "");
		const found =
			command === "boxery" ? boxeryWork(words, known) : command === "ssh" ? sshWork(words, known) : undefined;
		if (found !== undefined) last = found;
	}
	return last;
}

/** The commands of `script`: here-documents and quoted texts taken out, split where the shell starts another. */
function commandsOf(script: string): string[] {
	return script
		.replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2(?=\n|$)/g, "$3")
		.replace(/\\\n/g, " ")
		.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, (text) => (/^['"][\w.@:/-]+['"]$/.test(text) ? text.slice(1, -1) : "''"))
		.split(/\n|;|&&|\|\|?|&|\$\(|[(){}`]/);
}

function boxeryWork(words: string[], known: ReadonlySet<string>): Found | undefined {
	let host: string | undefined;
	if (words[0] === "--host") host = words.splice(0, 2)[1];
	else if (words[0]?.startsWith("--host=")) host = words.shift()?.slice(7);
	const verb = words.shift() ?? "";
	const named = (word: string | undefined) => {
		const [vm = "", at] = (word ?? "").split("@");
		return known.has(vm) ? { host: at ?? host, vm } : undefined;
	};
	if (verb === "cp")
		return words.map((word) => named(word.includes(":") ? word.split(":")[0] : undefined)).find(Boolean);
	if (!WORK.has(verb) && !FAMILY[verb]?.has(words.shift() ?? "")) return undefined;
	return named(words.find((word) => !word.startsWith("-")));
}

function sshWork(words: readonly string[], known: ReadonlySet<string>): Found | undefined {
	for (const word of words) {
		const vm = /^(?:[\w-]+@)?([\w-]+)\.boxery$/.exec(word)?.[1];
		if (vm !== undefined && known.has(vm)) return { host: undefined, vm };
	}
	return undefined;
}

/** The newest use among `entries` (newest first), a transcript's as Durable keeps them. */
export function lastUse(entries: readonly unknown[], hosts: readonly Host[]): Use | undefined {
	const names = hosts.flatMap(({ found }) => (found.kind === "vms" ? found.vms.map(({ name }) => name) : []));
	for (const entry of entries) {
		const message = (entry as { model?: readonly Message[] }).model?.find(({ role }) => role === "assistant");
		const calls = Array.isArray(message?.content) ? message.content.filter(({ type }) => type === "toolCall") : [];
		for (const call of calls.toReversed()) {
			const found = callWork(call.name ?? "", call.arguments ?? {}, names);
			if (found !== undefined) return { ...found, at: message?.timestamp };
		}
	}
	return undefined;
}

function callWork(tool: string, { command, code, vm, host }: Arguments, names: readonly string[]): Found | undefined {
	if (/(?:^|_)vm_\w+$/.test(tool) && typeof vm === "string" && names.includes(vm))
		return { host: typeof host === "string" ? host : undefined, vm };
	if (typeof command === "string") return workIn(command, names);
	if (typeof code !== "string") return undefined;
	// A script's own shell calls: the text given as `command`.
	let last: Found | undefined;
	for (const match of code.matchAll(
		/\bcommand\s*:\s*(?:`((?:\\.|[^`\\])*)`|"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')/g,
	))
		last = workIn((match[1] ?? match[2] ?? match[3] ?? "").replaceAll("\\n", "\n"), names) ?? last;
	return last;
}

type Arguments = { command?: unknown; code?: unknown; vm?: unknown; host?: unknown };
type Message = {
	role?: string;
	content?: { type: string; name?: string; arguments?: Arguments }[];
	timestamp?: number;
};

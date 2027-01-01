// Which VM a session's agent last worked in, from the shell commands and `vm_*` tools it ran. Only a command that starts
// with `boxery` or `ssh` counts: the same words in a file being written, a pattern or a quoted text are no use of a VM.
// Best effort: what it can't tell, it leaves out.
import type { Host } from "./contract.ts";

/** `host` is the listed host's name, `at` when the agent made the call. */
export type Use = { readonly host: string; readonly vm: string; readonly at: number | undefined };
/**
 * A VM as a call names it. Without a host, the CLI means its default one (`cli`); ssh and `vm_*` tools
 * don't say. `made`: the call makes it. */
export type Named = {
	readonly host: string | undefined;
	readonly vm: string;
	readonly cli?: true;
	readonly made?: true;
};
/** Which names are VMs'. */
type Known = { has(name: string): boolean };

/** Where the listing isn't at hand: whatever could be a VM's name. */
const ANY_NAME: Known = { has: (name) => /^[a-z0-9][\w-]*$/i.test(name) };

const WORK = new Set(["ssh", "run", "sync", "desktop", "forward", "attach", "prompt", "start", "new"]);
const FAMILY: Readonly<Record<string, ReadonlySet<string>>> = {
	agent: new Set(["attach", "prompt"]),
	job: new Set(["logs", "wait"]),
};
/** `boxery new`'s options that take a value. */
const NEW_VALUES = new Set(
	["shape", "cpus", "mem", "disk", "layers", "from", "grant", "agent", "session", "label"].map((each) => `--${each}`),
);
/** Words that run the command after them. */
const BEFORE = /^(?:\w+=.*|time|exec|env|nohup|command|sudo|if|elif|while|until|do|then|else|!)$/;
/** `vm_*` tools that look a VM up, or arrange access to it, rather than work in it. */
const NOT_WORK = new Set(["vm_info", "vm_grant", "vm_lease"]);
const MANAGE_WORK = new Set(["use", "new", "start"]);
/** The most text read of one command: this runs on the page. */
const TEXT_MAX = 50_000;

/** The last of the VMs `known` that the shell text `script` works in. */
export function workIn(script: string, known: Known): Named | undefined {
	return allWorkIn(script, known).at(-1);
}

function allWorkIn(script: string, known: Known): Named[] {
	const all: Named[] = [];
	for (const line of commandsOf(script)) {
		const words = line.split(/\s+/).filter(Boolean);
		while (words[0] !== undefined && BEFORE.test(words[0])) words.shift();
		if (words[0] === "timeout") {
			words.shift();
			while (words[0] !== undefined && /^(?:-|\d)/.test(words[0])) words.shift();
		}
		const command = words.shift()?.replace(/^.*\//, "");
		const found =
			command === "boxery" ? boxeryWork(words, known) : command === "ssh" ? sshWork(words, known) : undefined;
		if (found !== undefined) all.push(found);
	}
	return all;
}

/**
 * The VMs one tool call works in, listed or not. A script's own calls are told one by one, so its text is not read.
 */
export function namedIn(tool: string, args: Arguments): readonly Named[] {
	const vmTool = vmToolOf(tool);
	if (vmTool !== undefined) return [toolWork(vmTool, args, ANY_NAME)].filter((each) => each !== undefined);
	return typeof args.command === "string" ? allWorkIn(args.command, ANY_NAME) : [];
}

/** The commands of `script`: here-documents, comments and quoted texts taken out, split where the shell starts another. */
function commandsOf(script: string): string[] {
	return (
		withoutDocuments(script)
			.slice(0, TEXT_MAX)
			.replace(/\\\n/g, " ")
			// Quotes and comments in one pass, as each may hold the other's sign. A quote never closed runs to the end.
			.replace(/'[^']*(?:'|(?![\s\S]))|"(?:\\[\s\S]|[^"\\])*(?:"|(?![\s\S]))|(?<![^\s;])#.*/g, (text) => {
				if (text.startsWith("#")) return "";
				if (/^['"][\w.@:/-]+['"]$/.test(text)) return text.slice(1, -1);
				// The shell runs what a double-quoted text substitutes.
				return text.startsWith('"') ? `'' ${(text.match(/\$\([^()]*\)/g) ?? []).join(" ")}` : "''";
			})
			.split(/\n|;|&&|\|\|?|&|\$\(|[(){}`]/)
	);
}

/** `script` without its here-documents' bodies, in one pass: a `<<` whose end never comes starts none. */
function withoutDocuments(script: string): string {
	if (!script.includes("<<")) return script;
	const lines = script.split("\n");
	const lastAt = new Map(lines.map((line, index) => [line.trim(), index]));
	const kept: string[] = [];
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index] ?? "";
		kept.push(line);
		for (const [, , end = ""] of line.matchAll(/<<-?[ \t]*(['"]?)([A-Za-z_]\w*)\1/g)) {
			if ((lastAt.get(end) ?? -1) <= index) continue;
			do index++;
			while (lines[index]?.trim() !== end);
		}
	}
	return kept.join("\n");
}

function boxeryWork(words: string[], known: Known): Named | undefined {
	let host: string | undefined;
	if (words[0] === "--host") host = words.splice(0, 2)[1];
	else if (words[0]?.startsWith("--host=")) host = words.shift()?.slice(7);
	const verb = words.shift() ?? "";
	const named = (word: string | undefined) => {
		const [vm = "", at] = (word ?? "").split("@");
		return known.has(vm) ? { host: at ?? host, vm, cli: true as const } : undefined;
	};
	if (verb === "cp")
		return words
			.map((word) => {
				// NAME:PATH or HOST/NAME:PATH; `local:` is this device's own files.
				const [, at, vm] = /^(?:([\w-]+)\/)?([\w-]+):/.exec(word) ?? [];
				return at === undefined && vm === "local" ? undefined : named(at === undefined ? vm : `${vm}@${at}`);
			})
			.find(Boolean);
	if (!WORK.has(verb) && !FAMILY[verb]?.has(words.shift() ?? "")) return undefined;
	// `new` takes options with values before the name, and no command after it.
	if (verb === "new")
		return words
			.filter((_word, at) => !NEW_VALUES.has(words[at - 1] ?? ""))
			.map(named)
			.map((found) => found && { ...found, made: true as const })
			.find(Boolean);
	return named(words.find((word) => !word.startsWith("-")));
}

function sshWork(words: readonly string[], known: Known): Named | undefined {
	for (const word of words) {
		const vm = /^(?:[\w-]+@)?([\w-]+)\.boxery$/.exec(word)?.[1];
		if (vm !== undefined && known.has(vm)) return { host: undefined, vm };
	}
	return undefined;
}

/** The newest use among `entries` (newest first), a transcript's as Durable keeps them, of a VM that `hosts` list. */
export function lastUse(entries: readonly unknown[], hosts: readonly Host[]): Use | undefined {
	const known = new Set(hosts.flatMap(({ found }) => (found.kind === "vms" ? found.vms.map(({ name }) => name) : [])));
	if (known.size === 0) return undefined;
	for (const entry of entries) {
		const message = (entry as { model?: readonly Message[] }).model?.find(({ role }) => role === "assistant");
		const calls = Array.isArray(message?.content) ? message.content.filter(({ type }) => type === "toolCall") : [];
		for (const call of calls.toReversed()) {
			const found = callWork(call.name ?? "", call.arguments ?? {}, known);
			const host = found && hostOf(found, hosts);
			if (found !== undefined && host !== undefined) return { host, vm: found.vm, at: message?.timestamp };
		}
	}
	return undefined;
}

/** The listed host a call meant, where that is sure: the one it names, the CLI's default, else the only one with the VM. */
export function hostOf({ host, vm, cli }: Named, hosts: readonly Host[]): string | undefined {
	if (host !== undefined) return hosts.find(({ name, aliases }) => name === host || aliases.includes(host))?.name;
	const having = hosts.filter(({ found }) => found.kind === "vms" && found.vms.some(({ name }) => name === vm));
	if (cli && hosts.some((each) => each.default)) return having.find((each) => each.default)?.name;
	return having.length === 1 ? having[0]?.name : undefined;
}

function callWork(tool: string, args: Arguments, known: Known): Named | undefined {
	const name = vmToolOf(tool);
	if (name !== undefined) return toolWork(name, args, known);
	if (typeof args.command === "string") return workIn(args.command, known);
	return typeof args.code === "string" ? codeWork(args.code, known) : undefined;
}

/** The `vm_*` tool a tool's full name (`mcp__boxery__vm_bash`) ends in. */
function vmToolOf(tool: string): string | undefined {
	return /(?:^|_)(vm_[a-z_]+)$/.exec(tool)?.[1];
}

function toolWork(tool: string, { vm, host, action }: Arguments, known: Known): Named | undefined {
	if (NOT_WORK.has(tool) || (tool === "vm_manage" && !MANAGE_WORK.has(String(action)))) return undefined;
	return typeof vm === "string" && known.has(vm)
		? { host: typeof host === "string" ? host : undefined, vm, ...(action === "new" ? { made: true } : {}) }
		: undefined;
}

/** A script's own calls (Pi Roam gives MCP tools to scripts only): `vm_*` tools, and shell texts given as `command`. */
function codeWork(code: string, known: Known): Named | undefined {
	const text = code.slice(0, TEXT_MAX);
	let last: Named | undefined;
	let tool: string | undefined;
	let args: Arguments = {};
	const endCall = () => {
		if (tool !== undefined) last = toolWork(tool, args, known) ?? last;
		tool = undefined;
	};
	// Every `key: "text"` is matched, so that what a text holds is never read as a call or a key.
	const parts =
		/\b(\w+)\s*\(|\b(\w+)["']?\s*:\s*(?:`((?:\\.|[^`\\])*)(?:`|$)|"((?:\\.|[^"\\])*)(?:"|$)|'((?:\\.|[^'\\])*)(?:'|$))/g;
	for (const [, called, key, ...values] of text.matchAll(parts)) {
		if (key === undefined) {
			endCall();
			tool = vmToolOf(called ?? "");
			args = {};
			continue;
		}
		const value = values.find((each) => each !== undefined) ?? "";
		if (tool !== undefined) args = { ...args, [key]: value };
		else if (key === "command")
			last = workIn(value.replaceAll("\\n", "\n").replace(/\\(["'`])/g, "$1"), known) ?? last;
	}
	endCall();
	return last;
}

export type Arguments = { command?: unknown; code?: unknown; vm?: unknown; host?: unknown; action?: unknown };
type Message = {
	role?: string;
	content?: { type: string; name?: string; arguments?: Arguments }[];
	timestamp?: number;
};

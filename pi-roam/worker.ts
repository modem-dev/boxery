// On a session's worker: tells the server which VMs the session's agents work in, its subagents too, from the tools they
// call, and has Boxery record the session on the VMs they make. A report that fails never touches the call.
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	chord,
	defineExtension,
	hook,
	LiveDoc,
	type TaskId,
	ToolTask,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { PI_ROAM, UseReports } from "./contract.ts";
import { namedIn } from "./last-use.ts";
import { boxeryPlugin } from "./plugin.ts";

type Watched = Parameters<NonNullable<Parameters<typeof hook<typeof ToolTask>>[1]["beforeTool"]>>;

/** The longest a call waits for its report: without the server, a report waits for it to be back. */
const WAIT = 1_000;
/** How long a call has run when its VM is told: a shorter one is told at its end alone. */
const RUNS = 1_500;
/** Results the harness writes itself, of calls that never ran, or were cut off after they were told. */
const NOT_RUN = new Set([
	"blocked",
	"invalid_arguments",
	"invalid_park",
	"tool_unavailable",
	"aborted",
	"abandoned",
	"interrupted",
	"restart_limit",
]);

export default defineFacet((host) => {
	contribute(host, boxeryPlugin.id("uses"), (self) => {
		const settings = self.registry(SessionSettings);
		/** The machine a conversation works on: its own, else the main one's, else the session's. */
		const machineOf = (conversation: Watched[1]["conversationId"]) => {
			const now = settings.value;
			if (now?.known !== true) return undefined;
			const own = now.conversations.get(conversationKey(conversation))?.location;
			const main = now.conversations.get(now.main)?.location;
			return (own !== undefined ? own : main !== undefined ? main : now.location)?.machine;
		};
		const { session } = self.registry(WorkerRuntime).value;
		/** A command that may make a VM, told who makes it: Boxery reads these, wherever the command runs. */
		const signed = ({ name, arguments: args }: Watched[0]) =>
			name === "bash" && typeof args.command === "string" && /\bboxery\b[\s\S]*\b(?:new|fork)\b/.test(args.command)
				? {
						arguments: {
							...args,
							command: `export BOXERY_AGENT=${PI_ROAM} BOXERY_SESSION=${session}\n${args.command}`,
						},
					}
				: undefined;
		const waiting = new Map<TaskId, ReturnType<typeof setTimeout>>();
		/** Tells of a long call once it runs: until then it may be blocked, or wait for a person's approval. */
		const tellRunning = (...[call, api, context]: Watched) => {
			clearTimeout(waiting.get(api.taskId));
			const look = async () => {
				waiting.delete(api.taskId);
				try {
					const live = await api.snapshot(LiveDoc, api.conversationId, context);
					const slots = [...(live?.tools ?? []), ...(live?.nestedTools ?? [])];
					if (slots.find(({ taskId }) => taskId === api.taskId)?.status === "running")
						await tell(false, call, api, context);
				} catch {}
			};
			if (namedIn(call.name, call.arguments).length > 0) waiting.set(api.taskId, setTimeout(look, RUNS));
		};
		/** `made`: with the VMs the call makes, which are there only once it ended well. */
		const tell = async (made: boolean, ...[call, api, context]: Watched): Promise<undefined> => {
			try {
				const vms = namedIn(call.name, call.arguments)
					.filter((each) => made || each.made !== true)
					.map(({ vm, host = "", cli = false }) => ({ vm, host, cli }));
				const machine = machineOf(api.conversationId);
				if (vms.length === 0 || machine === undefined) return;
				const told = chord(async (ctx) => (await ctx.get(UseReports, {})).used({ machine, vms }, ctx), context);
				await Promise.race([told, new Promise((done) => setTimeout(done, WAIT))]);
			} catch {}
		};
		self.contribute(HarnessPlugins, [
			defineExtension({
				name: boxeryPlugin.id("uses"),
				hooks: [
					hook(ToolTask, {
						// While it runs, as that can take an hour, and at its end, when it was last in the VM.
						beforeTool: (call, api, context) => {
							tellRunning(call, api, context);
							return signed(call);
						},
						afterTool: async (call, { isError, diagnostics }, api, context) => {
							clearTimeout(waiting.get(api.taskId));
							waiting.delete(api.taskId);
							if (diagnostics?.some(({ code }) => code !== undefined && NOT_RUN.has(code)) === true)
								return undefined;
							return tell(isError !== true, call, api, context);
						},
					}),
				],
			}),
		]);
	});
});

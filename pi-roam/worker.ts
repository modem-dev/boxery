// On a session's worker: tells the server which VMs the session's agents work in, its subagents too, from the tools they
// call, and has Boxery record the session on the VMs they make. A report that fails never touches the call.
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { chord, defineExtension, hook, ToolTask, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { PI_ROAM, UseReports } from "./contract.ts";
import { namedIn } from "./last-use.ts";
import { boxeryPlugin } from "./plugin.ts";

type Watched = Parameters<NonNullable<Parameters<typeof hook<typeof ToolTask>>[1]["beforeTool"]>>;

/** The longest a call waits for its report: without the server, a report waits for it to be back. */
const WAIT = 1_000;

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
		const tell = async (...[call, api, context]: Watched): Promise<undefined> => {
			try {
				const vms = namedIn(call.name, call.arguments).map(({ vm, host = "", cli = false }) => ({ vm, host, cli }));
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
						// At its start, as a call can run for an hour, and at its end, when it was last in the VM.
						beforeTool: async (call, api, context) => {
							await tell(call, api, context);
							return signed(call);
						},
						afterTool: (call, _result, api, context) => tell(call, api, context),
					}),
				],
			}),
		]);
	});
});

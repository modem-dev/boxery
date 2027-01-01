// Boxery's settings at a place: the host for heavy work, which the agents there and below are told about
// (`guidance.ts`), and what they may do for VMs of their own there.
import {
	admin,
	arr,
	bool,
	editor,
	int,
	lit,
	method,
	nul,
	obj,
	oneOf,
	opt,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { boxeryPlugin } from "./plugin.ts";

/** A host's name, as Boxery allows it. It goes into the agents' prompt, so nothing else may. */
export const HostName = str({ pattern: "^[a-z][a-z0-9-]{0,30}$" });

/** The host chosen here; null: none, and the agents are told nothing. */
export const Choice = union([HostName, nul()]);

/**
 * What is known of the chosen host. `names`: what its machine may be called, to tell an agent already there. `pool`
 * is as last seen, also while the host can't be reached: the text the agents read should not change with a connection.
 */
export const Seen = union([
	obj({ kind: lit("checking") }),
	/** Boxery couldn't list its hosts, and hasn't yet since Pi started. */
	obj({ kind: lit("failed") }),
	/** Boxery isn't on this device, or no longer lists the host. */
	obj({ kind: lit("gone"), why: oneOf("boxery", "host") }),
	obj({
		kind: lit("listed"),
		boxery: str(),
		remote: bool(),
		names: arr(str()),
		pool: oneOf("yes", "no", "unknown"),
	}),
]);
export type Seen = Static<typeof Seen>;

/** The hosts to choose from; null while Boxery hasn't listed them. */
export const Choices = union([arr(str()), nul()]);

/** What the settings are called wherever Pi lists them. */
export const SETTINGS_NAME = "Boxery";

/** When agents may make a VM on the host: once the pool has none free, whenever they need one, once asked, or never. */
export const When = oneOf("busy", "always", "ask", "never");
export type When = Static<typeof When>;

const Wait = int({ min: 0, max: 3600 });
/** As Boxery's own `auto-delete` takes them; 0: kept. */
const DeleteDays = int({ min: 0, max: 365 });

/** What agents are told about VMs of their own. `wait`: the seconds to wait for a pool VM before `when` counts. */
export const NewVms = obj({ when: When, wait: Wait, deleteDays: DeleteDays });
export type NewVms = Static<typeof NewVms>;

/** Until a person chooses otherwise. */
export const NEW_VMS: NewVms = { when: "busy", wait: 300, deleteDays: 0 };

/** Each field given replaces its own. */
export const NewVmsChange = obj({ when: opt(When), wait: opt(Wait), deleteDays: opt(DeleteDays) });

/** One for each place that sets it, whole; the nearest applies. No host in Pi until a person chooses. */
export const VmHostKind = boxeryPlugin.thing("vm-host", {
	version: 1,
	make: { atLeast: { people: editor, agents: admin } },
	override: true,
	state: { host: Choice, seen: Seen, choices: Choices, newVms: NewVms },
	methods: { choose: method(obj({ host: Choice })), setNewVms: method(NewVmsChange) },
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["host", "seen", "newVms"], atLeast: viewer },
		edit: {
			label: messages.message("tickEdit"),
			gives: ["read", "choices", "choose", "setNewVms"],
			atLeast: { people: editor, agents: admin },
		},
	},
	input: obj({ host: opt(Choice), newVms: opt(NewVmsChange) }),
	seed: { name: SETTINGS_NAME, input: {} },
});

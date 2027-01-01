# Boxery status

See your boxery VMs from any [Pi Roam](https://github.com/earendil-works) session: which are on, which are free to use, and [who used each one last](#who-used-a-vm).

A button below the message box sums it up, such as "2 VMs free". Press it for the list of every host's VMs, and press a session's name there to open it. The plugin reads the VMs from the `boxery` command, and notes which ones your agents work in as they go.

## Install

1. [Set up boxery](../docs/install.md) on the machine that runs Pi Roam (1.10 or newer). `boxery ls` there should list your VMs.
2. In Pi Roam, as its owner, open **Plugins**, choose **Add plugin**, and enter:

   ```text
   git:github.com/modem-dev/boxery
   ```

   Press **Look up**, then **Install**.

The button appears in every session, for the owner only.

Some parts need a recent boxery, on this machine and on the VM's host ([upgrading](../docs/install.md#upgrading)):

| For | boxery |
|---|---|
| Who made a VM, by person and machine, and when it was last connected to | 0.13.0 or newer |
| Which session made a VM | newer than 0.13.0 |

## What the button says

| Button | Dot | Meaning |
|---|---|---|
| Using demo | blue | This session's agent recently worked in `demo`, and it is on |
| 2 VMs free | green | Two [pool](../docs/pool.md) VMs are on and nobody leased them |
| 1 VM running | amber or grey | Amber: every VM that is on is leased. Grey: some are outside the pool, so boxery can't tell whether they are in use |
| VMs off | hollow | Nothing is on. A host that couldn't be checked is named beside it |

The (i) in the list explains each sign and word. Point at a VM, or press its name, for all that is known of it.

## Who used a VM

"Last used by" says the best that is known, and stays "Unknown" rather than guess. Point at the VM, or press its name, for the full name, the times, and the rest.

| It says | Meaning |
|---|---|
| A session's name | It opens the session. An agent of that session, or one of its subagents, worked in the VM, and nobody connected after it |
| Another session | The same, but the session is archived, removed or not shared with you |
| ann@mac, Leased | A [pool](../docs/pool.md) VM's lease holder, where no session of this Pi is known to have used it since |
| Made by, and a session's name | An agent of that session [made the VM](../docs/cli.md#who-made-a-vm). Someone else may be using it |
| Made by another Pi session | The same, but the session is archived, removed, not shared with you, or in another Pi |
| Made by pi (0199c0de) | An agent outside Pi Roam made it, in the session that starts so; or its label, if it has one |
| Made by ann@mac | Only the person and machine are known |
| Free | Nobody has it |

Sessions are recorded from when you install this version, for a month. Agents outside this Pi appear only as a lease holder or maker. Who made a VM is recorded when it is made, so a VM from before a [recent enough boxery](#install) doesn't say.

## Details

- It only reads: `boxery host ls --json`, and `boxery --host NAME ls --json` for each host. It never starts, stops or leases a VM.
- It checks only while a page shows the button: this machine every 30 seconds, other hosts every 2 minutes, and another host that failed every 15 minutes. Refresh checks them all now.
- When Tailscale SSH wants you to sign in again, the list links to its sign-in page.
- "Using" is a best guess from the agent's last 100 transcript entries: `boxery run demo …`, `ssh demo.boxery`, or a `vm_*` tool given a `vm`. It misses subagents.
- "Last used by" reads the same calls as agents make them, on the device that runs Pi Roam. It keeps the VM's name, its host, the session and the time, never the command. A call that was blocked doesn't count, nor does a `new` that failed.
- For a shell command that has `boxery` and then `new` or `fork` in it, the plugin sets `BOXERY_AGENT` and `BOXERY_SESSION`, so that Boxery records the session's id, never its name. `vm_manage` calls and `ssh HOST boxery new` don't get them.
- Both miss `vm_*` calls that rely on the current VM, and scripts that hide the VM's name.
- The npm package `boxery-vm` doesn't hold the plugin, so add the git address, not `npm:boxery-vm`.

## Develop

Needs Node ≥ 26.15.1. This folder has its own dev dependencies, so boxery itself keeps none.

```bash
cd pi-roam
npm ci --ignore-scripts
npm run format && npm run check && npm test && npm run test:page
```

To try a change, add the checkout's folder as a plugin instead of the git address, then press **Apply** after each edit.

# Boxery status

See your boxery VMs from any [Pi Roam](https://pi.dev/roam) session: which are on, which are free to use, and [who used each one last](#who-used-a-vm).

A button below the message box sums it up, such as "2 VMs free". Press it for the list of every host's VMs, and press a session's name there to open it. [See what it looks like](https://github.com/modem-dev/boxery#in-pi-roam). The plugin reads the VMs from the `boxery` command, and notes which ones your agents work in as they go. The gear opens its [settings](#send-heavy-work-to-one-host).

## Install

1. [Set up boxery](../docs/install.md) on the machine that runs Pi Roam (1.10 or newer). `boxery ls` there should list your VMs.
2. In Pi Roam, as its owner, open **Plugins**, choose **Add plugin**, and enter:

   ```text
   git:github.com/modem-dev/boxery
   ```

   Press **Look up**, then **Install**.

The button appears in every session, for the owner only. To have agents run heavy work in VMs, [choose a host for it](#send-heavy-work-to-one-host) in the settings.

Some parts need a recent boxery, on this machine and on the VM's host ([upgrading](../docs/install.md#upgrading)):

| For | boxery |
|---|---|
| Who made a VM, by person and machine, and when it was last connected to | 0.13.0 or newer |
| Which session made a VM | newer than 0.13.0 |
| Deleting stopped VMs, and a host's free capacity in agents' advice | 0.13.0 or newer |

## Send heavy work to one host

Open Global's **Settings**, press **Boxery**, and choose a **Host for heavy work**: one of those `boxery host ls` lists. Agents then run installs, builds, test suites and browsers in VMs there. It starts as **None**, which tells agents nothing.

The gear in the VM list opens the same page for the project or session you are in. To choose differently there, press **Override here**. The override starts as a copy and replaces the whole page there, not single rows: later changes above don't reach it. The nearest one applies.

With a host chosen, agents are told to:

- borrow a VM from the host's [pool](../docs/pool.md) first, and make one as [you allow](#vms-agents-make);
- keep that VM for follow-up work, then release or remove it;
- keep light work, and work that needs macOS, this machine's kind of CPU or its private files, where they are;
- say so when the host can't be reached, and run one heavy job at a time at most;
- follow you when you name another machine.

If the pool is too small, the agent that needs a VM tells you: how many are leased, how long it waited, and what CPU, memory and disk the host has free. It recommends a size, or old VMs to clear, and changes nothing until you agree. Where the host is too [old](#install) to say what is free, so does the agent.

This is guidance: an agent can still ignore it, and nothing stops a command that runs elsewhere.

### VMs agents make

With a host chosen, the page also has these. A row shows only where it matters.

| Setting | Choices | At first |
|---|---|---|
| New VMs | When the pool is busy, Whenever they need one (skips the pool), Ask me first, Never | When the pool is busy |
| Wait for a pool VM | Don't wait, 1, 5 or 15 minutes, before the choice above counts | 5 minutes |
| Delete stopped VMs after | Never, 1, 7 or 30 days | Never |

- On a host without a pool, "Never" leaves agents no VM. They tell you what they need one for, and don't run the work on their own machine instead.
- Deleting uses Boxery's [auto-delete](../docs/cli.md#auto-delete), which the agent turns on for each VM it makes. It takes the VM's disk and any work left on it. A running VM is never deleted, and neither is one an agent made before you chose this.
- There is no limit on how many VMs agents make: Boxery hosts can't yet tell reliably which VMs those are.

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

## Get a host back

A host that can't be checked says why in the list. Point at the reason, or press it, for the whole of it and what ssh or Boxery said.

| It says | What helps |
|---|---|
| Sign-in needed | **Reconnect** opens Tailscale's sign-in page. Once you have signed in, the VMs appear by themselves |
| Offline, last seen 8 hours ago | Wake the host or check its network. It is checked again once Tailscale sees it |
| Tailscale is off here, or signed out here | Start Tailscale, or sign in to it, on the device that runs Pi Roam |
| Tailscale key expired | **Open Tailscale** leads to its Machines page, where an admin can extend the key |
| No answer, No network route, Name not found, SSH refused | Check the host and its ssh, then **Try again** |
| SSH login denied, Host key not trusted | `ssh` to the host once in a terminal, then **Try again** |
| Boxery not found there, Boxery didn't answer, Boxery failed | See what it said, then check `boxery --host NAME ls` |
| Couldn't check | Nothing gave a known reason. See what ssh said, then **Try again** |

Tailscale isn't needed: without it, hosts get the reasons ssh gives.

## Details

- It only reads: `boxery host ls --json`, `boxery --host NAME ls --json` for each host, and `pool ls --json` on the host for heavy work. It never starts, stops or leases a VM.
- It checks only while a page shows the button: this machine every 30 seconds, other hosts every 2 minutes, also one that failed. It waits 15 minutes where a login was refused or a sign-in is needed. Refresh checks them all now.
- **Try again** checks one host, at most once in 10 seconds however often you press.
- While another host can't be checked, `tailscale status --json` is read every 30 seconds, without a login to the host. So a host that goes off or comes back is soon shown so. The plugin never changes Tailscale.
- Whether the host for heavy work has a pool is checked every 10 minutes while a session or page uses the setting, and 15 minutes after a failure. Until the first answer, agents are told to look for a pool themselves.
- An agent on another machine is taken to be on the chosen host when Pi's name for that machine is the host's name, or the machine in its ssh address. It is then told to find what that machine's own Boxery calls itself (the host whose destination is `local`) and to name it, so Boxery must be set up there too, with `boxery setup local`. On any other machine, that machine's own Boxery must list the host.
- A host that is this device itself applies only to agents on this device.
- Editors of a place may change the setting there and see the hosts' names. Agents only read it.
- The **Reconnect** page belongs to one `ssh` that waits for you, for 15 minutes at most, also while the page is closed. When that `ssh` ends, the link goes, and **Try again** gets a new one. It never outlives the plugin or the server.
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

# Boxery status

See your boxery VMs from any [Pi Roam](https://github.com/earendil-works) session: which are on, which are free to use, and whether the session's agent worked in one.

A button below the message box shows the status. Press it to list every host's VMs.

## Install

You need boxery [set up](../docs/install.md) on the machine that runs Pi Roam. Then open **Plugins** in Pi Roam, choose **Add plugin**, and enter:

```text
git:github.com/modem-dev/boxery
```

Only the owner of the Pi sees the button.

## What the button says

| Button | Dot | Meaning |
|---|---|---|
| Using demo | blue | This session's agent recently worked in `demo`, and it is on |
| 2 VMs free | green | Two [pool](../docs/pool.md) VMs are on and nobody leased them |
| 1 VM running | amber or grey | Amber: every VM that is on is leased. Grey: some are outside the pool, so boxery can't tell whether they are in use |
| VMs off | hollow | Nothing is on. A host that couldn't be checked is named beside it |

The (i) in the list explains each word.

## Details

- It only reads: `boxery host ls --json`, and `boxery --host NAME ls --json` for each host. It never starts, stops or leases a VM.
- It checks only while a page shows the button: this machine every 30 seconds, other hosts every 2 minutes, and another host that failed every 15 minutes. Refresh checks them all now.
- When Tailscale SSH wants you to sign in again, the list links to its sign-in page.
- "Using" is a best guess from the agent's last 100 transcript entries: `boxery run demo …`, `ssh demo.boxery`, or a `vm_*` tool given a `vm`. It misses subagents, `vm_*` calls that rely on the current VM, and scripts that hide the VM's name.
- The npm package `boxery-vm` doesn't hold the plugin, so add the git address, not `npm:boxery-vm`.

## Develop

Needs Node ≥ 26.15.1. This folder has its own dev dependencies, so boxery itself keeps none.

```bash
cd pi-roam
npm ci --ignore-scripts
npm run format && npm run check && npm test && npm run test:page
```

To try a change, add the checkout's folder as a plugin instead of the git address, then press **Apply** after each edit.

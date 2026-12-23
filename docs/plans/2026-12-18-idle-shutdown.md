# Opt-in idle shutdown for persistent VMs

← [Host lifecycle](../lifecycle.md)

## Problem

A batch of one-off review and test VMs stayed powered on after the work ended. Twelve had no connected users, agent sessions, or active jobs when checked. Gracefully stopping them increased available host memory by about 50 GiB, without deleting any disks or snapshots. A durable workspace should not have to be an always-on machine.

Use [pool leases](../pool.md) for disposable work: expiry bounds VM ownership and resets the disk, so results must be exported first. Idle shutdown addresses a different case: keep the named workspace and its data, but free host memory until someone starts it again. Do not apply idle shutdown to pool VMs, even when free; pool power policy is a separate decision.

## First release: report, then act

1. Add a host maintenance report (proposed command: `boxery host idle --json`) that shows the VM's power state, configured memory, last connection, and why the VM is or isn't a candidate. The report must not change VM power state. Show configured memory as such, not as an estimate of recoverable RAM.
2. Add a per-VM idle timeout for supported backends, initially opt-in with no retroactive shutdown for existing VMs. Start with libvirt headless guests; don't promise automatic shutdown for backends or guest types without a reliable activity check. Enabling the policy starts a fresh observation window, even if the VM's last recorded connection was much older.
3. Once candidate selection is tested, run it from the existing host reaper. Call the same graceful stop path as `boxery stop`. Record the decision and result; preserve disks, snapshots, registration and configuration. Never force-stop, reset, or delete a VM. Resume with `boxery start NAME`; no implicit wake-on-SSH in the first release.

## What counts as idle

[`last_connected_at`](../cli.md) tells us when a new proxied SSH connection opened, not when work finished. A multiplexed connection can remain busy for hours, and a detached job can outlive it. Use the timestamp to narrow the report and avoid unnecessary guest probes, never as sufficient evidence to stop. A missing timestamp is unknown, not evidence of inactivity.

Require a full idle window in the current boot. Active sessions, forwards or other supported interactive connections, running jobs (including exited jobs with leftover processes), detached agent sessions, and ongoing guest work must block shutdown. Treat an unreachable guest, failed probe, untracked access path, or uncertainty about work as **keep running**. Probe status using the host's management path so the probe doesn't count as user activity. Never infer idle from low CPU, image age, or a VM's name.

Serialize the shutdown decision with the existing per-VM lifecycle lock. Recheck opt-in, boot identity, pool membership, and activity immediately before issuing stop. The lifecycle lock excludes concurrent Boxery mutations but doesn't exclude incoming connections or guest work. Before enabling automatic shutdown, coordinate with connection and job admission so a new connection or job either wins and cancels the stop, or gets an actionable retry response. Leave report-only mode available where this cannot be guaranteed.

## Acceptance checks

- Disabled by default; enabling does not stop a VM immediately; restarting the VM or receiving new activity resets the observation window.
- Dry run explains candidate, busy, and unknown decisions without stopping anything.
- An old SSH timestamp does not override a busy connection, a detached agent, or a job with leftover processes. Missing or failed probes leave the VM up.
- Concurrent connect, job start and pool enrollment cannot slip between the final check and shutdown. A pool VM is never stopped by this policy, whether free, leased or resetting.
- Shutdown preserves the VM's disk and snapshots; normal start restores access. Repeated sweeps and interrupted stops are safe, and a shutdown timeout never turns into a forced stop.
- Cover policy and race cases offline with the fake backend; verify real guest activity reporting and graceful shutdown on an opt-in libvirt smoke run before enabling automatic shutdown.

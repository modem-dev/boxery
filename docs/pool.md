# Shared pool & leases

← [Docs](README.md)

Several agents, laptops or CI jobs can share a set of VMs without stepping on each other. Pool VMs are handed out with **exclusive, expiring leases**. When a lease ends, the VM is reset to its clean image, and all work from that lease is gone, including its keys.

## Set up a pool (admin)

Create VMs as usual, set them up the way you want (repos, dependencies, logins), then add them to the pool:

```bash
boxery new pool-1 && boxery new pool-2
# …install whatever a fresh lease should start with…
boxery pool add pool-1
boxery pool add pool-2
boxery pool ls
```

`pool add` locks the VM so only lease holders can reach it, removes its grants, and saves the clean image that every reset returns to. On Lima this restarts the VM.

To take a VM out of the pool after its lease ends, run `boxery pool rm NAME`. It becomes a normal VM again. `--force` removes it even while it's leased.

## Lease a VM

From pi, which handles everything for you:

```bash
pi --vm pool                     # lease, renew while pi runs, release on exit
pi --vm pool --vm-ttl 3600
/vm pool                         # inside a running pi; /vm off releases
```

Agents use `vm_lease {"action":"acquire"}`. The lease is renewed while the session is active and released when it ends ([details](mcp.md#pool-leases)).

From the CLI or scripts:

```bash
read NAME LEASE < <(boxery lease acquire --ttl 1800 --wait 60)
boxery run "$NAME" make test           # runs in ~/project
boxery lease renew "$NAME"       # extend
boxery lease release "$NAME"     # give it back; the VM is reset
boxery lease ls                  # what you hold
```

`lease acquire` exits with status 4 if no VM frees up within `--wait`. If you abandon a lease, it expires at the end of its TTL.

Pool VMs can also run [GitHub Actions jobs](github-runners.md), one job per lease.

## Guarantees

- **Exclusive.** A pool VM accepts only the host's key and the current lease's key. Each lease gets a fresh ssh keypair, stored in `~/.boxery/leases/`.
- **Expiring.** Leases last 1 minute to 8 hours (default 30 min). The host resets expired leases every minute, so a sleeping laptop or a crashed agent never strands a VM.
- **Fenced.** Release or expiry resets the VM to its clean image, which also removes the lease key. Forking a leased VM doesn't carry the lease key over. A holder whose lease is gone is locked out, even with a connection that was already open.
- **A proxy token per lease.** It stops working when the lease ends, so the next holder's grants are safe.
- **Reboot-safe.** Leases are tied to the host's boot ID. After a host reboot, every lease is void and gets reset.
- **Crash-safe.** A failed acquire or reset never leaves a VM half-assigned. The VM is marked `broken` instead ([lifecycle](lifecycle.md)).

```
free ──acquire──▶ acquiring ──▶ leased ──release / expiry / reboot──▶ resetting ──▶ free
                                                                          └──fail──▶ broken
```

`pool ls` and `ls` show these states.

To recover a `broken` VM, fix it, then run `boxery pool rm NAME && boxery pool add NAME`.

Design notes: [ARCHITECTURE.md → Leases](../ARCHITECTURE.md#leases). Not built yet (gateway, `--keep`, profiles): [plan](plans/2026-11-01-profiles-and-lease-extensions.md).

# Backend support and capabilities

← [Docs](README.md)

```bash
boxery host backends --json          # what every backend supports
boxery host capabilities --json      # what works on the selected host
boxery host capabilities --check     # setup preflight: non-zero if something's missing
```

Agents use `vm_info {action:"capabilities"}`. None of these start a backend, contact a provider or change files.

## Platforms and validation

Platforms refer to the machine running **boxery-host**, not your laptop. A Mac controller can drive libvirt on a Linux host.

- **Supported** means it should work. **Tested** means that exact combination has been validated. An untested combination warns at setup, and an unsupported one fails before changing anything.
- libvirt is x64-only, because it downloads an amd64 image.
- `None` under conditional capabilities means everything is supported.

<!-- backend-metadata:start -->
| Backend | Stability | Supported boxery-host | Tested host / runtime | Compute | Conditional capabilities |
|---|---|---|---|---|---|
| libvirt | stable | linux/x64 | linux/x64 / kvm | host: kvm | None |
| lima | stable | linux/x64, linux/arm64, darwin/x64, darwin/arm64 | darwin/arm64 / vz | host: vz, qemu | None |
| cloud-hypervisor | experimental | linux/x64, linux/arm64 | linux/arm64 / kvm | host: kvm | resize: unsupported |
| exe | stable | linux/x64, linux/arm64, darwin/x64, darwin/arm64 | darwin/arm64 / exe.dev, linux/arm64 / exe.dev | remote: exe.dev | hostStats: unsupported |
| openshell | experimental | linux/x64, linux/arm64, darwin/x64, darwin/arm64 | linux/x64 / docker | gateway (local or remote): gateway, docker, podman, microvm, kubernetes | desktop: unsupported; diskSnapshots: unsupported; fork: unsupported; restore: unsupported; autoDelete: unsupported; resize: unsupported; pools: unsupported; leases: unsupported; guestSudo: unsupported; grants: unsupported; hostStats: unsupported |
| boat | experimental | linux/x64, linux/arm64, darwin/x64, darwin/arm64 | Not recorded | remote: boat.dev | desktop: conditional (Paid boat.dev saved-snapshot access); headless: unsupported; diskSnapshots: conditional (Paid boat.dev saved-snapshot access); fork: conditional (Paid boat.dev saved-snapshot access); restore: conditional (Paid boat.dev saved-snapshot access); pools: conditional (Paid boat.dev saved-snapshot access); leases: conditional (Paid boat.dev saved-snapshot access); hostStats: unsupported |
<!-- backend-metadata:end -->

For live-test coverage per backend, see the [backend implementation notes](../host/backends/README.md). For OpenShell's limits, see [OpenShell](openshell.md). On boat.dev, desktops, snapshots, forks and pools need a paid plan.

## Contract (schemaVersion 1)

`backends --json` returns `{schemaVersion, backends:[...]}`. Each declaration contains:

- `id`, `stability`, `supported` host OS/architecture pairs and `tested` host/runtime tuples.
- `runtime`: local/remote location, default, options, and optional per-runtime platform restrictions.
- `requirements`: ID, tool/device/manual kind, actionable description, `setup` flag, and optional host platform condition.
- `capabilities`: desktop and headless creation, diskSnapshots, fork, restore, resize, autoDelete,
  pools, leases, guestSudo, grants and hostStats. Each has a supported/conditional/unsupported
  `status`, prerequisite IDs in `requires`, and a `note` for limitations.

`capabilities --json` returns `{schemaVersion, backend, configuration, platform,
requirements, capabilities}`. `backend` is the same declaration; `configuration`
identifies this host and runtime, and `platform` separates supported and tested.
Requirements are met/missing/unknown/not-applicable. Evaluated capabilities have
available/unavailable/unknown `availability`, plus missing and unknown prerequisite IDs.

`availability` covers the feature only. Check `platform` and `requirements` too: a supported feature can still need a missing tool. Requirements that can't be checked locally (accounts, billing) stay `unknown`.

## Adding or changing a backend

Declare it in `backends/index.mjs`, marking features conditional where they depend on prerequisites. Record only combinations you've actually tested. The table above is generated from those declarations (`metadataTable()`), and a test keeps the two in sync.

A backend without a declaration (an out-of-tree `.sh` file) still runs: boxery-host
skips its preflight and operation checks, and `capabilities` reports it as undeclared.

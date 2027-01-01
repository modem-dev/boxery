# boxery docs

← [Back to the README](../README.md)

## Get started

- **[Install](install.md)**: set up a VM host (Linux/KVM or macOS/Lima) and connect your laptop.

## Connect an agent

- **[pi extension](pi-extension.md)**: `pi --vm demo`, `/vm` commands, fan-out across VMs.
- **[MCP server](mcp.md)**: Claude Code, Cursor, opencode, and other MCP clients.
- **[Pi Roam plugin](../pi-roam/README.md)**: your VMs in every Pi Roam session, and which session used each.
- **[CLI reference](cli.md)**: the `boxery` command on your laptop (everyday commands and [command families](cli.md#command-families)) and `boxery-host` on the host.

## Features

- **[Named hosts](hosts.md)**: multiple VM hosts through one controller and MCP server.
- **[Shapes](shapes.md)**: named VM sizes, with defaults you can override per host.
- **[Grants](grants.md)**: give a VM your ssh-agent, env vars, or files.
- **[Shared pool & leases](pool.md)**: several agents share a pool of VMs safely.
- **[GitHub Actions runners](github-runners.md)**: ephemeral self-hosted runners, one job per freshly reset pool VM.
- **[File transfers](copy.md)**: streaming `vm_copy`, destination semantics and cancellation.
- **[Checkout sync](sync.md)**: `vm_sync` pushes a local git checkout into a VM so its tree matches exactly.

## Reference

- **[Security model](security.md)**: what a VM can reach, the credential proxy, known limits.
- **[Backend support](backends.md)**: platforms, what's tested, and what each backend can do.
- **[OpenShell (experimental)](openshell.md)**: policy-enforced headless sandboxes.

## For contributors

- **[Contributing](../CONTRIBUTING.md)**: test layers and CI.
- **[Architecture](../ARCHITECTURE.md)**: design notes, roadmap, failure modes.
- **[Backend implementations](../host/backends/README.md)**: the backend contract, libvirt, Lima and hosted runtimes.
- **[Lifecycle recovery](lifecycle.md)**: locks, crash recovery and reconciliation.
- **[Host module boundaries](host-modules.md)**: which module owns what.
- **[Research](research/README.md)**: workload measurements against macOS and Docker.
- **[Brand assets](brand/README.md)**, **[visual style guide](brand/style.md)**, **[promo video](promo/README.md)**.

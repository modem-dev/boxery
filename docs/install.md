# Install

← [Docs](README.md)

boxery has two halves:

- **The VM host** runs the VMs, the LLM credential proxy and the lease reaper. It can be a Linux box with KVM (recommended), a Mac with Lima, or any machine with ssh driving VMs on exe.dev or boat.dev (experimental). It can also drive headless [OpenShell](openshell.md) sandboxes (experimental).
- **The controller** is the `boxery` CLI on your laptop (Node + ssh). The pi extension and the MCP server run the same code.

They can be the same machine.

## Choosing a backend

| VMs run on | The host runs on | Backend | Status |
|---|---|---|---|
| Your Mac | The same Mac | [`lima`](#macos-host-lima) | Stable |
| A physical Linux machine (KVM) | The same machine | [`libvirt`](#linux-host-libvirtkvm), [`cloud-hypervisor`](#linux-host-cloud-hypervisor-experimental) | libvirt: stable, fastest. Cloud Hypervisor: experimental |
| exe.dev (cloud) | Your local machine, or any remote machine with ssh (e.g. a VPS) | [`exe`](#exedev) | Stable. Needs an always-on host |
| boat.dev (cloud) | Your local machine, or any remote machine with ssh (e.g. a VPS) | [`boat`](#boatdev-experimental) | Experimental |
| OpenShell sandboxes (Linux) | Any machine that can reach an OpenShell gateway | [`openshell`](#policy-enforced-headless-sandboxes-openshell-experimental) | Experimental. Headless only: no desktop, snapshots, forks or pools |

- **To try it out**, use the machine you're on: Lima on a Mac, libvirt on a Linux desktop or laptop. Everything stays local.
- **For the fastest VMs**, use a physical Linux machine: a home server, an old desktop, or a dedicated server. A VPS works only if it offers nested virtualization (check for `/dev/kvm`), and most don't.
- **With no hardware of your own**, run the VMs on exe.dev or boat.dev. The host can stay on your local machine, but it keeps a tunnel open to each VM and agents lose their LLM while it sleeps, so for long-running work put it on an always-on machine such as a small VPS.
- **For locked-down headless work**, use OpenShell. Its policy limits what each sandbox can read and reach on the network, but there's no root, desktop, snapshots, forks or pool.

Agents see the same tools on every backend, except OpenShell, which has only the shell, file and job tools. One MCP server can [route across several hosts](hosts.md), and one machine can run [two backends side by side](#a-second-backend-on-the-same-machine).

## Setup

- [Linux host (libvirt/KVM)](#linux-host-libvirtkvm)
- [macOS host (Lima)](#macos-host-lima)
- [Linux host (Cloud Hypervisor, experimental)](#linux-host-cloud-hypervisor-experimental)
- [exe.dev](#exedev)
- [boat.dev (experimental)](#boatdev-experimental)
- [OpenShell (experimental)](#policy-enforced-headless-sandboxes-openshell-experimental)
- [Laptop / controller](#laptop--controller)
- [LLM providers for in-VM agents](#llm-providers-for-in-vm-agents)
- [Verify](#verify)
- [Upgrading](#upgrading)

## Linux host (libvirt/KVM)

**Requirements**

- KVM (`/dev/kvm` readable)
- libvirt on `qemu:///system`, with your user in the `libvirt` group, and its nwfilter driver (`virtnwfilterd`, or the monolithic `libvirtd`), which isolates guests
- `virt-install`, `qemu-img`, `cloud-localds` (from `cloud-image-utils`)
- `socat`, `nc`
- Node ≥ 22.13 (the lease store uses `node:sqlite`)
- systemd user services. Turn on linger so the proxy and reaper keep running after you log out:

```bash
sudo loginctl enable-linger "$USER"
```

**Install**

```bash
npm install -g boxery-vm            # or: git clone https://github.com/modem-dev/boxery.git && use ./host/boxery-host
boxery-host init                 # storage pool, proxy + vsock + reaper user services, ~/.local/bin symlinks
boxery-host build-base           # golden image: XFCE, VNC, Chrome, Firefox, Node 24, pi, opencode (~3 min)
```

`init` links `boxery-host` into `~/.local/bin`, where the controller expects it. The services use the Node on your `PATH` at `init` time, so re-run `boxery-host init` after switching Node versions.

**Guest network isolation.** Each VM reaches the internet and the host's DHCP and DNS, and nothing else: not the host's services, other VMs, your LAN, Tailscale or cloud metadata. The LLM proxy goes over vsock, so it isn't affected. See [security](security.md#what-a-vm-can-and-cant-reach).

If guests need a LAN service (a dev database, an internal registry), turn isolation off for this host and restart the VMs:

```bash
echo BOXERY_NET_ISOLATION=off >>~/.config/boxery/host.env
boxery stop NAME && boxery start NAME
```

`BOXERY_NET` must be a libvirt network on a private IPv4 range (the `default` network is `192.168.122.0/24`).

## Policy-enforced headless sandboxes (OpenShell, experimental)

Install and start OpenShell first, then:

```bash
boxery setup local --backend openshell
boxery --host restricted new demo --headless
```

Setup finds your gateway, builds the image, writes a starter policy and registers the host `restricted`. See [OpenShell](openshell.md).

## macOS host (Lima)

No Linux box? Run the host on your Mac and point the controller at `local`. The laptop and the host are then the same machine.

```bash
brew install lima jq node   # jq: the Lima backend reads limactl's JSON with it
npm install -g boxery-vm
boxery-host init --backend lima
boxery-host build-base
boxery setup local
```

Guests can reach only the LLM proxy on your Mac's loopback, not Ollama, databases or other local services. Services on the Mac's LAN or Tailscale address are still reachable ([known limits](security.md#known-limits)).

Apple Silicon notes:

- The guest is arm64, so `vm_browser` uses Playwright's Chromium instead of Google Chrome. Google ships no Linux arm64 build.
- Lima's default `vz` VM type is fast, but it can't snapshot. Set `BOXERY_LIMA_VMTYPE=qemu` (before `init`) if you need `snap` and `revert`, or if you want to use the [shared pool](pool.md).

## Linux host (Cloud Hypervisor, experimental)

An alternative to libvirt with no libvirtd. Each VM gets its own routed TAP device, isolated with nftables. It needs Cloud Hypervisor, a firmware file, nftables and passwordless sudo for network setup ([details](../host/backends/README.md#cloud-hypervisor-experimental)).

```bash
sudo setcap cap_net_admin+ep "$(command -v cloud-hypervisor)"
./host/boxery-host init --backend cloud-hypervisor
./host/boxery-host build-base
```

## exe.dev

No KVM needed: the VMs run on [exe.dev](https://exe.dev), and the host runs on any Linux box or Mac with ssh. First make sure `ssh exe.dev whoami` works. If it says "Please complete registration", run `ssh exe.dev` and enter your account email.

```bash
ssh exe.dev whoami
npm install -g boxery-vm
boxery-host init --backend exe       # BOXERY_EXE_KEY=~/.ssh/id_exe to use a dedicated key
boxery-host build-base               # ~3 min on an exeuntu VM, then kept paused as the base
boxery setup local                   # or: boxery setup you@this-host
```

VMs can be as large as your exe.dev plan allows, and `stop` pauses them. Set `BOXERY_EXE_MAX_CPUS` and `BOXERY_EXE_MAX_MEM` to cap them ([details](../host/backends/README.md#exe)).

**Keep the host awake.** The host holds an ssh tunnel to each VM, and that tunnel is the agents' only route to their LLM. If the host sleeps, agents stall mid-task until it's back. Put the host on something always on, such as a home server, a small VPS or a desktop, and use your laptop only as a controller (`boxery setup you@that-host`). On Linux, enable linger. `init` warns if the host has a battery.

**exe.dev integrations bypass grants.** exe.dev's own [integrations](https://exe.dev/docs/integrations) (`llm`, GitHub, S3, …) give VMs credentials outside boxery's control. New accounts attach `llm` to every VM. boxery warns about each one. To keep agents to boxery's grants, detach them:

```bash
ssh exe.dev integrations detach llm auto:all   # affects your other exe.dev VMs too
```

To silence the warning for ones you want, list them in `BOXERY_EXE_ALLOW_INTEGRATIONS=NAME,…`.

`boxery ls` shows `tunnel connecting` or `tunnel down` for a VM whose tunnel isn't up. `boxery-host start NAME` brings a down tunnel back.

## boat.dev (experimental)

The VMs run as [boat.dev](https://boat.dev) sandboxes, and the host runs on any machine with ssh. You need a **paid** plan, because boxery's images are boat saved snapshots. Create an API key in the boat dashboard.

```bash
npm install -g boxery-vm
BOAT_API_KEY=boat_… boxery-host init --backend boat   # saves the key in ~/.local/share/boxery/boat/api-key (0600)
boxery-host build-base                                # a builder sandbox, saved as the base, then deleted
boxery setup local                                    # or: boxery setup you@this-host
```

A VM gets the smallest boat type that fits its shape: `small` (2 vCPU, 4 GB), `default` (4, 8) or `large` (8, 16). Stopped VMs keep their disk for 14 days. As with exe.dev, keep the host awake. See [details](../host/backends/README.md#boat-experimental).

### A second backend on the same machine

To add exe.dev or boat.dev next to an existing host, add it as a second profile:

```bash
boxery host add exe local --backend exe     # or: you@my-host
boxery --host exe build-base
boxery --host exe new demo
```

See [several backends on one machine](hosts.md#several-backends-on-one-machine).

## Laptop / controller

Needs Node ≥ 22.13, ssh and a browser (and bash, which macOS and Linux have).

```bash
npm install -g boxery-vm            # or: git clone + ln -s ~/boxery/controller/boxery onto your PATH
boxery setup you@my-host                                    # or: boxery setup local
```

Your laptop must already be able to `ssh you@my-host` ([Tailscale](https://tailscale.com) makes that easy from anywhere). `setup` checks ssh, adds your key to new VMs, and registers the host as `my-host` (or `--name`). Your first host becomes the default. See [named hosts](hosts.md) to add more.

**Optional: plain `ssh` to VMs.** `setup` prints an `Include` line for your default host; add it to the **top** of `~/.ssh/config`. For a host named `local`:

```
Include ~/.boxery/profiles/local/ssh_config
```

After that, `ssh demo.boxery`, VS Code / Cursor Remote-SSH and Zed remote all work.

Next: hook up an agent with the [pi extension](pi-extension.md) or the [MCP server](mcp.md).

## LLM providers for in-VM agents

Only needed if you run agents **inside** VMs (`boxery attach`, `boxery prompt`). pi and opencode come preinstalled and talk to the host's [credential proxy](security.md#credential-proxy), so real keys never enter a VM. Give a VM a provider with `boxery grant demo llm:chatgpt` ([grants](grants.md)).

| Provider | Set up on the host | Grant to a VM |
|---|---|---|
| ChatGPT / Codex | Run `pi` on the host once and `/login`. The proxy reuses `~/.pi/agent/auth.json` and refreshes it. | `llm:chatgpt` |
| OpenAI, Anthropic API | Put `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` in `~/.config/boxery/proxy.env`. Add `OPENAI_ORG_ID` / `OPENAI_PROJECT_ID` there if needed | `llm:openai`, `llm:anthropic` |
| Ollama | Auto-detected on `127.0.0.1:11434` | `llm:ollama` |

## Verify

```bash
boxery new demo          # ~13 s
boxery run demo uname -a
boxery desktop demo      # opens the XFCE desktop in your browser
boxery rm demo
```

To check everything at once, run `./e2e.sh` from the controller. It covers create, in-VM agents, proxy, desktop, extension, grants, leases, snapshots and rm.

## Upgrading

```bash
boxery version                 # warns when the host is behind the controller
boxery host upgrade --check    # what would change
boxery host upgrade            # or: boxery --host hornet host upgrade
```

On the host itself, run `boxery-host upgrade`. It updates a git checkout (`git pull --ff-only`) or a global npm install in place, then re-runs `init` for every profile that uses it. `--ref REF` pins a version.

The upgrade is safe to run with VMs in use:

- It waits up to `--wait` seconds (default 600) for VM operations in flight, and exits with code 75, changing nothing, if they don't finish.
- It saves each profile's state to `$BOXERY_CONF/pre-upgrade/` first.
- If the post-upgrade health checks fail, it rolls back the code and the state.

Upgrading the host doesn't update software inside VMs. `boxery ls` marks old VMs `outdated`, and `boxery patch NAME` (or `--all`) updates them ([details](cli.md#lifecycle)).

Agents can see version skew (`vm_info {action:"version"}`), but only you can upgrade.

### Older installs

- **Before `upgrade` existed:** update once by hand on the host (`git pull --ff-only` or `npm update -g boxery-vm`), then `boxery-host init` for each profile.
- **Network isolation (libvirt):** VMs made before it shipped get it at their next cold start (`boxery stop NAME && boxery start NAME`). Lima VMs running during the upgrade need the same restart to be sandboxed.
- **Downgrading:** boxery refuses to open a lease store newer than itself, so `--ref` to an older release fails its checks and rolls back. Going back to 0.8 or earlier isn't supported.

<details>
<summary>Rolling back by hand</summary>

The pre-upgrade copy stays until the next upgrade. It has [auto-delete](cli.md#auto-delete) off for every VM, so an old copy can't delete anything; turn it on again after going back. If the new version breaks in a way the checks missed, do this for each profile, with no boxery command running:

```bash
systemctl --user stop boxery-proxy boxery-reaper.timer    # macOS: launchctl bootout gui/$(id -u)/dev.boxery-proxy (and dev.boxery-reaper)
# reinstall the previous version: git checkout <old commit>, or npm install -g boxery-vm@<old version>
cd ~/.config/boxery                                        # or the profile's BOXERY_CONF
rm -f leases.db-wal leases.db-shm && cp pre-upgrade/leases.db leases.db
cp pre-upgrade/tokens.json . && for d in edge vm-shapes vm-kind vm-os; do rm -rf "$d"; [ ! -d "pre-upgrade/$d" ] || cp -R "pre-upgrade/$d" .; done
boxery-host init                                           # restarts the services
```

Anything recorded since the upgrade is lost: leases, new VMs' tokens and sizes, and edge grants.
</details>

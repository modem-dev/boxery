# Named controller hosts

← [Docs](README.md)

One controller (CLI, pi or MCP server) can drive VMs on several hosts. Each host has a name, and one is the default. A VM is identified by host and name, so `demo` on two hosts is two different VMs.

This is routing only: there's no scheduling, migration or credential sharing between hosts.

## CLI

```bash
boxery setup local                                       # register this machine as "local"
boxery setup you@hornet --host-bin '~/.local/bin/boxery-host'
boxery setup you@10.0.0.5 --name lab                     # name it yourself when DEST has no good one

boxery host ls                       # every host, with its default marker and backend
boxery host use hornet               # change the default
boxery host rm hornet                # forget it (doesn't touch its VMs)

boxery ls                            # VMs on every host, one section each
boxery --host hornet new demo        # --host goes before the command
boxery ssh demo@hornet               # shorthand for --host hornet ssh demo
```

- `setup DEST` names the host after DEST (`local`, or `hornet` from `you@hornet.example.com`). Run it again to change a host's key, executable or destination.
- `host add NAME DEST` does the same with an explicit name, and never overwrites an existing host.
- The first host you register becomes the default. Later ones don't change it.
- Names match `[a-z][a-z0-9-]{0,30}`. An unknown name is an error. Nothing falls back to another host.

`boxery --host NAME host ACTION` runs `build-base`, `upgrade`, `proxy-log`, `backend`, `backends`, `capabilities` or `stats` on that host. The registry actions (`add`, `ls`, `show`, `use`, `rm`) don't take `--host`.

### Several backends on one machine

One machine can run more than one backend, such as Lima and exe.dev on a Mac. Each one is a separate **host profile** with its own VMs, proxy port, services and lease store.

```bash
boxery host add exe local --backend exe                 # exe.dev beside Lima on this Mac
boxery --host exe host build-base                       # once, for desktop VMs
boxery host add hornet-boat you@hornet --backend boat   # on a remote host
boxery host add exe2 local --profile exe                # a second name for an existing profile
```

`--backend B` creates the profile on DEST (in `~/.config/boxery-NAME`, on the first free port from 8089) and registers it. It's safe to re-run after a failed check.

Backend secrets like `BOAT_API_KEY` are passed through only for `local`. For a remote host, create the profile there first:

```bash
ssh you@hornet 'BOAT_API_KEY=boat_… boxery-host --profile boat init --backend boat'
boxery host add hornet-boat you@hornet --profile boat
```

Two profiles of the same backend need separate namespaces (`BOXERY_LIMA_PREFIX`, or `BOXERY_EXE_DIR` and `BOXERY_EXE_PORT_BASE`). Otherwise `init` refuses. On the host, `boxery-host profiles` lists them and `boxery-host upgrade` upgrades them all.

## Where each host runs

`boxery host ls` (also `--json` and `vm_info {action:"hosts"}`) reads local files only and doesn't contact any host.

```text
NAME	DEFAULT	CONFIG_DIR	DESTINATION	BACKEND	SAME_AS
exe		/home/you/.boxery/profiles/exe	local	exe	-
hornet		/home/you/.boxery/profiles/hornet	you@hornet	libvirt	-
local	*	/home/you/.boxery/profiles/local	local	lima	-
```

| Column | Means |
|---|---|
| DESTINATION | `local` (the machine running the controller) or an ssh destination |
| BACKEND | What setup recorded. `boxery --host NAME backend` asks the host and refreshes it. `-` if never recorded |
| SAME_AS | Other names for the same host profile. They share VMs, and `ls` lists them once |

## How busy a host is

```bash
boxery host stats                  # every host: ok or busy, with the numbers
boxery --host hornet host stats    # one host
```

```text
status: busy (CPU is 97% used)
cpu:    97% of 16 CPUs used; load 15.2 11.8 6.4
memory: 21.4 of 62.7 GiB available
disk:   412.1 of 930.5 GiB free (/var/lib/libvirt/images/boxery)
```

Agents use `vm_info {action:"host_stats"}` to decide how much to run at once, or which host to use. The status is advice: boxery doesn't refuse work on a busy host.

A host is `busy` when any of these is true:

- CPU is at least 90% used, or the 1-minute load is at least the number of CPUs.
- Less than 10% of memory is available.
- Less than 10 GiB is free where VM disks are stored.

exe.dev, boat.dev and OpenShell hosts report `unknown`, because their VMs run on other machines. A reading takes about half a second, and nothing runs on the host between readings.

## Which host a command uses

| Front end | Order |
|---|---|
| CLI | `--host NAME`, then the default. No default means an error |
| MCP | the tool's `host`, then the session's host, then `--host` at startup, then the default |
| pi | `--vm-host NAME`, then the default, fixed for the session. `/vm host NAME` switches ([pi extension](pi-extension.md#hosts)) |

Changing the default doesn't move running MCP or pi sessions. Restart them when you retire a host.

## MCP tools

Every `vm_*` tool takes an optional `host`:

```json
{"host":"hornet","vm":"demo","command":"hostname"}
```

| `vm_manage` action | Does |
|---|---|
| `host` | Switch this session's host. This clears the current VM |
| `host_add` | Same as `boxery host add`, with optional `backend`, `profile`, `buildBase:true`. Doesn't switch to the new host |
| `host_rm` | Same as `boxery host rm` |
| `build-base` | Build the host's desktop base image |

`host_add` runs non-interactively with your default ssh key, so the host must already accept ssh without a prompt. Agents can't change the CLI default, upgrade hosts or add credentials. `vm_grant` can *ask* you for a grant ([Agents can ask](grants.md#agents-can-ask)).

### Copy locations and “local”

`vm_copy` endpoints can name a host: `HOST/VM:/path`. `local:` always means **the machine running the MCP server**, not the VM host. See [file transfers](copy.md#locations).

```json
{"from":"laptop/demo:build/output","to":"hornet/demo:incoming"}
{"from":"hornet/demo:logs.txt","to":"local:./logs.txt"}
```

A relative path with `/` before the colon is read as `HOST/VM:`. Use an absolute path for a literal filename like that.

## Removal safety and leases

`host rm` only forgets the name. The profile, grants and the host's VMs stay. It refuses to remove the default host. Run `host use` first. To delete VMs, run `boxery --host NAME rm VM` before removing the host.

Leases, grants and pool commands are per host: `boxery --host hornet acquire` leases from hornet's pool. Registering a host gives you no lease and no access to VMs already on it.

## Details

<details>
<summary>How setup picks an ssh key</summary>

Without `--key`, setup uses the first that exists: `~/.ssh/id_ed25519.pub`, `id_ecdsa.pub`, `id_rsa.pub`, then the key another registered host already uses, then any other `~/.ssh/id_*.pub` with its private key beside it. It skips certificates and DSA keys and prints the one it picked. Re-running setup keeps the key the host's VMs already trust.
</details>

<details>
<summary>Importing an existing profile directory</summary>

```bash
boxery host add laptop --config-dir "$HOME/.boxery-laptop"
```

Import only records the path. It runs no setup, copies no credentials and moves no grants. `config` and `ssh_config` must already exist. `config` is shell code that boxery runs, so only import directories you trust.

For plain `ssh`, use `ssh -F "$(boxery host show NAME)/ssh_config" demo.boxery`. Don't put several profiles' `Include`s in your global ssh config, because their VM aliases collide.
</details>

<details>
<summary>Registry layout</summary>

```text
$BOXERY_HOME/                       # default ~/.boxery
  host-registry/NAME                # one line: the profile directory
  default-host                      # one line: the default NAME (absent = none)
  profiles/NAME/                    # config, ssh_config, grants/, leases/
```

Registry files are one-line data files, not symlinks. Writes take `host-registry/.lock`. If a writer was killed, check that none is running before you delete a stale lock. Long paths can exceed OpenSSH's control-socket limit. If they do, use a shorter `BOXERY_HOME`.
</details>

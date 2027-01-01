# CLI reference

← [Docs](README.md)

- [`boxery`](#boxery-your-laptop) runs on your laptop (Node ≥ 22.13 and ssh).
- [`boxery-host`](#boxery-host-the-vm-host) runs on the VM host. You'll rarely call it directly.
- [JSON output](#json-output): every listing command takes `--json`.

## `boxery` (your laptop)

`boxery help` lists everyday commands, and `boxery help --all` lists everything. `boxery COMMAND --help` shows one command's options. Help works before `setup` and never contacts a host.

**Exit status:** `0` for success, `1` for a failure, `2` for a usage error. Commands that run something in the VM (`run`, `ssh`, `attach`, `job wait`) exit with that command's status.

See also: [command families](#command-families), [all commands](#all-commands).

### Command families

Everyday commands are top level: `new`, `ls`, `start`, `stop`, `rm`, `resize`, `fork`, `patch`, `ssh`, `run`, `cp`, `sync`, `desktop`, `forward`, `setup`, `attach` and `prompt`. Everything else is grouped:

| Family | For | Actions (older spelling) |
|---|---|---|
| `host` | named hosts and host maintenance | `add`, `ls`, `show`, `use`, `rm`; `build-base`, `upgrade` (`upgrade-host`), `proxy-log`, `backend`, `backends`, `capabilities`, `stats` (`host-stats`) |
| `snapshot` | saved disk states | `create` (`snap`), `ls` (`snaps`), `restore` (`revert`), `rm` (`snap-rm`), `images` |
| `agent` | coding-agent sessions | `attach`, `prompt`, `ls` (`sessions`) |
| `job` | background commands | `ls` (`jobs`), `logs`, `wait`, `kill`. Start one with `run --bg` |
| `access` | what a VM may use from your machine | `grant`, `revoke`, `ls` (`grants NAME`), `apply` |
| `lease` | borrowing a pool VM | `acquire`, `renew`, `release`, `ls` (`leases`) |
| `pool` | managing leasable VMs (admin) | `add`, `rm`, `ls` |
| `runners` | GitHub Actions runners | `once`, `status`, `start`, `stop`, `config`, `token` |

The older spellings still work and behave identically. Words after the VM name in `run`, `ssh` and `agent prompt` go to the VM, `--help` included.

### Named hosts

```bash
boxery host add hornet you@hornet
boxery host add exe local --backend exe     # a second backend on this machine
boxery host ls [--json]
boxery host use hornet                      # change the default
boxery --host hornet ls                     # one host
boxery host rm hornet                       # forget it (VMs stay)
```

Without `--host`, `ls` lists every host's VMs in sections, default first. An unreachable host shows an error, and the rest are still listed. Read-only commands work the same way (`lease ls`, `pool ls`, `version`, `shapes`, `host capabilities`, `host stats`, `runners status`). `--json` always means one host. See [named hosts](hosts.md).

**Finding unused VMs:** `ls` shows when each VM was last connected to (`CONNECTED`) and [who made it](#who-made-a-vm) (`CREATED BY`, e.g. `ben@mac via claude-code (login bug)`).

### Backend discovery

```bash
boxery host backends [--json]                 # what each backend supports
boxery host capabilities [--json | --check]   # what works on each host
```

Agents use `vm_info {action:"capabilities"}`. See [backends](backends.md).

### Lifecycle

```bash
boxery setup you@my-host                     # or: setup local   [--name NAME] [--key ~/.ssh/id_ed25519.pub]
boxery new demo                              # ~13 s   [--shape large] [--cpus N --mem MiB --disk GiB] [--grant SPEC]…
boxery new ci-1 --headless                   # no desktop, no build-base needed: ~50 s on Lima
boxery host build-base                       # the host's desktop base image (once, ~3 min)
boxery shapes [--json]                       # VM sizes (* = default); see Shapes
boxery ls [--json] [--refresh] [--running]   # VMs on every host
boxery patch demo | --all [--wait S]         # update a VM's guest software
boxery start demo | stop demo
boxery resize demo --cpus 8 --mem 16384      # [--disk GiB]; restarts a running VM
boxery rm demo                               # also revokes its proxy token
boxery auto-delete demo [DAYS|off]           # delete it once it has been stopped this long (default 7)
boxery pin demo [--from-guest]               # re-pin demo's ssh host key
```

**Headless VMs** (`new --headless`) have a shell, git, build tools, node 24, pi and opencode, but no desktop, browser or computer use. They boot the stock Ubuntu image and install tools on first boot, so the host needs no `build-base`, but creation takes about 50 s. Snapshots and forks of a headless VM stay headless. Add the GitHub Actions runner with `--layers github-runner` ([runners](github-runners.md)).

**Host keys:** if ssh fails with "Host key verification failed", run `boxery pin NAME` ([security](security.md#vm-host-keys)).

**Outdated guest software.** Nothing updates a VM's kernel or packages after it's built, apart from unattended-upgrades. `ls` marks a VM `outdated` when:

- the host has been upgraded since the VM was built (its image layers changed),
- it was built more than 30 days ago (change this with `BOXERY_STALE_DAYS` in `host.env`), or
- it's waiting for a reboot.

`ls` reads the host's cached record, and `ls --refresh` re-reads running VMs. `unknown` means no record yet.

`boxery patch NAME` updates a running VM in place. It runs `apt-get full-upgrade`, reinstalls node, pi, opencode and Playwright, and reboots if needed (which ends tmux sessions). It takes a few minutes and logs to `/var/log/boxery-patch.log` in the VM. `--all` patches every running VM.

- A pool VM must be free: `patch` waits up to `--wait S` for its lease to end. It then re-captures the clean image.
- Snapshots and images aren't patched. VMs made from them start outdated.
- To make new desktop VMs current, rebuild the base (`boxery build-base`).

**After a host reboot,** libvirt starts the VMs that were on and leaves the ones you stopped off. On Lima and cloud-hypervisor, start them yourself.

**Resize** takes `--cpus`, `--mem` (MiB) and `--disk` (GiB). A running VM restarts, which ends its tmux sessions. Disks only grow.

### Who made a VM

`boxery ls` shows who made each VM. When an agent did, it also names the agent and the session, so you can go back to it:

| Made through | Recorded by itself |
|---|---|
| `boxery new` in the shell of pi, Claude Code or Codex | the agent and its session |
| The [pi extension](pi-extension.md) | `pi` and its session |
| The [MCP server](mcp.md) | the client's name |
| An agent in [Pi Roam](../pi-roam/README.md), with the plugin | `pi-roam` and its session |
| Your own terminal | only `user@machine` |

Say it yourself with `--agent`, `--session` and `--label` on `new` and `fork`, or in `BOXERY_AGENT`, `BOXERY_SESSION` and `BOXERY_LABEL`. For a VM that exists:

```bash
boxery set-agent demo --agent pi --session 0199c0de-1a2b-7c3d-8e4f-5a6b7c8d9ea0
boxery set-agent demo --label "login bug"    # any time; "" removes it
```

An agent or session that is recorded already changes only with `--replace`. When the VM was made and by which `user@machine` never changes. Everyone who can list the host's VMs sees all of this, so boxery never sends a session's title.

When one agent runs another, boxery can't tell which of them made the VM and records only `user@machine`. The same goes for `ssh HOST boxery new …`, where the agent's variables don't follow.

### Auto-delete

VMs are kept until you remove them. For a throwaway one, turn on auto-delete:

```bash
boxery new try-1 --auto-delete               # deleted once it has been stopped for 7 days
boxery auto-delete demo 2                    # an existing VM, after 2 days
boxery auto-delete demo off                  # keep it after all
```

Only time spent stopped counts, so a running VM is never deleted. Using it (start, resize, snapshot, fork, …) starts the time over, and time while the host is off doesn't count. `boxery ls` shows when each VM is due.

Deleting a VM removes its whole disk, including git work you haven't pushed. A VM with snapshots is kept; its time starts over when you remove one. Forks don't get auto-delete, and adding a VM to the pool turns it off. OpenShell doesn't support it.

### Snapshots and forks

```bash
boxery fork demo try-a try-b                 # copy demo into 2 new VMs, ~15–25 s   [--grants] [--shape S]
boxery snapshot create demo before-refactor  # ~1 s on libvirt; Lima restarts a running VM
boxery snapshot ls demo [--json]
boxery snapshot restore demo before-refactor # same name, address and token
boxery new demo2 --from demo@before-refactor # a new VM from a snapshot
boxery snapshot rm demo before-refactor
boxery snapshot images [--json]              # snapshots on every host
```

A **fork** is an independent copy of a VM's disk (files, packages, git state) with its own identity, keys and proxy token. Running processes aren't copied. A fork keeps the source's size unless you pass `--shape`. Grants are copied only with `--grants`, which asks you again for each fork.

**Snapshots** save the disk only, never memory, so pushed grant secrets aren't captured. `rm` removes a VM's snapshots too.

Capturing a running VM is live on libvirt (~1 s) and exe.dev (~12 s). **Lima stops and restarts the VM** (~10 s), which ends its processes, tmux sessions and jobs. See [backends](../host/backends/README.md#images-one-primitive-for-snapshots-forks-and-pool-resets).

### Shell and in-VM agents

```bash
boxery ssh demo [cmd…]                       # interactive shell (or: ssh demo.boxery)
boxery ssh demo@lab                          # a VM on host "lab"
boxery run demo git log --oneline -5         # exact argv, like docker exec; runs in ~/project
boxery run demo --cwd app pnpm test          # in ~/project/app
boxery run demo bash -c 'make test 2>&1 | tail'   # shell syntax needs bash -c
boxery attach demo                           # pi in tmux. Ctrl-b d detaches; it keeps running
boxery attach demo opencode                  # or: shell
boxery prompt demo "fix the failing tests and commit"   # headless pi task, as a background job
boxery agent ls demo [--json]                # tmux sessions
```

**`run` passes arguments exactly**, like `docker exec`. Nothing is re-parsed in the VM, so pipes, `&&`, `~` and `$VAR` need `bash -c '…'`. `run` warns when it spots a `~` or `$VAR` that won't expand. Commands start in `~/project`, and the exit code is the command's.

**`prompt`** runs `pi -p TASK` as a [background job](#background-command-jobs) and prints its id. pi needs an `llm:` grant. If the VM has none, `prompt` prints the `boxery grant` command instead. **`attach`** needs a terminal.

When ssh can't connect, boxery says why: `no such vm`, the VM isn't running, or you don't hold its lease.

### Files

```bash
boxery cp ./repo.bundle demo:                # here → VM (~/project/repo.bundle)
boxery cp demo:dist ./dist                   # VM → here
boxery cp demo:out.zip hornet/worker:in.zip  # VM → VM, across hosts
boxery sync demo [--from DIR] [--to PATH]    # push a git checkout so the VM's tree matches
```

`cp` runs the same code as `vm_copy` ([file transfers](copy.md)). The one difference is that a bare path is local, as with `scp`. `sync` runs the same code as `vm_sync` ([sync](sync.md)).

### Background command jobs

For long commands like test suites and builds. A job keeps running if your connection drops or your laptop sleeps, and its exit code is kept.

```bash
job=$(boxery run --bg demo --cwd app pnpm test)   # prints the job ID
boxery job ls demo [--json]                       # state, exit code, start time, command
boxery job logs demo "$job" [-f] [--strip-ansi] [--lines 200] [--bytes N]
boxery job wait demo "$job" [--timeout S] [--json]   # exits with the command's status
boxery job kill demo "$job" [--grace S] [--json]     # SIGTERM the process group, SIGKILL after S s (default 5)
boxery job ls demo --prune [--older-than 7d]      # delete finished jobs and logs
```

| State | Means |
|---|---|
| `running` | Still going |
| `exited` | Finished, with any exit code. `exited+` means it left processes running, which `kill` stops |
| `lost` | Stopped without an exit code (the VM restarted, or it was killed outside boxery) |

- **`wait`** exits with the job's code, `124` on timeout (the job keeps going), or `125` if the job is lost. Because a job can use those codes too, scripts should use `--json`.
- **Jobs don't get your ssh agent,** because it ends with your connection. Use a `github` [grant](grants.md) for git.
- **Logs** live in `~/.boxery/jobs/` in the VM until pruned, and are copied by forks. They may contain secrets the command printed.

Agents use the same jobs through `vm_jobs` ([MCP](mcp.md#background-jobs)).

### Desktop and ports

```bash
boxery desktop demo                          # XFCE desktop in your browser (noVNC over ssh)
boxery forward demo 3000                     # localhost:3000 → the VM's port 3000   [LOCAL_PORT]
```

`desktop` opens a tunnel and a browser tab (`--no-open` prints the URL instead). Each run sets a new VNC password and passes it in the URL fragment, so it never reaches a server log. It does stay in your browser history until the next `desktop`.

VMs from a base built before VNC passwords have none, and `desktop` warns you about them. Rebuild the base and recreate them ([security](security.md#known-limits)).

**Editors:** with the `Include` line from `setup` in `~/.ssh/config` ([install](install.md#laptop--controller)), connect VS Code, Cursor or Zed over Remote-SSH to `demo.boxery`.

### Moving code in and out of a VM

Usually the agent clones inside the VM (with a [`github` grant](grants.md) for private repos). To push your local checkout, uncommitted work included, use `boxery sync` ([sync](sync.md)). To fetch the VM agent's commits back without touching your working tree:

```bash
git fetch demo.boxery:project/modem 'refs/heads/*:refs/remotes/demo/*'
git log demo/main
```

### Grants

```bash
boxery access grant demo llm:PROVIDER | http:HOST --cmd CMD | github | ssh-agent | env:VAR [--cmd CMD] | file:LOCAL[=REMOTE]
boxery access revoke demo SPEC… | all
boxery access ls demo [--json]               # what's granted, without fetching values
boxery access apply demo [--quiet]           # push grants to the VM again
```

Adding access asks you on the terminal and defaults to No. Piping `yes` doesn't work. See [grants](grants.md), including [headless automation](grants.md#headless-automation).

### Shared pool

```bash
boxery lease acquire [--ttl S] [--wait S]    # prints "NAME LEASE_ID"
boxery lease renew NAME [--ttl S]
boxery lease release NAME                    # the VM is reset to its clean snapshot
boxery lease ls [--json]                     # your leases
boxery pool add|rm|ls                        # admin: which VMs can be leased
boxery runners once [--repo O/R | --org ORG] # one GitHub Actions job on a fresh pool VM
boxery runners status|start|stop|config|token   # admin: the always-on runner service
```

See [shared pool](pool.md) and [GitHub Actions runners](github-runners.md).

### Misc

```bash
boxery host proxy-log [N]                    # which VM called which LLM provider
boxery version [--json]                      # controller and host versions
boxery host backend                          # the host's VM backend
boxery host upgrade [--check] [--ref REF]    # update boxery on the host (see Install → Upgrading)
```

### Terminal status

Long commands report progress to terminals that support the [Program Status Protocol](https://www.superlogical.com/rex/docs/build/program-status) (OSC 7501), such as Rex. The terminal shows a spinner, then done or failed, so you can start `build-base` and switch tabs. Other terminals ignore it.

- **Commands that report:** `run`, `job wait`, `new`, `fork`, `start`, `stop`, `resize`, `patch`, `snapshot create/restore`, `build-base`, `cp`, `host upgrade`, `pool add`, `runners once`, `job logs -f` and `lease acquire --wait`.
- **Grant prompts** report as `blocked`, waiting on you.
- **Only on a real terminal,** written to stderr. Pipes and agents never see it.
- **`BOXERY_STATUS=0`** turns it off.

### All commands

Generated from the help `boxery help --all` shows (`controller/cli.mjs`); edit it there, then `npm run docs:cli`. `--host NAME` before any command runs it on another host. The last table lists the older spellings, each with the family action it is the same as.

<!-- BEGIN generated: boxery commands (npm run docs:cli) -->

**Getting started**

| Command | What it does |
|---|---|
| `boxery setup user@host\|local [--name NAME] [--key K.pub] [--host-bin PATH] [--profile P [--backend B]]`<br>`boxery setup local --backend openshell [OPTIONS]` | Configure a VM host (local = this machine), register your ssh key [→](install.md) |
| `boxery help [--all \| COMMAND [ACTION]]` | Show help for boxery, a command or a family action |

**VMs**

| Command | What it does |
|---|---|
| `boxery ls [--json] [--refresh] [--running]` | List VMs: every host's, a section each (--host NAME: one) (also: `list`) [→](#lifecycle) |
| `boxery new NAME [--shape S] [--cpus N --mem MiB --disk GiB] [--headless [--layers L,...]] [--auto-delete] [--grant SPEC]... [--agent-forward] [--agent NAME] [--session ID] [--label TEXT]`<br>`boxery new NAME --from VM@SNAP` | Create a VM [→](#lifecycle) |
| `boxery start NAME` | Start a stopped VM (pins its ssh host key where it can) |
| `boxery stop NAME` | Stop a VM |
| `boxery rm NAME` | Destroy a VM and its snapshots (revokes its LLM token) |
| `boxery auto-delete NAME [DAYS\|off]` | Delete a VM once it has been stopped for DAYS (default 7) [→](#auto-delete) |
| `boxery set-agent NAME [--agent NAME] [--session ID] [--label TEXT] [--replace]` | Say which agent and session made a VM, or label it [→](#who-made-a-vm) |
| `boxery resize NAME [--cpus N] [--mem MiB] [--disk GiB]` | Change a VM's size (restarts it if running; disk only grows) [→](#lifecycle) |
| `boxery fork SRC DST... [--grants] [--shape S] [--cpus N --mem MiB --disk GiB] [--agent NAME] [--session ID] [--label TEXT]` | Copy a VM (running or not) into new VMs, ~10 s [→](#snapshots-and-forks) |
| `boxery patch NAME\|--all [--wait S]` | Update a VM's guest software to the host's image layers [→](#lifecycle) |

**Work in a VM**

| Command | What it does |
|---|---|
| `boxery ssh NAME[@HOST] [CMD...]` | Shell into a VM (also: ssh NAME.boxery) |
| `boxery run [--bg] NAME [--cwd DIR] [--] CMD [ARG...]` | Run a command in ~/project, args as given (like docker exec) [→](#shell-and-in-vm-agents) |
| `boxery cp FROM TO` | Copy files and directories to, from and between VMs [→](copy.md) |
| `boxery sync NAME [--from DIR] [--to PATH] [--json]` | Push a local git checkout into a VM, so its tree matches exactly [→](sync.md) |
| `boxery desktop NAME [--no-open]` | Open a VM's desktop in your browser (noVNC over ssh) [→](#desktop-and-ports) |
| `boxery forward NAME PORT [LOCAL_PORT]` | Forward a VM port to localhost |
| `boxery attach NAME [pi\|opencode\|shell] [SESSION]` | Attach to an agent in a persistent tmux session (= agent attach) |
| `boxery prompt NAME "TASK"` | Start a headless pi task as a background job (= agent prompt) |

**Command families (boxery FAMILY --help)**

| Command | What it does |
|---|---|
| `boxery host add NAME DEST [--key K.pub] [--host-bin PATH] [--backend B \| --profile P]`<br>`boxery host add NAME --config-dir DIR`<br>`boxery host ls [--json]`<br>`boxery host show NAME`<br>`boxery host use NAME`<br>`boxery host rm NAME`<br>`boxery host build-base`<br>`boxery host upgrade [--check] [--ref REF] [--wait S] [--reinit]`<br>`boxery host proxy-log [N]`<br>`boxery host backend`<br>`boxery host backends [--json]`<br>`boxery host capabilities [--json \| --check]`<br>`boxery host stats [--json]` | Named hosts, and maintenance of the selected host [→](hosts.md) |
| `boxery snapshot create NAME [SNAP]`<br>`boxery snapshot ls NAME [--json]`<br>`boxery snapshot restore NAME SNAP`<br>`boxery snapshot rm NAME SNAP`<br>`boxery snapshot images [--json]` | Saved VM disk states: create, restore, list, delete [→](#snapshots-and-forks) |
| `boxery agent attach NAME [pi\|opencode\|shell] [SESSION]`<br>`boxery agent prompt NAME "TASK"`<br>`boxery agent ls NAME [--json]` | Persistent coding-agent sessions in a VM [→](#shell-and-in-vm-agents) |
| `boxery job ls NAME [--json]`<br>`boxery job ls NAME --prune [--older-than 7d] [--json]`<br>`boxery job logs NAME JOB [-f] [--lines N] [--bytes N] [--strip-ansi]`<br>`boxery job wait NAME JOB [--timeout S] [--json]`<br>`boxery job kill NAME JOB [--grace S] [--json]` | Background jobs in a VM (run --bg starts one) [→](#background-command-jobs) |
| `boxery access grant NAME SPEC... [--cmd CMD]`<br>`boxery access revoke NAME SPEC...\|all`<br>`boxery access ls NAME [--json]`<br>`boxery access apply NAME [--quiet]` | What a VM may use from this machine (grants) [→](grants.md) |
| `boxery lease acquire [--ttl S] [--wait S] [--holder H]`<br>`boxery lease renew NAME [--ttl S]`<br>`boxery lease release NAME`<br>`boxery lease ls [--json]` | Borrow a VM from the shared pool [→](pool.md) |
| `boxery pool add NAME`<br>`boxery pool rm NAME [--force]`<br>`boxery pool ls [--json]` | Manage the shared pool of leasable VMs (admin) [→](pool.md) |
| `boxery runners once [--repo OWNER/REPO \| --org ORG] [--vms NAME,...] [--labels L,...] [--group ID]`<br>`boxery runners status [--json] \| start \| stop \| token < FILE`<br>`boxery runners config [--repo OWNER/REPO \| --org ORG] [--vms NAME,...] [--count N] [--labels L,...] ...` | GitHub Actions runners on pool VMs [→](github-runners.md) |

**boxery host — named hosts, and maintenance of the selected host**

| Command | What it does |
|---|---|
| `boxery host add NAME DEST [--key K.pub] [--host-bin PATH] [--backend B \| --profile P]`<br>`boxery host add NAME --config-dir DIR` | Register DEST (user@host or local) as NAME [→](hosts.md) |
| `boxery host ls [--json]` | List hosts: where each runs and its backend [→](hosts.md) |
| `boxery host show NAME` | Print a host's profile directory [→](hosts.md) |
| `boxery host use NAME` | Make NAME the default host [→](hosts.md) |
| `boxery host rm NAME` | Forget a host (its VMs and profile data stay) [→](hosts.md) |
| `boxery host build-base` | Build the host's desktop base image (one time, ~3 min) [→](#lifecycle) |
| `boxery host upgrade [--check] [--ref REF] [--wait S] [--reinit]` | Update boxery on the host and restart its services [→](install.md#upgrading) |
| `boxery host proxy-log [N]` | Recent LLM and edge (http: grant) requests on the host |
| `boxery host backend` | The host's VM backend (recorded for host ls) |
| `boxery host backends [--json]` | Backend support and capabilities on every host [→](backends.md) |
| `boxery host capabilities [--json \| --check]` | Every host's platform and capabilities (--host NAME: one) [→](backends.md) |
| `boxery host stats [--json]` | How busy every host is now: CPU, memory, disk [→](hosts.md#how-busy-a-host-is) |

**boxery snapshot — saved VM disk states: create, restore, list, delete**

| Command | What it does |
|---|---|
| `boxery snapshot create NAME [SNAP]` | Snapshot a VM's disk (Lima restarts a running VM) [→](#snapshots-and-forks) |
| `boxery snapshot ls NAME [--json]` | List a VM's snapshots |
| `boxery snapshot restore NAME SNAP` | Restore a VM to a snapshot (keeps its name, address and token) |
| `boxery snapshot rm NAME SNAP` | Delete a snapshot |
| `boxery snapshot images [--json]` | Snapshots on every host, with HOST column (--host NAME: one) |

**boxery agent — persistent coding-agent sessions in a VM**

| Command | What it does |
|---|---|
| `boxery agent attach NAME [pi\|opencode\|shell] [SESSION]` | Attach to an agent in a persistent tmux session |
| `boxery agent prompt NAME "TASK"` | Start a headless pi task as a background job |
| `boxery agent ls NAME [--json]` | List a VM's tmux sessions |

**boxery job — background jobs in a VM (run --bg starts one)**

| Command | What it does |
|---|---|
| `boxery job ls NAME [--json]`<br>`boxery job ls NAME --prune [--older-than 7d] [--json]` | List background jobs (run --bg starts one) [→](#background-command-jobs) |
| `boxery job logs NAME JOB [-f] [--lines N] [--bytes N] [--strip-ansi]` | Show a job's output (the last 200 lines) [→](#background-command-jobs) |
| `boxery job wait NAME JOB [--timeout S] [--json]` | Wait for a job; exits with its exit code [→](#background-command-jobs) |
| `boxery job kill NAME JOB [--grace S] [--json]` | Stop a job: SIGTERM its process group, then SIGKILL [→](#background-command-jobs) |

**boxery access — what a VM may use from this machine (grants)**

| Command | What it does |
|---|---|
| `boxery access grant NAME SPEC... [--cmd CMD]` | Give a VM access to something on this machine (asks first) [→](grants.md) |
| `boxery access revoke NAME SPEC...\|all` | Take access away (pushed values are deleted from the VM) [→](grants.md) |
| `boxery access ls NAME [--json]` | Show a VM's grant kinds and settings (read-only) [→](grants.md) |
| `boxery access apply NAME [--quiet]` | Push a VM's grants to it again [→](grants.md) |

**boxery lease — borrow a VM from the shared pool**

| Command | What it does |
|---|---|
| `boxery lease acquire [--ttl S] [--wait S] [--holder H]` | Lease a VM from the shared pool (prints NAME LEASE_ID) [→](pool.md) |
| `boxery lease renew NAME [--ttl S]` | Extend your lease [→](pool.md) |
| `boxery lease release NAME` | Give a leased VM back (it is reset to its clean snapshot) [→](pool.md) |
| `boxery lease ls [--json]` | Your leases on every host (--host NAME: one) [→](pool.md) |

**More**

| Command | What it does |
|---|---|
| `boxery pin NAME [--from-guest]` | Re-pin a VM's ssh host key (VMs made before keys were pinned) [→](security.md#vm-host-keys) |
| `boxery shapes [--json]` | VM sizes on every host (* = default; --host NAME: one) [→](shapes.md) |
| `boxery version [--json]` | Controller and every host's version; warns per host |

**Older spellings (still work; the same commands as the family actions)**

| Command | What it does |
|---|---|
| `boxery build-base` | Build the host's desktop base image (one time, ~3 min) (= host build-base) [→](#lifecycle) |
| `boxery snap NAME [SNAP]` | Snapshot a VM's disk (Lima restarts a running VM) (= snapshot create) [→](#snapshots-and-forks) |
| `boxery snaps NAME [--json]` | List a VM's snapshots (= snapshot ls) |
| `boxery revert NAME SNAP` | Restore a VM to a snapshot (keeps its name, address and token) (= snapshot restore) |
| `boxery snap-rm NAME SNAP` | Delete a snapshot (= snapshot rm) |
| `boxery images [--json]` | Snapshots on every host, with HOST column (--host NAME: one) (= snapshot images) |
| `boxery sessions NAME [--json]` | List a VM's tmux sessions (= agent ls) |
| `boxery jobs NAME [--json]`<br>`boxery jobs NAME --prune [--older-than 7d] [--json]` | List background jobs (run --bg starts one) (= job ls) [→](#background-command-jobs) |
| `boxery logs NAME JOB [-f] [--lines N] [--bytes N] [--strip-ansi]` | Show a job's output (the last 200 lines) (= job logs) [→](#background-command-jobs) |
| `boxery wait NAME JOB [--timeout S] [--json]` | Wait for a job; exits with its exit code (= job wait) [→](#background-command-jobs) |
| `boxery kill NAME JOB [--grace S] [--json]` | Stop a job: SIGTERM its process group, then SIGKILL (= job kill) [→](#background-command-jobs) |
| `boxery grant NAME SPEC... [--cmd CMD]` | Give a VM access to something on this machine (asks first) (= access grant) [→](grants.md) |
| `boxery revoke NAME SPEC...\|all` | Take access away (pushed values are deleted from the VM) (= access revoke) [→](grants.md) |
| `boxery grants NAME [apply [--quiet] \| --json]` | Show a VM's grants, or push them again (apply) (= access ls \| access apply) [→](grants.md) |
| `boxery agent-forward NAME on\|off` | Same as access grant\|revoke NAME ssh-agent |
| `boxery acquire [--ttl S] [--wait S] [--holder H]` | Lease a VM from the shared pool (prints NAME LEASE_ID) (= lease acquire) [→](pool.md) |
| `boxery renew NAME [--ttl S]` | Extend your lease (= lease renew) [→](pool.md) |
| `boxery release NAME` | Give a leased VM back (it is reset to its clean snapshot) (= lease release) [→](pool.md) |
| `boxery leases [--json]` | Your leases on every host (--host NAME: one) (= lease ls) [→](pool.md) |
| `boxery upgrade-host [--check] [--ref REF] [--wait S] [--reinit]` | Update boxery on the host and restart its services (= host upgrade) [→](install.md#upgrading) |
| `boxery backends [--json]` | Backend support and capabilities on every host (= host backends) [→](backends.md) |
| `boxery capabilities [--json \| --check]` | Every host's platform and capabilities (--host NAME: one) (= host capabilities) [→](backends.md) |
| `boxery host-stats [--json]` | How busy every host is now: CPU, memory, disk (= host stats) [→](hosts.md#how-busy-a-host-is) |
| `boxery backend` | The host's VM backend (recorded for host ls) (= host backend) |
| `boxery proxy-log [N]` | Recent LLM and edge (http: grant) requests on the host (= host proxy-log) |

<!-- END generated -->

## `boxery-host` (the VM host)

`boxery-host help` lists every command; `boxery-host COMMAND --help` shows one. Generated from the same help (`host/help.mjs`); edit it there, then `npm run docs:cli`. `--profile NAME` before any command runs it in a second profile on this host (`~/.config/boxery-NAME`: its own backend, state, proxy port and services); `--profile NAME init --backend B` creates it with a free proxy port. `upgrade` keeps the code and each profile's state from before in `$BOXERY_CONF/pre-upgrade/` after a success too.

Error messages from the host suggest commands as you'd type them on your laptop (`boxery --host lab …`), not `boxery-host`.

<!-- BEGIN generated: boxery-host commands (npm run docs:cli) -->

**Setup**

| Command | What it does |
|---|---|
| `boxery-host init [--backend libvirt\|lima\|cloud-hypervisor\|exe\|boat\|openshell]` | Install the proxy and reaper services, backend setup and symlinks [→](install.md) |
| `boxery-host profiles [--json]` | The profiles on this host (backend, proxy port, service, state dir) [→](hosts.md) |
| `boxery-host version [--json]` | This install's version, commit and kind (git or npm) |
| `boxery-host upgrade [--check] [--ref REF] [--wait S] [--reinit]` | Update this install, re-run init for its profiles, check them [→](install.md#upgrading) |
| `boxery-host build-base` | Build the golden desktop image (one time; not for headless VMs) |
| `boxery-host add-key < key.pub` | Authorize a controller's ssh key for new VMs |
| `boxery-host backends [--json]` | Backend support, requirements and capability declarations [→](backends.md) |
| `boxery-host capabilities [--json \| --check]` | This host's platform, validation and conditional capabilities [→](backends.md) |
| `boxery-host stats [--json]` | How busy this host is now: CPU, memory and VM disk space [→](hosts.md#how-busy-a-host-is) |
| `boxery-host backend` | This profile's VM backend |
| `boxery-host help [COMMAND]` | Show help for boxery-host or a command |

**VMs**

| Command | What it does |
|---|---|
| `boxery-host new NAME [--shape S] [--cpus N] [--mem MiB] [--disk GiB] [--from IMAGE] [--headless [--layers L,…]] [--auto-delete]` | Create a VM; prints NAME HOST:PORT [→](#lifecycle) |
| `boxery-host fork SRC DST... [--shape S] [--cpus N --mem MiB --disk GiB]` | Copy a VM (running or not) into new VMs with their own identity [→](#snapshots-and-forks) |
| `boxery-host ls [--json] [--refresh]` | VMs; --refresh first reads running VMs' guest build records (also: `list`) |
| `boxery-host shapes [--json]` | VM sizes (built-ins + shapes.json in the profile; * = default) [→](shapes.md) |
| `boxery-host ip NAME` | A running VM's ssh address |
| `boxery-host start NAME` | Start a VM |
| `boxery-host stop NAME` | Stop a VM |
| `boxery-host rm NAME` | Destroy a VM, its snapshots and its proxy token (also: `delete`) |
| `boxery-host auto-delete NAME [DAYS\|off]` | Delete a VM once it has been stopped for DAYS (default 7); off keeps it [→](#auto-delete) |
| `boxery-host set-agent NAME [--agent NAME] [--session ID] [--label TEXT] [--replace]` | Say which agent and session made a VM, or label it [→](#who-made-a-vm) |
| `boxery-host resize NAME [--cpus N] [--mem MiB] [--disk GiB]` | Change a VM's size; a running VM is restarted. Disk only grows [→](#lifecycle) |
| `boxery-host patch NAME\|--all [--wait S]` | Update a VM's guest software to this host's image layers [→](#lifecycle) |
| `boxery-host pin NAME [--from-guest]` | Re-pin running NAME's ssh host key; prints its fingerprint [→](security.md#vm-host-keys) |

**Snapshots & images**

| Command | What it does |
|---|---|
| `boxery-host snap NAME [SNAP]` | Snapshot a VM's disk [→](#snapshots-and-forks) |
| `boxery-host snaps NAME [--json]` | A VM's snapshots, with their age and guest software |
| `boxery-host snap-rm NAME SNAP` | Delete a snapshot |
| `boxery-host revert NAME SNAP` | Restore a VM to a snapshot |
| `boxery-host images [--json]` | Every image on this host (new --from takes one) |

**Connections & proxy**

| Command | What it does |
|---|---|
| `boxery-host connect NAME [PORT]` | Stdio to VM port (for ssh ProxyCommand) |
| `boxery-host known-hosts NAME` | NAME's pinned ssh host key, a known_hosts line (KnownHostsCommand) |
| `boxery-host edge-set NAME [--lease ID] < routes.json` | Set a VM's edge credential routes (boxery grant http:… uses it) [→](grants.md) |
| `boxery-host proxy-log [N]` | Recent LLM + edge proxy requests |

**Shared pool & runners**

| Command | What it does |
|---|---|
| `boxery-host pool add NAME`<br>`boxery-host pool rm NAME [--force]`<br>`boxery-host pool ls [--json]` | The shared pool of leasable VMs [→](pool.md) |
| `boxery-host acquire --holder H [--ttl S] [--wait S] [--only NAME,…] [--json]` | Lease a free pool VM (lease ssh pubkey on stdin) [→](pool.md) |
| `boxery-host renew LEASE [--ttl S] [--json]` | Extend a lease [→](pool.md) |
| `boxery-host release LEASE` | End a lease (the VM is reset to its clean image) [→](pool.md) |
| `boxery-host reap` | End expired leases, recover operations, auto-delete VMs that are due [→](lifecycle.md) |
| `boxery-host reconcile` | Recover abandoned operations and check inventory drift [→](lifecycle.md) |
| `boxery-host runners status [--json] \| start \| stop \| token < FILE \| run`<br>`boxery-host runners config [--repo OWNER/REPO \| --org ORG] [--vms NAME,…] [--count N] [--labels L,…] [--group ID] [--ttl S] [--api URL] [--prefix P]` | GitHub Actions runners, one job per freshly reset pool VM [→](github-runners.md) |

<!-- END generated -->

`runners` is described in [GitHub Actions runners](github-runners.md). `boxery runners …` on your machine passes through to the host, except `runners once`, which runs locally.

`acquire` prints `NAME LEASE_ID EXPIRES` and `renew` prints `NAME EXPIRES` (see [JSON](#boxery-host-acquire----json-boxery-host-renew-lease----json) for `--json`).

`reconcile` (also run by `reap`) finishes or rolls back operations interrupted by a crash ([lifecycle](lifecycle.md)).

## JSON output

Every listing command takes `--json` and prints one JSON value on stdout. Errors go to stderr. Fields may be added, but they aren't renamed or removed without a major version bump.

Conventions:

- Timestamps are Unix epoch seconds (numbers). Durations are seconds.
- A field that is unknown or does not apply is `null`, never `""` or `"-"`.
- Empty lists print `[]`.

### Controller (`boxery`, on your laptop)

#### `boxery ls --json`

VMs on one host (the default, or `--host NAME`), with this machine's grants for each. `--running` keeps only running VMs.

```json
[
{"name":"demo","state":"running","ssh_addr":"192.168.122.50:22","disk_size":40,"disk_used":2.1,"tunnel":null,"lease":null,"shape":"standard","cpus":4,"mem":8192,"desktop":true,"os":"linux","grants":[{"kind":"ssh-agent"}]},
{"name":"pool-1","state":"running","ssh_addr":"192.168.122.51:22","disk_size":80,"disk_used":1.8,"tunnel":null,"lease":{"state":"leased","holder":"ben@mac","expires_at":1793462400},"shape":"large","cpus":8,"mem":16384,"desktop":false,"os":"linux","grants":[]}
]
```

| Field | Type | |
|---|---|---|
| `name` | string | VM name |
| `state` | string \| null | as the backend reports it: `running`, `shut off`, `paused` (exe.dev), … |
| `ssh_addr` | string \| null | `HOST:PORT` as the host reaches the VM. `null` unless it's running and reachable |
| `disk_size` | number \| null | configured disk size, GiB |
| `disk_used` | number \| null | GiB used on the host, not counting the shared base. `null` on exe.dev and boat.dev |
| `tunnel` | string \| null | exe.dev and boat.dev: `up`, `connecting` or `down`. `null` elsewhere |
| `lease` | object \| null | pool VMs: `{state, holder, expires_at}` |
| `shape` | string \| null | its [shape](shapes.md), or `custom` if its size differs from the shape |
| `cpus` | number \| null | vCPUs (`null` if unknown) |
| `mem` | number \| null | memory in MiB (`null` if unknown) |
| `desktop` | boolean | `false` for headless VMs |
| `os` | string | guest OS, currently always `linux` |
| `created_at` | number \| null | when `new` or `fork` made it |
| `created_by` | string \| null | `user@machine`, plus ` via CLIENT` when an agent made it. A label, not a verified identity |
| `agent` | object \| null | [which agent made it](#who-made-a-vm): `{name, session, label, later}`, each `null` if unknown; `later` is true when `set-agent` said it afterwards |
| `last_connected_at` | number \| null | last new ssh connection from a user or agent. Reused connections (up to 10 min idle) don't count again |
| `auto_delete` | object \| null | [auto-delete](#auto-delete): `{days, stopped_since, deletes_at}`, the times `null` until it is seen stopped. `null` for a VM that is kept |
| `guest` | object | [guest software](#lifecycle): `status` (`current`, `outdated`, `unknown`), `reasons`, `built_at`, `age_days`, `kernel`, `chrome`, `playwright_core`, `reboot_required`, `checked_at` |
| `grants` | array | this machine's grants for the VM, same objects as `grants --json` |

#### `boxery shapes --json`

VM sizes the host offers, after merging its `shapes.json` over the built-ins ([Shapes](shapes.md)).

```json
{"default":"standard","shapes":{"small":{"cpus":2,"mem":4096,"disk":20},"standard":{"cpus":4,"mem":8192,"disk":40},"large":{"cpus":8,"mem":16384,"disk":80}}}
```

| Field | Type | |
|---|---|---|
| `default` | string | shape used when `new` gets no `--shape` or size flags |
| `shapes` | object | shape name → `{cpus, mem (MiB), disk (GiB)}` |

#### `boxery grants NAME --json`

(Also `boxery access ls NAME --json`.) Saved grants, without fetching values. An unknown VM is an error.

```json
[
{"kind":"ssh-agent"},
{"kind":"env","var":"GITHUB_TOKEN","cmd":"gh auth token"},
{"kind":"file","local":"/Users/ben/app/.env","remote":"/home/agent/project/.env"}
]
```

| `kind` | Fields |
|---|---|
| `ssh-agent` | (none) |
| `env` | `var` (string), `cmd` (string \| null: command that produces the value; `null` = read from the local environment) |
| `file` | `local` (absolute local path), `remote` (absolute path in the VM) |
| `llm` | `provider` (`chatgpt`, `openai`, `anthropic`, `ollama`) |
| `http` | `host`, `auth` (`bearer`, `basic:USER`, `header:NAME`), `readonly` (boolean), `cmd` (command that produces the secret) |

#### `boxery leases --json`

(Also `boxery lease ls --json`.) Leases held by this machine (from `~/.boxery/leases`).

```json
[
{"name":"pool-1","lease_id":"l-0123456789abcdef0123456789abcdef","expires_at":1793462400,"expires_in":1712,"ttl":1800,"holder":"ben@mac"}
]
```

| Field | Type | |
|---|---|---|
| `name` | string | leased VM |
| `lease_id` | string | `l-` + 32 hex |
| `expires_at` | number | last known expiry (updated by `renew`) |
| `expires_in` | number | seconds left, `0` once expired |
| `ttl` | number \| null | TTL used for renewals |
| `holder` | string \| null | holder name sent to the host |

#### `boxery sessions NAME --json`

(Also `boxery agent ls NAME --json`.) tmux sessions in the VM (agents started by `attach` / `prompt`).

```json
[
{"name":"pi","windows":1,"created":1793460000,"attached":true},
{"name":"task-20261031-120000","windows":1,"created":1793460100,"attached":false}
]
```

#### `boxery jobs NAME --json`

(Also `boxery job ls NAME --json`.) Background jobs in the VM (started by `run --bg` or `vm_jobs`), oldest first.

```json
[
{"id":"job-20261101-120000-a1b2c3","state":"exited","command":"pnpm test","argv":["pnpm","test"],"cwd":"/home/agent/project/app","started_at":1793460000,"ended_at":1793460371,"exit_code":1,"killed":false,"log":"/home/agent/.boxery/jobs/job-20261101-120000-a1b2c3.log"}
]
```

| Field | Type | |
|---|---|---|
| `id` | string | `job-` + the VM's local time + a random suffix. Scoped to the VM and host. |
| `state` | string | `running`, `exited` or `lost` |
| `command` | string | `argv` as a shell-quoted line, for display |
| `argv` | array | the arguments, exactly as given |
| `cwd` | string | absolute working directory |
| `started_at`, `ended_at` | number \| null | Unix epoch seconds. `ended_at` is `null` unless `exited`. |
| `exit_code` | number \| null | `null` unless `exited`. A signal shows as 128 + signal (143 = SIGTERM). |
| `killed` | boolean | stopped by `kill` |
| `leftover` | boolean | `exited`, but processes it started are still running (`kill` stops them) |
| `log` | string | log path in the VM |

`wait NAME JOB --json` prints one such object plus `timed_out` (boolean), whenever the VM answered (the exit status is as without `--json`). `kill NAME JOB --json` prints one object. `jobs NAME --prune --json` prints the removed IDs.

#### `boxery host ls --json`

Registered hosts. Read locally, without contacting any host. MCP's `vm_info {action:"hosts"}` returns the same plus `current`.

```json
[
{"name":"hornet","dir":"/home/you/.boxery/profiles/hornet","default":false,"destination":"you@hornet","backend":"libvirt","same_as":[]},
{"name":"laptop","dir":"/home/you/.boxery/profiles/local","default":false,"destination":"local","backend":"lima","same_as":["local"]},
{"name":"local","dir":"/home/you/.boxery/profiles/local","default":true,"destination":"local","backend":"lima","same_as":["laptop"]}
]
```

| Field | Type | |
|---|---|---|
| `name` | string | host name for `--host` |
| `dir` | string | profile directory (`config`, `ssh_config`, grants, leases) |
| `default` | boolean | the default host |
| `destination` | string \| null | `local` or the ssh destination |
| `backend` | string \| null | as recorded by `setup`. `null` if never recorded (`boxery --host NAME host backend` refreshes it) |
| `same_as` | string[] | other names for the same host profile ([named hosts](hosts.md)) |

#### `boxery host stats --json`

[How busy the host is](hosts.md#how-busy-a-host-is), read when you ask. `boxery-host stats --json` prints the same, and MCP's `vm_info {action:"host_stats"}` returns it as `stats`.

```json
{"schemaVersion":1,"status":"ok","reasons":[],"cpu":{"count":16,"used_percent":42,"load":[6.1,5.8,5.2]},"memory":{"total_mib":64205,"available_mib":41200},"disk":{"path":"/var/lib/libvirt/images/boxery","total_gib":930.5,"free_gib":412.1}}
```

| Field | Type | |
|---|---|---|
| `status` | string | `ok`, `busy`, or `unknown` when VMs don't run on this machine |
| `reasons` | string[] | why it is `busy` or `unknown` |
| `cpu` | object \| null | `count`, `used_percent` over half a second, and `load` over 1, 5 and 15 minutes |
| `memory` | object \| null | `total_mib`, and `available_mib` without swapping |
| `disk` | object \| null | `total_gib` and `free_gib` where VM disks are stored (`path`) |

#### `boxery snaps NAME --json`

(Also `boxery snapshot ls NAME --json`.) `guest` is the same object as in `ls --json`, describing the software the snapshot holds.

```json
[
{"name":"before-refactor","created":"2026-10-31T19:28:31","size":"173MiB","age_days":2,"guest":{"status":"current","reasons":[],"built_at":1793300000,"age_days":4,"kernel":"6.8.0-90-generic","chrome":"Google Chrome 141.0.7390.54","playwright_core":"1.57.0","reboot_required":null,"checked_at":1793460000}}
]
```

The text form is tab-separated: `NAME CREATED SIZE AGE GUEST` (`AGE` like `2d`).

### Host (`boxery-host`, on the VM host)

#### `boxery-host ls --json`

Same objects as `boxery ls --json`, without `grants` (those live on the controller).

#### `boxery-host snaps NAME --json`

`[{"name", "created", "size", "age_days", "guest"}]`.

#### `boxery-host images --json`

`[{"image", "created", "size", "age_days", "guest"}]` for every image (`VM@SNAP`) on the host.

#### `boxery-host pool ls --json`

Every pool VM and its lease state.

```json
[
{"name":"pool-1","state":"leased","holder":"ben@mac","acquired_at":1793460600,"expires_at":1793462400,"expires_in":1800},
{"name":"pool-2","state":"free","holder":null,"acquired_at":null,"expires_at":null,"expires_in":null}
]
```

| Field | Type | |
|---|---|---|
| `state` | string | `free`, `acquiring`, `leased`, `resetting`, `broken` |
| `holder` | string \| null | who holds it |
| `acquired_at`, `expires_at` | number \| null | lease start / expiry |
| `expires_in` | number \| null | seconds left (only while `leased`; may be negative until the reaper runs) |

Run it on the host, or from the controller as `boxery pool ls --json`.

#### `boxery-host acquire … --json`, `boxery-host renew LEASE … --json`

The lease just taken or extended: `{"name":"pool-1","lease_id":"l-0123456789abcdef0123456789abcdef","expires_at":1793462400}`.

| Field | Type | |
|---|---|---|
| `name` | string | the pool VM |
| `lease_id` | string | `l-` + 32 hex |
| `expires_at` | number | expiry (unix seconds) |


## Configuration

| Where | What |
|---|---|
| `~/.boxery/host-registry/HOST`, `~/.boxery/default-host` | Registered hosts and the default one ([Named hosts](hosts.md)) |
| `~/.boxery/profiles/HOST/config` | Controller: host, host binary path, identity |
| `~/.boxery/profiles/HOST/ssh_config` | Generated. `*.boxery` hosts via `ProxyCommand`. |
| `~/.boxery/profiles/HOST/grants/NAME` | Grant names and paths (never values) |
| `~/.boxery/profiles/HOST/leases/` | Your leases and their per-lease ssh keys |
| `~/.config/boxery/host.env` (host) | Backend and overrides (`BOXERY_BACKEND`, `BOXERY_LIMA_VMTYPE`, …) |
| `~/.config/boxery/proxy.env` (host) | Extra LLM provider keys (VMs still need an `llm:` grant to use them) |
| `~/.config/boxery/tokens.json` (host) | Per-VM proxy tokens (per lease on pool VMs) |
| `~/.config/boxery/leases.db` (host) | Lease state (SQLite) |
| `~/.config/boxery/build-info/` (host) | What each VM and image was built with (`NAME`, `NAME@SNAP`: JSON), for `ls`, `snaps` and `images` |

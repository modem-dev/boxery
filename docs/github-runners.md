# GitHub Actions runners

← [Docs](README.md)

boxery can run your GitHub Actions jobs on its own VMs. Each job gets a freshly reset pool VM, which is reset again when the job ends.

- **Local runners:** `boxery runners once` serves one job using your `gh` login. Nothing is stored on the host. This is the easiest way to try it.
- **Host runners:** `boxery runners start` runs a service on the host that keeps runners waiting, using its own GitHub token. Use this for a team.

**Private repositories only.** On a public repository, a pull request from a fork can run its own code on your hardware ([security](#security)).

## Runner VMs

You need a host with a [pool](pool.md). Make headless VMs with the runner layer, install what your jobs need, then add them to the pool. Every job starts from the VM's state at `pool add`.

```bash
boxery new ci-1 --headless --layers github-runner   # Ubuntu 24.04 + dev tools + the pinned actions/runner
boxery run ci-1 sudo apt-get install -y PACKAGES    # whatever your jobs need, baked into the clean image
boxery fork ci-1 ci-2                               # more of the same (before pool add)
boxery pool add ci-1 && boxery pool add ci-2
```

The layer installs a pinned [actions/runner](https://github.com/actions/runner) release, plus boxery's dev tools (git, node 24, build tools, python3). It isn't GitHub's hosted-runner image, so install what your jobs need.

Runners have the labels `self-hosted`, `linux`, `x64` or `arm64`, `boxery`, and any you add with `--labels`:

```yaml
jobs:
  test:
    runs-on: [self-hosted, boxery]        # any subset of the runner's labels
    steps:
      - uses: actions/checkout@v4
      - run: make test
```

## Quick start: a local runner

You need the [GitHub CLI](https://cli.github.com), logged in with admin rights on the repository (GitHub only lets admins register runners).

```bash
cd my-repo                 # a clone of the repository (or pass --repo OWNER/REPO)
boxery runners once        # one runner, one job; then it exits
```

```
==> local runner for acme/app, with your gh login (nothing is stored on the host)
==> ci-1 leased to github-runner-local until 2026-11-03T20:23:15.000Z
==> ci-1: registering runner boxery-local-ci-1-38cacb (labels self-hosted,linux,x64,boxery)
==> ci-1: runner boxery-local-ci-1-38cacb waiting for a job
==> ready: a job with runs-on: [self-hosted, boxery] gets it (Ctrl-C to stop)
==> boxery-local-ci-1-38cacb is running a job
==> ci-1: runner boxery-local-ci-1-38cacb finished
==> ci-1 reset → FREE
==> done: boxery-local-ci-1-38cacb ran its job; ci-1 is reset
```

Start the workflow, and the job runs on the VM. `once` exits 0 after the job, 130 after Ctrl-C, and 1 if no job ran.

| Flag | Default | |
|---|---|---|
| `--repo OWNER/REPO` or `--org ORG` | this directory's repository (`gh repo view`) | Where the runner registers. For an organization, your gh login needs `admin:org`: `gh auth refresh -s admin:org` |
| `--vms NAME,…` | the host runners' `--vms` if configured, else any pool VM with the runner layer | The pool VMs it may lease |
| `--labels L,…` | none | Labels on top of `self-hosted,linux,ARCH,boxery` |
| `--group ID` | `1` (Default) | Runner group id (organizations) |

If anything goes wrong (Ctrl-C, an error, your laptop sleeping or losing its connection), the runner is stopped and the VM reset, within 2 minutes at most. A registration left behind shows as offline in GitHub until it's removed.

Local and host runners can share the same VMs. `boxery runners status` lists both.

## Host runners

A service on the host keeps runners waiting, using a GitHub token that never leaves the host.

**1. A token.** Create a [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new) that can manage self-hosted runners:

| Runners for | Resource owner | Permission |
|---|---|---|
| one repository | the repository's owner; select only that repository | Repository permissions → **Administration: Read and write** |
| an organization | the organization | Organization permissions → **Self-hosted runners: Read and write** |

The Administration permission covers other repository settings too, so give the token nothing else and keep its expiry short.

**2. Configure, give it the token, start it.** From your machine (`boxery runners …` passes through to the host) or on the host (`boxery-host runners …`), with the [runner VMs](#runner-vms):

```bash
boxery runners config --repo OWNER/REPO --vms ci-1,ci-2           # or: --org ORG [--group ID]
boxery runners token < github-token.txt                           # first line of stdin; stored 0600 on the host
boxery runners start
boxery runners status
```

`status` shows the configuration, whether a token is set, and what each runner VM is doing. Runners appear in GitHub under Settings → Actions → Runners.

### Configuration

`runners config` changes only the flags you pass. Restart the service (`runners stop && runners start`) to apply changes.

| Flag | Default | |
|---|---|---|
| `--repo OWNER/REPO` or `--org ORG` | (required) | Where runners register. Setting one clears the other |
| `--vms NAME,…` | (required) | Pool VMs the service may use. Other pool VMs stay free for agents |
| `--count N` | number of VMs | Runners kept waiting at once (at most one per VM) |
| `--labels L,…` | none | Labels on top of `self-hosted,linux,ARCH,boxery` |
| `--group ID` | `1` (Default) | Runner group id (organizations) |
| `--ttl S` | `1800` | Lease length, renewed automatically. Jobs can run longer |
| `--api URL` | `https://api.github.com` | GitHub Enterprise Server: `https://HOST/api/v3` |
| `--prefix P` | `boxery-HOSTNAME` | Runner name prefix. Give each host its own, because the service cleans up offline runners with this prefix |

The token is stored in `~/.config/boxery/runners.env` (mode `0600`) and read on every request, so replacing it needs no restart.

### How it works

For each runner slot, the service leases a VM, gets a one-job registration from GitHub, starts the runner, and waits for it to finish. Then it deletes the registration, releases the VM (which resets it) and starts over.

- If no VM is free or GitHub returns errors, it backs off and retries.
- A VM that stops responding for 2 minutes is released. If its reset fails, it's marked `broken` ([pool](pool.md)).
- Restarting the service (or `boxery-host upgrade`) keeps runners that are mid-job.
- `runners stop` stops idle runners. Busy ones finish their job first.

Logs are in `journalctl --user -u boxery-runners` (on macOS, `~/Library/Logs/boxery-runners.log`).

## Updating the runner

The runner version is pinned and doesn't self-update. GitHub stops sending jobs to runners about 30 days behind. To update, bump `VERSION` and its hashes in `image/layers/github-runner.sh`, then rebuild the VMs:

```bash
boxery runners stop
boxery pool rm ci-1 && boxery rm ci-1 && boxery new ci-1 --headless --layers github-runner   # …and set it up
boxery pool add ci-1
boxery runners start
```

## Security

- **Private repositories only.** A job runs as root and can do whatever the workflow says.
- **Each job gets a clean VM.** Anything you install before `pool add` is visible to every job, so don't put credentials there.
- **No grants.** Jobs get the internet but not your host, LAN or other VMs, and no LLM or other grants. Secrets come from GitHub Actions.
- **The only GitHub credential in a VM** is its own one-job runner config, and the reset removes it.

More in the [security model](security.md#github-actions-runners).

## Not covered

- Autoscaling: the service keeps a fixed number of runners on the VMs you list.
- Runners on desktop VMs.
- GitHub's hosted-runner toolset.

# OpenShell backend (experimental)

← [Docs](README.md)

[OpenShell](https://github.com/NVIDIA/OpenShell) sandboxes are headless workspaces where a policy controls which files and network destinations the agent can reach. boxery provides the shell, file and job tools. OpenShell provides isolation, policy and credentials.

Use it for locked-down work. There's no sudo, desktop, snapshots, forks or pool. Docker-backed sandboxes share the host kernel, so use OpenShell's MicroVM driver if you need a VM boundary.

Experimental: tested with OpenShell 0.1.7 on Linux with Docker. Pin your OpenShell version, since its pre-1.0 APIs change.

## Setup

Install OpenShell and start a gateway ([instructions](https://github.com/NVIDIA/OpenShell)). Anyone with the gateway's operator credentials controls every sandbox, so never put them inside one.

Then run:

```bash
boxery setup local --backend openshell
boxery --host restricted new demo --headless
boxery --host restricted run demo node --version
```

Setup finds your gateway, builds the image, writes a starter policy that allows no network access, and registers the host `restricted`. Add `--yes` to skip the confirmation, or `--gateway NAME` if you have several gateways. If a local gateway isn't registered with OpenShell yet, add `--register-local`.

Settings and the policy are kept in `~/.config/boxery-restricted/`. Re-running setup keeps your edits.

Explicit choices:

```bash
boxery setup local --backend openshell --gateway work --name restricted \
  --workspace default --image registry.example/boxery:team \
  --policy "$PWD/team-policy.yaml" --provider work-github --yes
```

`--provider` attaches existing OpenShell providers to new sandboxes. Setup never imports credentials. Use `--image` for a remote gateway. `--help` lists every option.

### Manual configuration / remote Boxery hosts

The original environment-variable setup remains available. Build the image in the engine used by the gateway (or push it to a registry accessible to that gateway):

```bash
docker build -t boxery-openshell:dev -f image/openshell/Dockerfile .

export BOXERY_OPENSHELL_GATEWAY=local
export BOXERY_OPENSHELL_WORKSPACE=default
export BOXERY_OPENSHELL_PREFIX=bx-restricted-
export BOXERY_OPENSHELL_IMAGE=boxery-openshell:dev
export BOXERY_OPENSHELL_POLICY="$PWD/image/openshell/policy.yaml"
# Optional: existing OpenShell providers, explicitly attached at creation.
# export BOXERY_OPENSHELL_PROVIDERS=github

boxery host add restricted local --backend openshell
boxery --host restricted new demo --headless
boxery --host restricted run demo bash -c 'id; node --version; git init -q; echo hello >hello.txt'
```

Give each profile its own prefix. OpenShell 0.1.7 limits the prefix plus VM name to 19 characters. Don't change a profile's gateway, workspace or prefix once it has sandboxes.

<details>
<summary>Custom images</summary>

The image needs UID 1000, `HOME=/home/agent`, a writable `~/project`, Bash, Node ≥ 22.18, Python 3, git, tmux, tar, coreutils, procps, `file`, util-linux and `/etc/boxery/headless`. Set `WORKDIR /home/agent`, because the Docker driver derives `HOME` from it. Bake project packages into the image: there's no sudo or cloud-init. `image/openshell/Dockerfile` is the reference.

CPU and memory are requested from OpenShell. Disk size is up to the driver, so `--disk` and `resize` aren't supported. Nor is [auto-delete](cli.md#auto-delete): no reaper runs for OpenShell.
</details>

## Credentials and policy

The starter policy allows no network access. Add only the destinations and binaries your project needs ([OpenShell policies](https://github.com/NVIDIA/OpenShell/tree/main/docs/how-it-works/policies)). For GitHub, allow the git endpoints and attach a provider with a dev-scoped token.

boxery grants, ssh-agent forwarding and the LLM proxy aren't available here. Providers can widen network access, so review the *effective* policy, not just your YAML. Don't copy credentials in to get around a denial.

## Capabilities and trust

| Supported | Not supported |
|---|---|
| `new --headless`, `ls`, `rm`, `stop`, `start` | desktop and browser tools |
| shell, files, `cp`, `sync`, jobs | snapshots, forks, `--from`, resize |
| | pools and leases |

Whether files survive `stop`/`start` depends on the OpenShell driver. OpenShell's gateway authenticates every connection, and boxery pins each sandbox's host key through it.

## Live smoke checks

```bash
node test/openshell-smoke.mjs restricted   # creates and removes one sandbox
```

On OpenShell 0.1.7 (Linux, Docker, mTLS), the smoke test checks that the workload isn't root, writes to `/etc` and unapproved network requests are denied, the tools and jobs work, unsupported operations are refused, and a provider's token is injected without being readable.

<details>
<summary>Qualifying another OpenShell version or driver</summary>

1. Create a sandbox. Check that `id -u` isn't 0 and that the shell, files, copy and jobs work.
2. Check that sudo fails and an unapproved network request is denied.
3. Add a narrow policy and provider, clone a repo, run tests and open a throwaway PR. Check that the real token isn't readable.
4. Stop and start, then check files. Delete, then check the sandbox is gone.
5. Check that `snap`, `fork`, pools, grants and desktop tools fail.
6. Interrupt a create, then run `reconcile`. Only this profile's namespace should be cleaned up.

Offline tests: `node --test test/openshell.test.mjs test/openshell-setup.test.mjs`.
</details>

# Security model

← [Docs](README.md)

boxery is built for **one trusted owner running untrusted-ish agents**: the agents are yours, but you don't want a confused or prompt-injected agent walking off with your credentials or wrecking your laptop. It's not built for hostile multi-tenant use.

## What a VM can and can't reach

| | |
|---|---|
| ✅ The internet | Through libvirt's NAT network (or Lima's user network) |
| ✅ DNS and DHCP | From the host's network (libvirt's dnsmasq on the bridge address) |
| ✅ LLM providers | Only the ones you grant (`llm:chatgpt`, …), through the host proxy, with a per-VM token |
| ✅ What you [grant](grants.md) | ssh-agent, env vars, files: only while granted |
| 🔒 `http:`/`github` grant secrets | never: the host proxy injects them per request; the VM can use but not read them |
| ❌ Your real LLM keys / OAuth tokens | They stay on the host |
| ❌ Your laptop | No inbound path. ssh goes laptop → host → VM. With Lima the laptop *is* the host: on macOS a guest reaches the Mac's loopback (`127.0.0.1`) only on the proxy port. See [limits](#known-limits). |
| ❌ The host's sshd and other services | libvirt and Cloud Hypervisor guests can't open connections to the host: only DHCP and DNS reach it. Lima guests can reach the Mac's non-loopback addresses (see [limits](#known-limits)). |
| ❌ Other VMs | libvirt, Cloud Hypervisor: dropped on the host, and a guest can't take another's MAC or IP (ARP, IP and MAC spoofing are filtered) |
| ❌ Your LAN, Tailscale, cloud metadata | libvirt, Cloud Hypervisor: everything in `0/8`, `10/8`, `100.64/10` (CGNAT, Tailscale), `127/8`, `169.254/16` (link-local, `169.254.169.254`), `172.16/12`, `192.168/16` and `224/3` (multicast) is dropped, as is IPv6. Lima: see [limits](#known-limits) |

Inside the VM, everything listens on localhost: the desktop (noVNC on `127.0.0.1:6080`), Chrome's CDP port, and the proxy forwarder. You reach the desktop only through an ssh tunnel (`boxery desktop`).

The desktop also needs a password. websockify (noVNC) doesn't check the `Origin` header. While a `boxery desktop` tunnel is open, any process on your machine can reach it, and so can a web page in a browser that allows WebSockets to localhost. The VNC server therefore uses TigerVNC's `VncAuth` and never runs without a password. The password is 8 random letters and digits (VncAuth reads only 8 characters). It lives in `/run/user/UID/boxery-vnc/passwd`: tmpfs, mode `0600`, owned by the agent user, never on the VM's disk. `boxery-vnc.service` makes one before it starts the server, so a new VM is locked even if nobody opens its desktop. Each `boxery desktop` sets a new password and passes it to noVNC in the URL fragment, which isn't sent to the server or written to its logs ([details](cli.md#desktop-and-ports)). Computer use (`vm_screenshot`, `vm_click`, …, `vm_view`) talks to the X display directly over ssh, not to VNC, so the password doesn't affect it.

## VM host keys

Every ssh connection to a VM checks the VM's ssh host key: yours (`boxery ssh`, `run`, the agent tools, grant pushes, the ssh-agent forward) and the host's own (key and token installs, lease setup). boxery generates each VM's ed25519 host key on the host, puts it in the VM's seed (sshd presents only that key) and records the public half in `~/.config/boxery/host-keys/NAME`. Controllers fetch it from the host when they connect (`KnownHostsCommand … boxery-host known-hosts %H` in the generated `ssh_config`), and ssh runs with `StrictHostKeyChecking yes`. So a guest that answers on another VM's address gets nothing: not that VM's pushed grants, its ssh-agent forward or its proxy token.

- **A new identity gets a new key.** `new`, `fork` and `new --from` each get a fresh key. `revert` and pool resets keep the VM's own key, because its images carry it. `rm` removes the record.
- **boat.dev** VMs keep the platform's host key. boat reports it through its API, and boxery re-pins it whenever the VM may have moved to another machine (start, reimage).
- **Re-pinning.** A VM made before boxery pinned keys, or whose record was lost, is refused with "Host key verification failed". Re-pin it:

  ```bash
  boxery pin NAME                # reads the key through a channel the guest network can't spoof:
                                 # libvirt's guest agent, or Lima/exe/boat's loopback endpoint on the host
  boxery pin NAME --from-guest   # if that isn't available: trust what NAME's ssh endpoint answers, once
  ```

  `boxery start NAME` also pins such a VM automatically through those channels. `--from-guest` is the trust-on-first-use fallback: use it only when nothing else on the VM network could be impersonating NAME. With libvirt's guest isolation ([#69](https://github.com/modem-dev/boxery/issues/69)) no other guest can.
- **Older hosts.** A controller talking to a host from before this change keeps its old, unverified `ssh_config` and warns once a day until you run `boxery upgrade-host`. After that, the next command rewrites the config to verify keys.
- **Out of scope.** The hop from your laptop to the host is your own ssh to it and uses your `known_hosts`. exe.dev's and boat.dev's admin channels pin those platforms' keys separately ([backends](../host/backends/README.md)).

Guests run without swap, with core dumps disabled. Pushed grant files are `0400` and live on tmpfs.

## Credential proxy

VMs run agents that need LLM access, but they never get a real key. A VM gets no LLM access at all until you grant it a provider: `boxery grant VM llm:chatgpt` (or `llm:openai`, `llm:anthropic`, `llm:ollama`). See [Grants](grants.md).

```
VM: pi/opencode ──► 127.0.0.1:8088 ──vsock──► host: boxery-proxy ──► chatgpt.com / OpenAI / Anthropic / ollama
                    (per-VM token)                 checks token + llm: grant, swaps in real credential
```

1. `boxery-host new` writes the agent configs into the VM. They only say *where* to send requests; they don't grant anything:
   - `~/.pi/agent/models.json` overrides `openai-codex.baseUrl` with `http://127.0.0.1:8088/chatgpt/backend-api`. Its `apiKey` is an **unsigned fake JWT** whose payload carries `{"boxery":"<vm>:<secret>"}`. It has to be JWT-shaped because pi derives the ChatGPT account id from the JWT. Ollama models are listed too.
   - `~/.config/opencode/opencode.json` gets a `boxery` OpenAI-compatible provider pointing at `/ollama/v1`.
2. In the guest, `boxery-llm.service` forwards `127.0.0.1:8088` to the host: over vsock (CID 2) on libvirt, or the user-net gateway on Lima. The host needs no listening port on the VM network. Lima maps that gateway (`192.168.5.2`) to the host's loopback, so on macOS boxery starts each Lima instance under a sandbox that lets it reach only the proxy port there ([limits](#known-limits)).
3. On the host, `boxery-vsock.service` hands the connection to `boxery-proxy` on `127.0.0.1:8088`. A named host profile has its own pair on its own port (`boxery-vsock-NAME` → `boxery-proxy-NAME`).
4. The proxy checks `<vm>:<secret>` against `~/.config/boxery/tokens.json`, then checks that the VM holds an `llm:` grant for that provider (listed in `~/.config/boxery/edge/<vm>.json`, re-read on every request). No grant means 403, before any credential is attached. It then strips the VM's auth and injects the real credential: the host pi's ChatGPT/Codex OAuth (refreshed automatically) or keys from `proxy.env`. It also drops the VM's `openai-organization` and `openai-project` headers, so a VM can't bill another organization or project the host's key belongs to. Only `proxy.env` sets them (`OPENAI_ORG_ID`, `OPENAI_PROJECT_ID`). Routes are allowlisted and size-limited. WebSocket upgrades are refused, so pi uses SSE.
5. `boxery revoke VM llm:X` takes effect on the next request. `boxery rm` and pool lease resets revoke the token and all grants. `boxery proxy-log` shows which VM called which provider.

## GitHub Actions runners

`boxery runners once` (local runners) and `boxery-host runners` (host runners) turn pool VMs into ephemeral self-hosted runners ([GitHub Actions runners](github-runners.md)). A workflow job runs arbitrary code from the repository, and from whoever can change its workflows, as root in the runner VM.

- **Private repositories only.** Never attach these runners to a public repository, or to an organization runner group that public repositories can use. On a public repository, a pull request from a fork can run its own workflow code on your runners, and so on your hardware and network. GitHub's own advice is the same: self-hosted runners are for private repositories.
- **One job per VM, then a reset.** Each runner is registered with a just-in-time config that takes exactly one job. When it exits, its lease is released and the pool resets the VM to `NAME@boxery-clean`, so a job can't leave anything behind for the next one: no files, processes, credentials or caches. A VM whose reset fails is quarantined (`broken`), as for any pool lease.
- **The same network as any pool VM, and no grants.** A job reaches the internet and nothing on the host, other VMs, your LAN or tailnet ([above](#what-a-vm-can-and-cant-reach); Lima's limits apply to Lima hosts). It has no LLM access and no `http:`/`env:`/`file:` grants: the runner manager grants nothing, and the VM's per-lease proxy token is useless without a grant. Secrets a job needs come from GitHub (Actions secrets), as on any runner.
- **Local runners: no GitHub credential on the host.** `boxery runners once` registers the runner with the `gh` login of the machine it runs on (`gh api`, from that machine). The host gets only the runner's JIT config, on the stdin of `boxery-host runners __once` (over the controller's ssh connection; never a command line, an environment variable or a file on the host), and from there it goes to the guest as below. The controller deletes the registration when it is done. If the controller vanishes, the host stops the runner and releases the VM: at once when the connection closes, or after 2 minutes without a heartbeat. The registration then stays, offline and unusable without that VM's JIT config, until GitHub removes it. Local runners lease as `github-runner-local` and are named `boxery-local-…`, so the host's runner manager never adopts, releases or deregisters them.
- **The JIT config is the only GitHub credential in the guest.** Host runners' GitHub token (a fine-grained token that can manage runners: repository "Administration" or organization "Self-hosted runners", read and write) stays in `~/.config/boxery/runners.env` (`0600`; the manager refuses a file others can read). The manager sends it only in the `Authorization` header to the GitHub API it was configured with, and never logs it or a JIT config. The JIT config travels over ssh stdin (never a command line), sits on the guest's tmpfs until the runner reads it, and registers one runner for one job; the runner's own credentials then live on the VM's disk until the reset removes them. Anything in the guest can read the JIT config and, with it, impersonate that one runner, which can only take the job GitHub would have given it anyway.
- **The runner image is pinned.** The `github-runner` layer installs one actions/runner release, checked against its SHA-256 pinned in the layer, and the runner runs with self-update off: what runs is what the image was built with. Rebuild runner VMs after bumping the pin.
- **A job sees what the VM's clean image holds.** Whatever you install into a runner VM before `pool add` (tools, caches, repositories) is visible to every job. Put no credentials there.

## Known limits

### Network isolation

| Backend | Guests are kept from | Gaps |
|---|---|---|
| libvirt, Cloud Hypervisor | the host, other VMs, private ranges, metadata ([table above](#what-a-vm-can-and-cant-reach)). Enforced on the host, so guest root can't lift it | the host's *public* IP, and DNS still resolves internal names |
| Lima on macOS | the Mac's loopback, except the proxy port (a Seatbelt sandbox) | services on the Mac's other addresses, and your LAN and tailnet |
| Lima on Linux | nothing | it reaches the host's loopback. Use libvirt instead |

- VMs made before isolation shipped, and Lima instances started outside boxery, aren't covered until `boxery stop NAME && boxery start NAME`.
- `BOXERY_NET_ISOLATION=off` in `host.env` turns libvirt isolation off for guests that need the LAN ([install](install.md#linux-host-libvirtkvm)).

### Credentials

- **Proxy spend.** Guest root can read its proxy token and spend on every granted provider. That's the same as handing it an API key, but revocable per VM and logged.
- **Pushed grants are readable.** `env:` and `file:` values, and the ssh-agent while connected, are usable by anything in the VM. Prefer `http:` grants, whose secrets stay on the host.
- **exe.dev.** The account's ssh key is root on every VM. exe.dev integrations hand VMs credentials outside boxery's grants, and boxery warns about each one. New accounts attach `llm` to every VM ([exe backend](../host/backends/README.md#exe)).
- **HTTP MCP.** Anyone with the bearer token drives every VM on that host. Keep it on the tailnet behind `--allow-user`. `local:` copies are refused unless you pass `--copy-root` ([MCP](mcp.md#b-streamable-http-on-the-host-over-tailscale)).

### Grant confirmation is friction, not a boundary

Grants need your approval in a prompt. The CLI asks on `/dev/tty` and defaults to No. Agents can't request `http:` grants with `--cmd`, files under `~/.ssh`, `~/.gnupg`, `~/.pi` or boxery's config, or `env:BOXERY_*` ([Agents can ask](grants.md#agents-can-ask)).

An agent running as you can still get around this: it can fake a terminal, edit the profile, or use an MCP client that auto-accepts. `GRANT_CONFIRM=off` in a profile's `config` turns off CLI prompts for headless use.

### Desktops

- **Bases built before VNC passwords** serve an open VNC server, and so do their snapshots. `boxery desktop` warns you. Rebuild the base and recreate those VMs.
- **VncAuth is weak:** 8 characters at most, and the URL with the password stays in your browser history until the next `boxery desktop`.

### Guest patches

Each VM has the updates from when its disk was built. After that only unattended-upgrades patches it. `boxery ls` marks VMs `outdated` (different layers, older than 30 days, or waiting for a reboot). `boxery patch NAME` (or `--all`) brings one current.

- Snapshots, images and the desktop base aren't patched. Rebuild them, or patch VMs made from them.
- "Outdated" is a record of what boxery installed, not a scan of the VM.
- On arm64 the browser is Playwright's Chromium, which can lag Chrome's security fixes by weeks.

### One host

There's no scheduling across hosts yet.

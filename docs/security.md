# Security model

← [Docs](README.md)

boxery is for **one owner running their own agents**. The goal is that a confused or prompt-injected agent can't take your credentials or damage your machine. It isn't built for hostile multi-tenant use.

## What a VM can and can't reach

| | |
|---|---|
| ✅ The internet | Through the host's NAT |
| ✅ LLM providers | Only the ones you grant, through the host proxy |
| ✅ What you [grant](grants.md) | ssh-agent, env vars, files, while granted |
| 🔒 `http:` and `github` grant secrets | Used by the host proxy on the VM's behalf. The VM never sees them |
| ❌ Your real LLM keys and OAuth tokens | They stay on the host |
| ❌ Your laptop | No inbound path. ssh goes laptop → host → VM |
| ❌ The host's services, other VMs | Blocked on libvirt and Cloud Hypervisor, including MAC and IP spoofing. Lima differs ([limits](#known-limits)) |
| ❌ Your LAN, Tailscale, cloud metadata | All private ranges, link-local and IPv6 are dropped on libvirt and Cloud Hypervisor |

Inside the VM, the desktop, Chrome's debug port and the proxy forwarder listen only on localhost. You reach the desktop through an ssh tunnel (`boxery desktop`).

The desktop also has a VNC password, since any local process or web page could otherwise reach an open tunnel. It's random, lives only in memory in the VM, and changes on every `boxery desktop`. Computer-use tools (`vm_screenshot`, `vm_click`, …) don't go through VNC.

Guests run without swap or core dumps. Pushed grant files are read-only and live in memory.

## VM host keys

Every ssh connection to a VM checks its host key. The host generates each VM's key, and controllers fetch it from the host (`StrictHostKeyChecking yes`). A guest that impersonates another VM's address gets nothing: no grants, no ssh-agent, no proxy token.

- `new`, `fork` and `new --from` make a fresh key. `revert` and pool resets keep it. boat.dev VMs use boat's key, which boxery re-pins after each start.
- If a VM fails with "Host key verification failed" (it was made before key pinning, or its record was lost), re-pin it:

  ```bash
  boxery pin NAME                # reads the key through the hypervisor, which guests can't spoof
  boxery pin NAME --from-guest   # fallback: trust what the VM answers, once
  ```

  `boxery start` re-pins automatically when it can. Only use `--from-guest` when no other guest could be impersonating the VM.

- The hop from your laptop to the host uses your own `known_hosts`.

## Credential proxy

VMs never get a real LLM key, and get no LLM access at all until you grant a provider (`boxery grant VM llm:chatgpt`).

```
VM: pi/opencode ──► 127.0.0.1:8088 ──vsock──► host: boxery-proxy ──► chatgpt.com / OpenAI / Anthropic / ollama
                    (per-VM token)                 checks token + llm: grant, swaps in real credential
```

1. pi and opencode in the VM are configured to send requests to `127.0.0.1:8088` with a per-VM token.
2. A service in the VM forwards that port to the host over vsock (libvirt) or the user-net gateway (Lima). The host opens no port on the VM network.
3. The host's proxy checks the token and the VM's `llm:` grant. With no grant, it answers 403. Otherwise it swaps in the real credential (your host pi login, or keys from `proxy.env`) and forwards the request to an allowlisted route.
4. `boxery revoke VM llm:X` takes effect on the next request. `rm` and lease resets revoke everything. `boxery proxy-log` shows which VM called what.

<details>
<summary>Proxy details</summary>

- **Token:** pi's config holds an unsigned fake JWT carrying `<vm>:<secret>` (pi needs a JWT shape). The host checks it against `~/.config/boxery/tokens.json`.
- **Grants:** read from `~/.config/boxery/edge/<vm>.json` on every request.
- **Headers:** the VM's `openai-organization` and `openai-project` are dropped. Only `proxy.env` sets them, so a VM can't bill another project.
- **Limits:** routes are allowlisted and size-limited, and WebSocket upgrades are refused (pi falls back to SSE).
- **Profiles:** each host profile runs its own proxy on its own port.
</details>

## GitHub Actions runners

[Runners](github-runners.md) run arbitrary workflow code as root in pool VMs.

- **Private repositories only.** On a public repo, a pull request from a fork can run its own code on your hardware. GitHub gives the same advice.
- **One job per VM.** Each runner takes exactly one job, then the VM resets to its clean image. Nothing carries over to the next job.
- **No grants.** Jobs get the same network as any pool VM and no LLM or other grants. Secrets come from GitHub Actions as usual.
- **The only GitHub credential in a VM is its one-job runner config.** The host's token (`runners.env`, mode `0600`) never enters a VM. Local runners use your `gh` login on your machine, and the host never sees it.
- **The runner version is pinned** by SHA-256 and doesn't self-update.
- **Anything in the clean image is visible to every job,** so don't put credentials there.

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

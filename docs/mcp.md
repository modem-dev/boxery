# MCP server

← [Docs](README.md)

The MCP server gives any MCP client (Claude Code, Cursor, opencode, Codex, …) the same `vm_*` tools as the [pi extension](pi-extension.md). It needs Node ≥ 22.13 and a configured controller (`boxery setup`).

There are two ways to run it:

| | Runs on | Transport | Good for |
|---|---|---|---|
| **A. stdio** (recommended) | your laptop | stdin/stdout | Full features. Grants and `vm_copy local:` use your laptop. |
| **B. HTTP** | the VM host | Streamable HTTP over Tailscale | Nothing to install on clients. `vm_copy local:` and `vm_sync` are off unless confined with `--copy-root`. |

## A. stdio on your laptop

The server runs locally and reaches VMs over the same ssh path as the CLI.

```bash
npx add-mcp boxery-vm
```

[add-mcp](https://github.com/neon-solutions/add-mcp) asks which clients to configure. Add `-g` for all projects, or `--args --vm --args demo` to set a default VM.

**Start a new session afterwards.** Claude Code loads MCP servers at startup (`claude mcp get boxery-vm` should say *Connected*). In pi, run `/reload`.

Or by hand, for any client:

```bash
claude mcp add boxery -- npx -y boxery-vm --vm demo
```

```json
{
  "mcpServers": {
    "boxery": { "command": "npx", "args": ["-y", "boxery-vm", "--vm", "demo"] }
  }
}
```

From a git checkout, use absolute paths (clients don't expand `~`): `"command": "node", "args": ["/abs/path/to/boxery/mcp/boxery-mcp.mjs"]`.

### Multiple hosts, one server

Start with `--host NAME`, or let the agent switch with `vm_manage {action:"host"}`. Every tool takes an optional `host`. See [named hosts](hosts.md#mcp-tools).

## B. Streamable HTTP on the host, over Tailscale

```bash
# on the host
export BOXERY_MCP_TOKEN=$(openssl rand -hex 32)
boxery-mcp --http 127.0.0.1:8765 --allow-user you@example.com
tailscale serve --bg --https=8765 http://127.0.0.1:8765     # tailnet only. Never `tailscale funnel`.

# on a client
claude mcp add --transport http boxery https://my-host.<tailnet>.ts.net:8765/mcp \
  --header "Authorization: Bearer $BOXERY_MCP_TOKEN"
```

The HTTP server runs on the host, next to the credentials boxery keeps out of VMs. So over HTTP, `vm_copy` refuses `local:` paths and `vm_sync` is off, unless you give the server a directory to confine them to:

```bash
boxery-mcp --http 127.0.0.1:8765 --allow-user you@example.com --copy-root ~/boxery-share
```

Inside `--copy-root`, `..` and symlinks can't escape. boxery's config, `~/.ssh`, `~/.gnupg` and `~/.pi` are refused even inside it. Copies from a VM can create files but never replace a local directory. VM-to-VM copies always work.

## Protocol features

The server supports MCP `2024-11-05` through `2026-07-28` over stdio, and through `2025-11-25` over HTTP. It uses newer features only with clients that negotiate them:

| Feature | What you get |
|---|---|
| Tool annotations | Read-only tools (`vm_info`, `vm_read`, `vm_screenshot`) are marked so clients can skip confirmation |
| Progress | Live output from `vm_bash` and long `vm_manage` calls, when the client sends a progress token |
| Elicitation | `vm_grant` asks you to approve in the client's own dialog. Other clients get the `boxery grant` command to run ([Agents can ask](grants.md#agents-can-ask)) |
| Structured output | `vm_jobs` and `vm_info` return `structuredContent` too |
| Events (experimental) | The agent is told [when a background job ends](#be-told-when-a-job-ends). stdio only |
| MCP Apps | [`vm_view`](#live-desktop-view), the live desktop |

## Live desktop view

In clients that support [MCP Apps](https://modelcontextprotocol.io/extensions/apps) (the `io.modelcontextprotocol/ui` extension), the server adds `vm_view`. Ask the agent to show you a VM, and its desktop appears inside the chat:

- It refreshes about twice a second while it is on screen, and pauses when you scroll away, switch windows, or leave it alone for 10 minutes.
- **Take control** sends your clicks, scrolling and keys to the VM. Cmd/Ctrl+V types your local clipboard. On a Mac, Cmd shortcuts arrive as Ctrl.
- **Release control** tells the agent the desktop changed, so it takes a fresh screenshot before acting.
- **Fullscreen** appears when the client supports it.

Frames and input go through ordinary tool calls (`vm_view_frame`, `vm_click`, …), so it works over stdio and HTTP and your client's approval rules apply. Clients that don't advertise MCP Apps don't see `vm_view`. Pass `--ui` to offer it anyway. Outside a chat, use `boxery desktop NAME`.

## Background jobs

Use `vm_jobs` for long commands instead of holding a `vm_bash` call open:

```json
{"action":"start","command":"pnpm test","cwd":"app"}
{"action":"list"}
{"action":"logs","job":"job-20261101-120000-a1b2c3","lines":200,"stripAnsi":true}
{"action":"wait","job":"job-20261101-120000-a1b2c3","timeout":60}
{"action":"kill","job":"job-20261101-120000-a1b2c3"}
```

These are the same jobs as `boxery run --bg` ([CLI](cli.md#background-command-jobs)).

| Action | Returns |
|---|---|
| `start` | `{id, state, cwd}`. `cwd` is relative to `~/project` |
| `list` | Job records, as in [`boxery jobs --json`](cli.md#boxery-jobs-name---json) |
| `wait` | The record plus the last 20 lines. A non-zero exit is a tool error, a timeout isn't. `timeout` defaults to 60 s (max 600), so call it again for long jobs |
| `logs` | The tail: 200 lines by default, at most 2000 lines or 50 KB |
| `kill` | SIGTERM to the job's process group, then SIGKILL after `grace` seconds (default 5) |

Cancelling a call only stops watching. The job keeps running.

### Be told when a job ends

Instead of waiting, an agent can subscribe to `job.finished` and be woken when the job ends. This uses [MCP Events](https://modelcontextprotocol.io/extensions/events/overview), which is experimental here and in clients, and works only when the server runs over stdio.

In Claude Code (2.1.345 or later, [requirements](https://code.claude.com/docs/en/mcp#mcp-events)), turn events on when you start it:

```bash
CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1 claude
```

Then ask for it, and approve the subscription:

> Run the full test suite in the VM as a background job, subscribe to job.finished for it, and tell me what failed when it ends.

The event says which job ended, its state and its exit code. It leaves out the command and its output, since the agent may act on it while you're away; it reads the output with `vm_jobs logs`.

<details>
<summary>Details</summary>

- Subscription arguments are `vm`, `job` and, for a VM on another host, `host`. There is one event per subscription, sent at once if the job has already ended.
- A [leased VM](#pool-leases) is kept until the job ends, even if the agent is idle. After that the lease lasts its usual `ttl`. Don't subscribe to a job that never ends, such as a server.
- If the VM stops or the connection drops, boxery keeps trying for about half an hour, then ends the subscription so a leased VM isn't held for nothing. It also ends if the VM is removed or its lease is lost. Claude Code tells the agent only that the server refused the request, so it has to look up what happened to the VM.
- If Claude Code lists no events, it may have remembered that an older boxery didn't support them. Start it once with `MCP_PROTOCOL_NEGOTIATION=auto` as well.

</details>

## Pool leases

`vm_lease` leases VMs from the host's [shared pool](pool.md):

```json
{"action":"acquire","ttl":1800,"wait":60}
{"action":"list"}
{"action":"renew","ttl":3600}
{"action":"release"}
```

`acquire` waits up to `wait` seconds for a free VM, leases it for `ttl` seconds (default 1800, max 8 hours) and makes it the current VM.

The server renews leases while the session is in use, and releases them when it ends. In use means that the agent works, [waits to be told a job ended](#be-told-when-a-job-ends), or has asked you for a [grant](grants.md#agents-can-ask) you haven't answered yet. A released VM resets to its clean image, so copy out anything you need first. If an HTTP client vanishes without closing its session, the lease expires and the host resets the VM.

<details>
<summary>Details</summary>

- A grant prompt can be answered for an hour. If the client drops it without an answer, the session's leases are still kept until that hour is over, or the session ends.
- If a VM's lease ended while you were asked, your approval does nothing: the VM may be someone else's by then. The agent is told to lease a VM and ask again.

</details>

## Atomic file edits

`vm_edit` replaces exact text in a file inside the VM, atomically: it writes a new file and renames it into place, so the original is never half-written. Concurrent `vm_edit` calls take turns, and an edit fails if another one removed the text it was matching. Other programs writing the same file can still race it.

If a call times out or is cancelled, the edit may or may not have happened. Read the file again before retrying.

## Options

| Flag | |
|---|---|
| `--host NAME` | Registered startup host (otherwise the controller default). Each HTTP session keeps its own host and VM. |
| `--vm NAME` | Default VM. Without it, the model picks one with `vm_manage {action:"use"}`, and tools fail closed when no `vm` is given. |
| `--http ADDR:PORT` | Serve Streamable HTTP at `/mcp` instead of stdio. Each MCP session keeps its own current VM. |
| `--token-file PATH` | Bearer token from a file instead of `$BOXERY_MCP_TOKEN` |
| `--copy-root DIR` | Allow `vm_copy` `local:` paths and `vm_sync` checkouts, confined to `DIR` (see [B](#b-streamable-http-on-the-host-over-tailscale)). Over HTTP, both are refused without it. |
| `--allow-user LOGIN` | Also require this `Tailscale-User-Login` header (set by `tailscale serve`). Loopback binds only. Can be repeated. |
| `--allow-origin ORIGIN` | Accept requests with this `Origin`. Foreign origins are rejected by default. |
| `--no-auth` | Skip the bearer token. **Local testing only:** refused unless `--http` binds loopback (`127.0.0.1`, `::1`, `localhost`). |
| `--ui` | Offer `vm_view` even to clients that don't advertise MCP Apps support |

## Testing

```bash
mcp/test-mcp.sh VM      # protocol test (stdio + HTTP) against a live VM
```

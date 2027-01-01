# pi extension

← [Docs](README.md)

The boxery extension for [pi](https://pi.dev). pi runs on your laptop with your own login and extensions, and gets `vm_*` tools for working in VMs. These are the same tools as the [MCP server](mcp.md), plus `--vm` flags, `/vm` commands, and throwaway VMs that last as long as the session.

pi's own `bash`, `read`, `write` and `edit` still work on your laptop, so the agent can work on both sides.

## Install

```bash
pi install npm:boxery-vm            # or, for one session: pi -e npm:boxery-vm
pi install ~/boxery              # from a git checkout
```

Requires a configured controller (`boxery setup …`, see [Install](install.md)).

## Pick a VM

```bash
pi --vm demo                     # current VM "demo" (created if missing)
pi --vm new                      # throwaway VM, deleted when the session ends
pi --vm pool                     # lease a VM from the shared pool (see pool.md)
pi --vm pool --vm-ttl 3600       # lease length in seconds; renewed automatically while pi runs
pi --vm demo --vm-grant ssh-agent,env:GH_TOKEN,file:.env
pi                               # no current VM; the agent can still create one with vm_manage
```

### Hosts

pi starts on your default [host](hosts.md), or `--vm-host NAME`, and stays there for the session:

```bash
pi --vm-host hornet --vm demo
```

- `/vm host` lists hosts, and `/vm host NAME` switches (this clears the current VM).
- Every `vm_*` tool takes an optional `host`. The status line shows `HOST/NAME` once you have several.
- `pi --continue` resumes on the same host and VM.

Throwaway VMs and leases are given back as soon as they stop being current: when you quit, run `/new`, `/resume` or fork, or switch VMs.

## Tools

| Tool | |
|---|---|
| `vm_bash`, `vm_read`, `vm_write`, `vm_edit` | Shell and files in the VM, with the same behaviour as pi's built-ins. Relative paths start in `/home/agent/project` |
| `vm_copy` | Streaming [file transfers](copy.md) between `local:path`, `NAME:path`, or a bare path (= current VM). Works VM to VM too. |
| `vm_sync` | Push the local git checkout into the VM so its tree matches exactly ([sync](sync.md)) |
| `vm_jobs` | Background jobs (`start` · `list` · `logs` · `wait` · `kill`) for long commands like test suites. Same as `boxery run --bg` ([CLI](cli.md#background-command-jobs)); details in [MCP](mcp.md#background-jobs). |
| `vm_screenshot` | Screenshot of the XFCE desktop, downscaled to 1280 px (clicks are scaled back) |
| `vm_click`, `vm_type`, `vm_key`, `vm_scroll` | Computer use via xdotool on `:1` |
| `vm_browser` | Playwright code against Chrome on the desktop over CDP. Watch it live with `/vm desktop`. |
| `vm_grant` | Ask you for a [grant](grants.md#agents-can-ask) in a confirm dialog |
| `vm_lease` | Pool leases: `acquire` · `renew` · `release` · `list`. Renewed while pi runs, released when the session ends. See [Pool leases](mcp.md#pool-leases). |
| `vm_manage` | Create and change VMs: `new` · `fork` · `rm` · `start` · `stop` · `auto-delete` · `set-agent` · `resize` · `snap` · `revert` · `use` · `build-base`, plus [host](hosts.md#mcp-tools) actions. `new` and `fork` take a [shape](shapes.md) |
| `vm_info` | Read-only lookups: `list` · `shapes` · `grants` · `snaps` · `images` · `version` · `hosts` · `capabilities` · `host_stats` |

Every tool takes an optional `vm` (default: the current one), so one agent can work across several VMs at once.

## Commands

| Command | |
|---|---|
| `/vm` | Show the current VM |
| `/vm use NAME` | Switch to NAME (created if missing) |
| `/vm new [NAME]` | New VM. Without a name, it's a throwaway. |
| `/vm pool` | Lease a VM from the shared pool |
| `/vm off` | No current VM (releases a lease, removes a throwaway) |
| `/vm ls` · `/vm rm NAME` | List / remove VMs |
| `/vm host [NAME]` | List the registered hosts, or switch to NAME (no current VM afterwards) |
| `/vm desktop [NAME]` | Open the desktop in your browser |
| `/vm grant SPEC…` · `/vm revoke SPEC…` · `/vm grants` | Manage [grants](grants.md) for the current VM |

## Tips

- **Watch the agent work:** `/vm desktop` opens noVNC in your browser. `vm_browser` drives the same Chrome you see.
- **Checkpoints:** ask the agent to `vm_manage snap` before something risky, then `revert` if it goes wrong. A snapshot takes about a second.
- **Try things in parallel:** `vm_manage {action:"fork", vm:"demo", to:["try-a","try-b","try-c"]}` copies the VM, mid-task, into three independent VMs. The agent works on each with `vm`, keeps the winner and removes the rest. The system prompt suggests this.
- **Long jobs:** to keep a task running after your laptop sleeps, start an in-VM agent with `boxery prompt NAME "…"`, or a plain command with `boxery run --bg NAME …` ([CLI](cli.md#background-command-jobs)). The agent can do the same with `vm_jobs`.

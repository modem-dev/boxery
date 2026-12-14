# File transfers with `vm_copy` and `boxery cp`

← [Docs](README.md)

`vm_copy` copies a file or directory between your machine and a VM, or between two VMs. It runs once per call: there's no background sync. `boxery cp FROM TO` is the same code from the CLI ([reference](cli.md#files)).

For a git checkout, use [`vm_sync`](sync.md) instead. It sends only what changed and checks that the trees match.

```json
{"from":"local:./my-repo","to":"demo:project-copy"}
{"from":"alpha/demo:build.zip","to":"beta/worker:build.zip"}
{"from":"demo:screenshot.png","to":"local:./screenshot.png"}
```

## Locations

| Location | Means |
|---|---|
| `local:/path` | The machine running the tools or MCP server (not always your laptop) |
| `VM:/path` | A VM on the selected host |
| `HOST/VM:/path` | A VM on a named [host](hosts.md#copy-locations-and-local) |
| bare path | The current VM (in the CLI, a local path) |

Relative VM paths start in `/home/agent/project`, and `~` is `/home/agent`. An HTTP MCP server refuses `local:` unless it was started with `--copy-root DIR` ([MCP](mcp.md#b-streamable-http-on-the-host-over-tailscale)).

## Where things land

- **Destination is an existing directory:** the source goes inside it under its own name, merged with what's there.
- **Anything else:** the destination becomes the new name.

Symlinks and file modes are kept. macOS AppleDouble files are left out.

## How it works

The archive streams through the machine running the tools, even VM to VM. Nothing is buffered in full, so there's no size limit beyond disk space.

The destination unpacks into a hidden staging directory and only publishes once both ends finish cleanly. A brand-new path is published with a rename. Merging into an existing directory uses `cp -a` and isn't atomic: a failure partway can leave that directory half-updated.

## If a copy fails

Cancelling stops both ends and removes the staging directories. If boxery can't confirm cleanup (a VM went away, ssh timed out, the tool was killed), it reports **Cleanup incomplete**. Look for leftover `.boxery-copy-*` directories in or beside the destination, or in the source VM's `/tmp`, and remove them before retrying. Some files may already be in place.

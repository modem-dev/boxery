# Pushing a checkout with `vm_sync` and `boxery sync`

← [Docs](README.md)

`vm_sync` makes a VM's copy of a git checkout match yours exactly: the same commit plus your staged, unstaged and untracked changes. Edit locally, sync, then run in the VM. The VM doesn't need GitHub access. It only pushes, and there's no watch mode.

```bash
boxery sync demo                          # the checkout you're in → demo:~/project
boxery sync demo --from ../api --to ~/api # another checkout → demo:~/api
boxery sync demo --json                   # the result as JSON
```

```json
{"vm":"demo"}
{"vm":"demo","from":"../api","to":"~/api"}
```

`from` is a local directory in the checkout (default: the current directory). The whole repository is synced. `to` is the VM directory (default `~/project`).

## What it does

1. **Snapshot:** your working state (what `git add -A` would stage) becomes one commit. Your index, refs and stash aren't touched.
2. **Push:** it pushes over the VM's ssh connection, sending only the objects the VM is missing. No hooks run, and no git remote is contacted. A second sync with no changes sends nothing.
3. **Swap:** the VM's working directory switches to the snapshot. Only changed paths are rewritten. Ignored files like `node_modules` and build output stay. `git status` in the VM shows the same changes as locally.
4. **Check:** both sides hash their working tree and compare.

```text
synced 3f2a9c1 + 2 modified, 1 untracked, 0 deleted → demo:/home/agent/project · tree matches
```

When a lockfile (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `bun.lock`) changes, the result says so (`lockfile_changed`). Sync installs nothing, so run your install step.

## When it refuses

It refuses, and changes nothing in the VM, when:

- **The VM has changes of its own.** Edits in the VM since the last sync would be overwritten, so it lists them. Commit and bring them back, or discard them.
- **The checkout contains a credential file** (`.env`, `.npmrc`, private keys, `auth.json`, …), now or anywhere in the history it would push. Add it to `.gitignore` and use a [grant](grants.md) instead. Ignored files are never synced.
- **An ignored file in the VM would be overwritten,** or files in the VM stop being ignored. The error lists the paths to remove.
- **`to` isn't a fresh or synced repository:** it's a non-empty directory that isn't a git repo, or it's nested inside another checkout.
- **The local path isn't a usable checkout:** no commits, or a shallow or partial clone. Use [`vm_copy`](copy.md) for plain files.

## Cancellation and failure

Cancelling before the push finishes leaves the VM unchanged. Once the swap starts it always finishes or rolls back, even if the connection drops. If the VM crashes mid-swap, the next sync cleans up. Two syncs into one checkout take turns.

## Limits

- Needs git 2.31+ on both sides (boxery's images have it).
- Submodules arrive as commit ids, and Git LFS files as pointers.
- Ignore rules that exist only on your machine (`.git/info/exclude`, `core.excludesFile`) aren't sent. Put them in `.gitignore`, or the VM's build output looks like VM changes.
- Only git's file modes are carried, not owners or timestamps.
- Over HTTP MCP, sync needs `--copy-root` ([MCP](mcp.md#b-streamable-http-on-the-host-over-tailscale)).

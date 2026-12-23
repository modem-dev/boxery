# Grants

← [Docs](README.md)

By default a VM can't reach anything on your machine, including LLM providers. A **grant** gives one VM access to one thing: an LLM provider, an HTTPS API, your ssh-agent, an env var, or a file. You control grants from your machine, per VM. They're off by default.

```bash
boxery access grant demo llm:chatgpt                              # LLM access through the host proxy: chatgpt | openai | anthropic | ollama
boxery access grant demo github                                   # git clone/push + GitHub API over https; the token never enters the VM
boxery access grant demo github --readonly                        # …clone/fetch and API reads only
boxery access grant demo http:registry.npmjs.org --cmd 'npm token get'   # any HTTPS API (bearer by default)
boxery access grant demo http:api.example.com --auth header:X-Api-Key --cmd 'pass show example'
boxery access grant demo ssh-agent                                # git over ssh (git@github.com:…) with your keys
boxery access grant demo env:GH_TOKEN --cmd 'gh auth token'       # value from a command…
boxery access grant demo env:NPM_TOKEN                            # …or from your current environment
boxery access grant demo file:.env                                # → /home/agent/project/.env
boxery access grant demo file:~/.npmrc=.npmrc                     # remote paths are relative to /home/agent
boxery access ls demo                                             # saved kinds and settings, without fetching values
boxery access revoke demo env:GH_TOKEN                            # or: access revoke demo all
```

`access ls` shows what's granted without fetching any values. It shows `--cmd` text as written, so don't put secrets directly in a command.

You can also grant at creation time, or from pi:

```bash
boxery new web --grant ssh-agent --grant file:.env
pi --vm demo --vm-grant llm:chatgpt,ssh-agent,env:GH_TOKEN,file:.env
/vm grant env:GH_TOKEN                                # inside pi, for the current VM
```

## Confirmation

Adding a grant asks you first. The prompt shows what's granted, where it lands, and how to revoke it. The CLI reads your answer from the terminal (`/dev/tty`), not stdin, so piping `yes` doesn't work. The default is No. Without a terminal it fails and prints the command for you to run.

Listing, revoking and re-applying existing grants don't ask. In pi, `/vm grant` and `--vm-grant` use pi's confirm dialog, and agents use [`vm_grant`](#agents-can-ask).

### Headless automation

For cron, CI or pool setup, add this line to the host profile's `config` (`~/.boxery/profiles/HOST/config`):

```sh
GRANT_CONFIRM=off
```

**Then any agent with a shell can add grants for that profile without asking you.** It's a file setting only. There's no flag or environment variable for it. It doesn't affect pi or MCP dialogs. Re-running `setup` rewrites the file.

Confirmation is friction, **not a security boundary**: an agent running as you can fake a terminal or edit your config.

## Agents can ask

Through the supported grant front-ends, an agent can ask you for access rather than silently adding it. When work in a VM fails for lack of access (`pnpm install` gets a 401, git wants credentials), the `vm_grant` tool asks you in a prompt:

```text
Give VM "demo" on host "hornet" access to:

file: ~/Library/Preferences/pnpm/auth.ini
  → in the VM: ~/.config/pnpm/auth.ini
Its contents are copied into the VM's memory (tmpfs, never its disk or snapshots). Anything running in the VM can read it.

Revoke any time: boxery --host hornet revoke demo file:/Users/you/Library/Preferences/pnpm/auth.ini

The agent's reason: "pnpm install got a 401 from the registry"
```

If you decline, nothing changes and the agent is told not to ask again.

- **The prompt comes from boxery, not the agent:** an MCP [elicitation](https://modelcontextprotocol.io/specification/2025-06-18/client/elicitation) or a pi dialog. A client that can't show one gives the agent the `boxery grant …` command to pass on to you.
- **Agents can ask for** `llm:`, `github`, `ssh-agent`, `env:VAR` and `file:`. They can't ask for `http:` grants or `--cmd` (both run commands on your machine), files under `~/.ssh`, `~/.gnupg`, `~/.pi` or boxery's config, or `env:BOXERY_*`.
- **Files are granted by their real path,** so changing where a symlink points later changes nothing.
- **The agent's reason is shown last.** Judge the request by the lines above it. Claude Code folds long prompts, so expand it.

Grants belong to a host, so a VM on another [host](hosts.md) starts with none. Use grants to give it credentials. Don't copy credentials in with `vm_copy`, because that puts them on disk and in snapshots.

`fork --grants` re-checks every grant and asks again for each new VM.

## How it works

| Grant | How it reaches the VM | VM can read the secret? |
|---|---|---|
| `llm:PROVIDER` | The host proxy adds your credential to each request | No |
| `http:HOST`, `github` | The host proxy adds the header. git and npm are pointed at it automatically | No |
| `ssh-agent` | ssh agent forwarding, for that VM only | No, but it can ask your agent to sign while you're connected |
| `env:VAR`, `file:` | Pushed into memory in the VM (tmpfs), never its disk | Yes |

- **Changes apply right away.** Grants are re-applied on `grant`, `revoke`, `new`, `start`, `revert`, `ssh` and when pi selects the VM, and revoked values are deleted. Proxy grants take effect on the next request.
- **`http:` and `github`:** `git clone https://github.com/you/private` just works, as does `curl "$BOXERY_EDGE/api.github.com/user"`. `--readonly` allows only reads and fetches. `--auth` is `bearer` (default), `basic:USER` or `header:NAME`. The `gh` CLI isn't routed yet, so use `curl` or an `env:GH_TOKEN` grant.
- **`ssh-agent` and background jobs:** jobs (`run --bg`, `vm_jobs`) outlive your connection, so they don't get the agent. Use a `github` grant for git in jobs.
- **`env:`** values are set in login shells and `vm_bash`. **`file:`** grants are symlinked into place and git-ignored.
- If a grant is saved but fails to apply (ssh dropped, say), boxery says **saved but not fully applied**. Fix the error and run the command again.

## What to grant

> [!WARNING]
> Whatever runs in the VM can read or copy anything you grant it. The agent has root there.

Grant **dev-scoped, revocable** credentials, such as a fine-grained GitHub token or a dev `.env`. Never grant production secrets. For HTTP APIs, prefer `http:`/`github` grants: the VM can *use* the credential while the grant lasts, but never *holds* it. That's the same pattern as LLM keys ([Security](security.md#credential-proxy)). APIs can still echo request headers back in a response, so only grant APIs you trust.

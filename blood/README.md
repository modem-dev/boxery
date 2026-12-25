# boxery in Blood

An experiment: `boxery-host`, `boxery`, the credential proxy and the MCP server written in [Blood](https://blood-lang.org), as one native program. It lives beside the Node code and replaces none of it. The store, config files, output and exit codes are meant to be the same, so either can be used on one `~/.config/boxery`.

## Build it

You need Blood 0.0.22, the version `package.blood` pins. Its installer needs the version spelled out (`--version 0.0.22`).

```bash
cd blood
blood build boxery.host.main --release -o bin/boxery
```

The program reads the Bash backends, image layers and guest scripts from the checkout: `BOXERY_ROOT`, or two directories up from the binary.

## Test it

`test.sh` copies the checkout to a scratch directory, puts the entry points in `shims/` over the Node ones, and runs boxery's own tests there, unchanged.

```bash
blood/test.sh                                   # every shell test
blood/test.sh logic/host-output.sh mcp.test.mjs # some tests
blood/test.sh ../../blood/tests/host-upgrade.sh # upgrade, with this port's "broken release"
cd blood && blood test host/upgrade_tests.blood
```

`linux/host-upgrade.sh` fails as it stands: it edits the Node host's source to make a broken release. `tests/host-upgrade.sh` is that script with only its setup changed. Tests that import Node modules check those modules, not this program.

These fail for reasons that aren't behaviour:

| Test | Why |
| --- | --- |
| `frontends`: front ends never run the CLI | reads the source text and finds `BOXERY_BIN` in a shim |
| `jobs`: background jobs | expects the name of a missing Node file in an error |
| `grants`: `ls --json` when the grant lookup fails | puts a fake `node` on PATH, which this never runs |
| `mcp`: two `vm_copy` tests | the Node server fails them too where this was tried (as root, in a container) |

## Measurements

Linux x86-64, 4 cores, release build, stub VMs, medians. Commands go through the same Bash entry points.

| | Node | Blood |
| --- | --- | --- |
| `boxery-host leases` | 59 ms, 49 MiB peak | 5.5 ms, 6 MiB peak |
| `boxery-host ls --json` | 104 ms | 46 ms |
| `boxery ls`, local host | 162 ms | 52 ms |
| `boxery-host new`, boxery's own share | 240 ms | 101 ms |
| MCP server, idle | 53 MiB | 8 MiB |
| MCP `vm_bash` | 16 ms | 17 ms |
| Proxy, idle | 50 MiB | 6 MiB |
| Proxy, one request to a local upstream | 1.7 ms | 6.4 ms |
| On disk | 1.4 MB, plus Node (124 MB) | 8.9 MB more, per platform |

The proxy is slower because each request starts `curl`. Blood's own TLS is unaudited, and this path carries credentials.

## What is different

- **It has to be compiled**, once per platform. `boxery-host upgrade` on a git checkout builds the new version and keeps the old binary for a rollback. Only Linux x86-64 has been built and run.
- **Node is still needed** for the pi extension, the job helper that runs in VMs, and the boat and OpenShell backends. `connect`, the backends and the guest scripts stay in Bash.
- **Each MCP tool call is its own process**, so a call that crashes can't take the server with it.
- **The proxy answers `Expect: 100-continue`** (what curl sends with a large upload). The Node proxy answers such requests with a 502.
- **Compressed upstream responses** pass through as they are; the Node proxy unpacks them.

Blood is pre-alpha. Two of its traits cost time here: slicing a string inside a UTF-8 character stops the program instead of failing, and a store connection opened while another process switches the file to WAL answers "busy" for good.

## Layout

`base/` is JSON, processes, files and SQL. `host/`, `proxy/`, `core/`, `cli/` and `mcp/` match the directories they port. `mcp/table.blood` is generated from the Node server by `tools/mcp-table.mjs`.

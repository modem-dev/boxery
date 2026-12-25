// Writes mcp/table.blood from core/boxery-tools.mjs: the tools' names, descriptions and schemas are product
// surface, kept once. The replacement function vm_edit sends to the VM comes along, being JavaScript either way.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { applyEdits } from "../../core/boxery-core.mjs";
import { TOOLS } from "../../core/boxery-tools.mjs";

const server = new URL("../../mcp/boxery-mcp.mjs", import.meta.url);
const quote = (/** @type {string} */ s) => `"${s.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("$", "$$$$").replaceAll("\n", "\\n").replaceAll("\t", "\\t")}"`;
// The Node server's own tools/list, with everything a client can ask for, plus noVm (the tool gets every argument,
// `vm` included). It needs a registered host to start.
const home = mkdtempSync(path.join(tmpdir(), "boxery-table-"));
mkdirSync(path.join(home, "host-registry"));
for (const f of ["config", "ssh_config"]) writeFileSync(path.join(home, f), "");
writeFileSync(path.join(home, "default-host"), "local\n");
writeFileSync(path.join(home, "host-registry/local"), `${home}\n`);
const ask = [{ id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } }, { id: 2, method: "tools/list" }, { id: 3, method: "resources/list" }];
const said = execFileSync(process.execPath, [server.pathname, "--ui"], { input: ask.map((m) => `${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`).join(""), env: { ...process.env, BOXERY_HOME: home }, stdio: ["pipe", "pipe", "ignore"] })
	.toString().trim().split("\n").map((l) => JSON.parse(l));
rmSync(home, { recursive: true });
const noVm = new Set(TOOLS.filter((t) => t.noVm).map((t) => t.name));
const table = said[1].result.tools.map((/** @type {any} */ t) => ({ ...t, noVm: noVm.has(t.name) }));
const source = readFileSync(server, "utf8").split("\n");
const help = source.slice(1, source.findIndex((l, i) => i > 0 && !l.startsWith("//"))).map((l) => l.replace(/^\/\/ ?/, "")).map((l) => l.replace("No dependencies; Node >= 22.13. ", "")).join("\n");
writeFileSync(new URL("../mcp/table.blood", import.meta.url), `/// The tools as the Node server lists them, as JSON, its view resource and its help. Generated: \`node blood/tools/mcp-table.mjs\`.
namespace boxery.mcp

pub const TABLE: str = ${quote(JSON.stringify(table))}
pub const VIEW_RESOURCE: str = ${quote(JSON.stringify(said[2].result.resources[0]))}
pub const HELP: str = ${quote(help)}
pub const APPLY_EDITS: str = ${quote(applyEdits.toString())}
`);

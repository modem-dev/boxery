#!/usr/bin/env node
// Runs the Blood MCP server in this process's place, for what starts mcp/boxery-mcp.mjs with Node.
import { realpathSync } from "node:fs";
import path from "node:path";
const root = path.join(path.dirname(realpathSync(import.meta.filename)), "..");
const bin = process.env.BOXERY_BIN ?? path.join(root, "blood/bin/boxery");
process.execve(bin, [bin, "mcp", ...process.argv.slice(2)], { ...process.env, BOXERY_ROOT: root, BOXERY_SELF: bin });

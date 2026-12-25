#!/usr/bin/env node
// Runs the Blood proxy in this process's place, for what starts proxy/boxery-proxy.mjs with Node.
import path from "node:path";
const bin = process.env.BOXERY_BIN ?? path.join(import.meta.dirname, "../blood/bin/boxery");
process.execve(bin, [bin, "proxy"], process.env);

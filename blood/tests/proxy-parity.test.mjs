// Sends the same raw requests to the Node proxy and the Blood one and compares the answer and what the
// upstream saw. Needs bin/boxery. Offline: a fake upstream on 127.0.0.1.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "../..");
const conf = mkdtempSync(path.join(tmpdir(), "boxery-parity-"));
let seen = [];
let aborted = 0;
const kids = [];
const ports = {};
const upstream = http.createServer((rq, rs) => {
	let b = "";
	rq.on("data", (c) => (b += c.length > 200 ? `<${c.length}>` : c));
	rs.on("close", () => { if (!rs.writableFinished) aborted++; });
	rq.on("end", () => {
		seen.push({ method: rq.method, url: rq.url, body: b, auth: rq.headers.authorization, x: rq.headers["x-a"] });
		if (rq.url.includes("sse")) { rs.writeHead(200, { "content-type": "text/event-stream" }); rs.write("data: 1\n\n"); if (!rq.url.includes("hang")) setTimeout(() => rs.end("data: 2\n\n"), 300); return; }
		if (rq.url.includes("cut")) { rs.writeHead(200, { "content-length": "100" }); rs.write("abc"); setTimeout(() => rs.destroy(), 50); return; }
		if (rq.url.includes("none")) return rs.writeHead(204).end();
		rs.end("ok");
	});
});
before(async () => {
	await new Promise((r) => upstream.listen(0, "127.0.0.1", () => r()));
	mkdirSync(path.join(conf, "edge"));
	writeFileSync(path.join(conf, "tokens.json"), JSON.stringify({ demo: "s" }));
	writeFileSync(path.join(conf, "edge/demo.json"), JSON.stringify({ llm: ["ollama", "openai"], hosts: { "a.dev": { headers: { authorization: "K" } } } }));
	const up = `http://127.0.0.1:${upstream.address().port}`;
	for (const [name, argv] of Object.entries({ node: [process.execPath, path.join(ROOT, "proxy/boxery-proxy.mjs")], blood: [path.join(ROOT, "blood/bin/boxery"), "proxy"] })) {
		const probe = net.createServer();
		ports[name] = await new Promise((r) => probe.listen(0, "127.0.0.1", () => r(probe.address().port)));
		await new Promise((r) => probe.close(r));
		kids.push(spawn(argv[0], argv.slice(1), { stdio: "ignore", env: { PATH: process.env.PATH, HOME: conf, BOXERY_CONF: conf, BOXERY_PROXY_PORT: String(ports[name]), OLLAMA_URL: up, BOXERY_OPENAI_URL: up, BOXERY_EDGE_UPSTREAM: up, OPENAI_API_KEY: "sk", BOXERY_PROXY_MAX_BODY: "100000" } }));
		for (let i = 0; i < 100; i++) {
			if ((await raw(name, "GET /healthz HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n").catch(() => "")).includes("200")) break;
			await new Promise((r) => setTimeout(r, 30));
		}
	}
});
after(() => { for (const k of kids) k.kill(); upstream.closeAllConnections(); upstream.close(); rmSync(conf, { recursive: true }); });

/** Send TEXT, read until the end (or MS). */
const raw = (name, text, ms = 3000) => new Promise((resolve, reject) => {
	const s = net.connect(ports[name], "127.0.0.1", () => s.write(text));
	let out = "";
	const t = setTimeout(() => s.destroy(), ms);
	s.on("data", (d) => (out += d));
	s.on("error", (e) => (out ? resolve(out) : reject(e)));
	s.on("close", () => { clearTimeout(t); resolve(out); });
});
const A = "Host: x\r\nAuthorization: Bearer demo:s\r\nConnection: close\r\n";
const statuses = (/** @type {string} */ r) => [...r.matchAll(/HTTP\/1\.1 (\d+)/g)].map((m) => m[1]).join(",");

const same = {
	"dot segments can't leave the allowlist": `GET /openai/v1/models/../../admin HTTP/1.1\r\n${A}\r\n`,
	"encoded dot segments": `GET /openai/v1/models/%2e%2e/%2E./admin HTTP/1.1\r\n${A}\r\n`,
	"dot segments that resolve to an allowed path": `GET /x/../openai/./v1/models HTTP/1.1\r\n${A}\r\n`,
	"backslashes": `GET /openai\\v1\\models HTTP/1.1\r\n${A}\r\n`,
	"absolute-form target": `GET http://evil.example/openai/v1/models?a=1 HTTP/1.1\r\n${A}\r\n`,
	"authority in the path": `GET //evil/openai/v1/models HTTP/1.1\r\n${A}\r\n`,
	"query characters": `GET /openai/v1/models?q='a"b<c>%20#frag HTTP/1.1\r\n${A}\r\n`,
	"empty query": `GET /openai/v1/models? HTTP/1.1\r\n${A}\r\n`,
	"trailing slash": `GET /openai/v1/models/ HTTP/1.1\r\n${A}\r\n`,
	"chunked body": `POST /openai/v1/responses HTTP/1.1\r\n${A}Transfer-Encoding: chunked\r\n\r\n3;x=y\r\nabc\r\n2\r\nde\r\n0\r\nT: 1\r\n\r\n`,
	"bad chunk size": `POST /openai/v1/responses HTTP/1.1\r\n${A}Transfer-Encoding: chunked\r\n\r\nzz\r\nabc\r\n0\r\n\r\n`,
	"two framings (smuggling)": `POST /openai/v1/responses HTTP/1.1\r\n${A}Content-Length: 4\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n`,
	"two lengths": `POST /openai/v1/responses HTTP/1.1\r\n${A}Content-Length: 4\r\nContent-Length: 5\r\n\r\nabcde`,
	"negative length": `POST /openai/v1/responses HTTP/1.1\r\n${A}Content-Length: -4\r\n\r\nabcd`,
	"space before a header's colon": `GET /openai/v1/models HTTP/1.1\r\n${A}X-A : 1\r\n\r\n`,
	"repeated header": `GET /openai/v1/models HTTP/1.1\r\n${A}X-A: 1\r\nX-A: 2\r\n\r\n`,
	"second authorization is ignored": `GET /openai/v1/models HTTP/1.1\r\n${A}Authorization: Bearer nope\r\n\r\n`,
	"control character in a header": `GET /openai/v1/models HTTP/1.1\r\n${A}X-A: a\x01b\r\n\r\n`,
	"websocket upgrade": `GET /openai/v1/responses HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
	"not HTTP": "hello\r\n\r\n",
	"declared body over the limit": `POST /openai/v1/responses HTTP/1.1\r\n${A}Content-Length: 200000\r\n\r\n`,
	"no body on POST": `POST /openai/v1/responses HTTP/1.1\r\n${A}\r\n`,
	"HEAD": `HEAD /edge/demo:s/a.dev/x HTTP/1.1\r\n${A}\r\n`,
	"PUT through the edge": `PUT /edge/demo:s/a.dev/x%20y/%7Bz HTTP/1.1\r\n${A}Content-Length: 2\r\n\r\nhi`,
	"DELETE through the edge": `DELETE /edge/demo%3As/a.dev/x HTTP/1.1\r\n${A}\r\n`,
	"edge without a path": `GET /edge/demo:s/a.dev HTTP/1.1\r\n${A}\r\n`,
	"edge dot segments change the host": `GET /edge/demo:s/a.dev/../b.dev/x HTTP/1.1\r\n${A}\r\n`,
	"curl globs and quotes stay literal": `GET /edge/demo:s/a.dev/[1-3]{a,b}"\\x HTTP/1.1\r\n${A}\r\n`,
	"204": `GET /edge/demo:s/a.dev/none HTTP/1.1\r\n${A}\r\n`,
	"two requests on one connection": `GET /healthz HTTP/1.1\r\nHost: x\r\n\r\nGET /openai/v1/models HTTP/1.1\r\n${A}\r\n`,
	"HTTP/1.0": `GET /openai/v1/models HTTP/1.0\r\n${A}\r\n`,
};
for (const [name, text] of Object.entries(same))
	test(name, async () => {
		const got = {};
		for (const who of ["node", "blood"]) { seen = []; const r = await raw(who, text); got[who] = { status: statuses(r), seen }; }
		assert.deepEqual(got.blood, got.node);
	});
// The Node proxy passes `Expect` to fetch, which refuses it, and answers 502.
test("blood: a client that waits for 100 Continue gets it, and its request goes through", async () => {
	const r = await raw("blood", `POST /openai/v1/responses HTTP/1.1\r\n${A}Expect: 100-continue\r\nContent-Length: 2\r\n\r\nhi`);
	assert.equal(statuses(r), "100,200");
});
for (const who of ["node", "blood"]) {
	test(`${who}: events stream as they come`, async () => {
		const t = Date.now();
		let first = 0;
		const r = await fetch(`http://127.0.0.1:${ports[who]}/edge/demo:s/a.dev/sse`);
		let text = "";
		for await (const c of r.body) { first ||= Date.now() - t; text += Buffer.from(c); }
		assert.equal(text, "data: 1\n\ndata: 2\n\n");
		assert.ok(first < 250, `first event after ${first} ms`);
	});
	test(`${who}: a client that leaves stops the upstream request`, async () => {
		aborted = 0;
		const ac = new AbortController();
		const r = await fetch(`http://127.0.0.1:${ports[who]}/edge/demo:s/a.dev/sse-hang`, { signal: ac.signal });
		await r.body.getReader().read();
		ac.abort();
		for (let i = 0; i < 50 && !aborted; i++) await new Promise((r) => setTimeout(r, 20));
		assert.equal(aborted, 1);
	});
	test(`${who}: a response cut short upstream is cut short for the client`, async () => {
		await assert.rejects(async () => (await fetch(`http://127.0.0.1:${ports[who]}/edge/demo:s/a.dev/cut`)).text());
	});
	test(`${who}: a chunked body over the limit is refused`, async () => {
		const big = "f000\r\n" + "x".repeat(0xf000) + "\r\n";
		const r = await raw(who, `POST /openai/v1/responses HTTP/1.1\r\n${A}Transfer-Encoding: chunked\r\n\r\n${big}${big}0\r\n\r\n`);
		assert.match(statuses(r), /^502$/);
	});
}

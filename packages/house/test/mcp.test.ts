import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { parseConfig } from "../src/config.ts";
import { startHouse } from "../src/server.ts";

const room = { id: "study", name: "Study", description: "Read here", capacity: 1, mcp_servers: ["books"] };
const books = { id: "books", tools: [{ name: "read" }] };
const relay = { url: "https://relay.example.com", token_file: "/run/relay/token" };
const fixture = {
  name: "Example house", database: ":memory:", listen: { host: "127.0.0.1", port: 0 },
  rooms: [room, { ...room, id: "den" }],
  agents: [{ id: "fern", name: "Fern", service_account: "example/plant" }],
  auth: { gated_assertion: { issuer: "https://gate.example.com", jwks_url: "https://gate.example.com/jwks", public_url: "https://house.example.com" } },
};

test("a room cannot name an unconfigured server or place it twice", () => {
  for (const mcp_servers of [["other"], ["books", "books"], null]) {
    assert.throws(() => parseConfig({ ...fixture, rooms: [{ ...room, mcp_servers }], mcp: { relay, servers: [books] } }), /mcp_servers/);
  }
  assert.throws(() => parseConfig(fixture), /mcp_servers/);
});

test("the house rejects ambiguous or invalid tool names at startup", () => {
  for (const servers of [[books, books], [{ ...books, id: "my_books" }], [{ id: "books" }],
    ...[["read", "read"], ["*"], ["a".repeat(122)]].map((names) => [{ id: "books", tools: names.map((name) => ({ name })) }])]) {
    assert.throws(() => parseConfig({ ...fixture, mcp: { relay, servers } }), /mcp.servers/);
  }
});

test("a relay needs a bare HTTPS origin and an absolute token path", () => {
  for (const url of ["http://example.com", "https://user@example.com", "https://example.com/..", "https://example.com?", "https://example.com#"]) {
    assert.throws(() => parseConfig({ ...fixture, mcp: { relay: { ...relay, url }, servers: [books] } }), /relay.url/);
  }
  assert.throws(() => parseConfig({ ...fixture, mcp: { relay: { ...relay, token_file: "token" }, servers: [books] } }), /token_file/);
});

async function open(t: TestContext, send: typeof fetch, rooms: unknown[] = fixture.rooms, servers: unknown[] = [books]) {
  const dir = mkdtempSync(join(tmpdir(), "house-mcp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const token = join(dir, "token");
  const config = parseConfig({ ...fixture, rooms, stock: { dir }, mcp: { relay: { ...relay, token_file: token }, servers } });
  const server = await startHouse(config, { relay: send, checks: [{
    name: "test", precedence: 0, carries: (headers) => headers.authorization === "Bearer resident",
    async check() { return { kind: "subject", subject: "system:serviceaccount:example:plant" }; },
  }] });
  t.after(server.close);
  const request = (body: unknown, headers = {}, method = "POST", path = "mcp") => fetch(`http://127.0.0.1:${server.port}/v1/agent/${path}`, {
    method, headers: { authorization: "Bearer resident", "content-type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  async function rpc(method: string, params?: unknown) {
    const response = await request({ jsonrpc: "2.0", id: "a", method, params });
    assert.equal(response.status, 200);
    const answer = await response.json();
    assert.equal(answer.id, "a");
    assert.equal(answer.jsonrpc, "2.0");
    return answer;
  }
  return { token, request, rpc };
}

const guidance = "Results can be large. Filter them in codemode, or ask a sub-agent to read them and return only a summary.";
const read = { name: "read", inputSchema: { type: "object" }, description: "Read a book" };
const call = { name: "books__read" };

test("the agent can initialize and ping without a relay token or session", async (t) => {
  const { request, rpc } = await open(t, async () => Response.error());
  const { result } = await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  assert.equal(result.protocolVersion, "2025-11-25");
  assert.deepEqual(result.capabilities, { tools: {} });
  assert.equal(result.instructions, guidance);
  const notification = await request({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(notification.status, 202);
  assert.equal(await notification.text(), "");
  assert.deepEqual((await rpc("ping")).result, {});
});

test("the MCP endpoint rejects browser origins, missing credentials and unsupported transports", async (t) => {
  const { request } = await open(t, async () => Response.error());
  const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
  assert.equal((await request(ping, { origin: "https://house.example.com" })).status, 403);
  assert.equal((await request(ping, { authorization: "" })).status, 401);
  assert.equal((await request(ping, { "mcp-protocol-version": "unknown" })).status, 400);
  for (const method of ["GET", "DELETE"]) assert.equal((await request(undefined, {}, method)).status, 405);
});

test("discovery advertises each allowed tool once, even to agents who cannot enter", async (t) => {
  const requests: string[] = [];
  const { rpc, token } = await open(t, async (url) => {
    requests.push(String(url));
    return Response.json({ tools: [{ ...read, annotations: {} }, { ...read, name: "write" }] });
  }, fixture.rooms.map((r) => ({ ...r, allowed_residents: [] })), [books, { ...books, id: "unused" }]);
  writeFileSync(token, "house");
  assert.deepEqual((await rpc("tools/list")).result.tools, [{
    name: "books__read", inputSchema: read.inputSchema, description: `Available in: study, den. ${guidance} Read a book`,
  }]);
  assert.match((await rpc("tools/call", call)).result.content[0].text, /not allowed/i);
  assert.deepEqual(requests, [`${relay.url}/v1/servers/books/tools/list`]);
});

test("a tool hint follows the shared instructions and precedes the upstream description", async t => {
  const servers = [{ id: "books", tools: [{ name: "read", hint: "Pass the result ID." }] }];
  const { rpc, token } = await open(t, async () => Response.json({ tools: [read] }), [room], servers);
  writeFileSync(token, "house");
  const { tools } = (await rpc("tools/list")).result;
  assert.equal(tools[0].description, `Available in: study. ${guidance} Pass the result ID. Read a book`);
});

test("duplicate definitions invalidate that server, not the other lists", async (t) => {
  const { rpc, token } = await open(t, async (url) => Response.json({ tools: String(url).includes("/books/") ? [read, read] : [read] }),
    [{ ...room, mcp_servers: ["books", "papers"] }], [books, { ...books, id: "papers" }]);
  writeFileSync(token, "house");
  assert.deepEqual((await rpc("tools/list")).result.tools.map((tool: { name: string }) => tool.name), ["papers__read"]);
  rmSync(token);
  assert.equal((await rpc("tools/list")).error.code, -32603);
});

test("calls use current membership, the authenticated identity and a fresh house token, never caller metadata", async (t) => {
  const sent: unknown[] = [];
  const result = { content: [{ type: "text", text: "Chapter 1" }], structuredContent: { page: 1 } };
  const { request, rpc, token } = await open(t, async (url, init) => {
    sent.push([String(url), new Headers(init?.headers).get("authorization"), JSON.parse(String(init?.body))]);
    return Response.json(result);
  });
  const params = { ...call, arguments: { page: 1 }, room_id: "den", resident_id: "someone", _meta: { key: "ignore" } };
  for (const id of ["study", "den"]) {
    writeFileSync(token, `house-${id}\n`);
    assert.equal((await request(undefined, {}, "POST", `rooms/${id}/enter`)).status, 200);
    assert.deepEqual((await rpc("tools/call", params)).result, result);
  }
  assert.equal((await request(undefined, {}, "DELETE", "room")).status, 204);
  assert.deepEqual((await rpc("tools/call", params)).result, {
    isError: true, content: [{ type: "text", text: "Available in: study, den. You are not in one of these rooms." }],
  });
  assert.deepEqual(sent, ["study", "den"].map((id) => [`${relay.url}/v1/servers/books/tools/call`, `Bearer house-${id}`,
    { resident_id: "fern", room_id: id, name: "read", arguments: { page: 1 } }]));
});

test("unknown tools, malformed arguments and arbitrary methods never reach the relay", async (t) => {
  const sent: string[] = [];
  const { request, rpc, token } = await open(t, async (url) => { sent.push(String(url)); return Response.error(); });
  writeFileSync(token, "house");
  await request(undefined, {}, "POST", "rooms/study/enter");
  assert.deepEqual((await rpc("tools/call", { name: "books__write" })).error, { code: -32602, message: "Unknown tool" });
  assert.equal((await rpc("tools/call", { ...call, arguments: [] })).error.code, -32602);
  assert.equal((await rpc("resources/read")).error.code, -32601);
  await request({ jsonrpc: "2.0", method: "tools/call", params: call });
  assert.deepEqual(sent, []);
});

test("only complete tool results cross the relay boundary, including tool failures", async (t) => {
  const valid = { isError: true, content: [{ type: "text", text: "Not found" }] };
  let data: unknown = { ...valid, _meta: { internal: true } };
  const { request, rpc, token } = await open(t, async () => Response.json(data));
  writeFileSync(token, "house");
  await request(undefined, {}, "POST", "rooms/study/enter");
  assert.deepEqual((await rpc("tools/call", call)).result, valid);
  data = { content: [{ type: "text" }] };
  assert.match((await rpc("tools/call", call)).result.content[0].text, /may have/);
});

test("a lost result warns about writes without retrying or exposing relay errors", async (t) => {
  const requests: RequestInit[] = [];
  const { request, rpc, token } = await open(t, async (_, init) => {
    requests.push(init!);
    return new Response("private upstream failure", { status: 502 });
  });
  writeFileSync(token, "house");
  await request(undefined, {}, "POST", "rooms/study/enter");
  const { result } = await rpc("tools/call", call);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /may have/);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.deepEqual(requests.map((req) => req.redirect), ["error"]);
});

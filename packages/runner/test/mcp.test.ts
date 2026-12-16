import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";

import { readConfig } from "../src/config.ts";
import { openSession } from "../src/pi.ts";
import { type Call, fakeRuntime, MODEL, PROVIDER } from "./fake-model.ts";

const catalog = {
  url: "https://mcp.example.com/catalog",
  headers: { Authorization: "Bearer ${EXAMPLE_MCP_TOKEN}" },
  description: "Search the catalog",
};

async function setup(t: TestContext, code: string) {
  const root = await mkdtemp(join(tmpdir(), "runner-mcp-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const file = join(root, "deployment.json");
  const config = readConfig({
    HOME: home, PENELOPE_NAME: "Example", PENELOPE_ROLE: "Operator", PENELOPE_OWNER: "Owner",
    PENELOPE_BACKEND_URL: "https://example.invalid", PENELOPE_BACKEND_TOKEN: "unused",
    PENELOPE_MODEL: `${PROVIDER}/${MODEL}`, PENELOPE_MCP_CONFIG_FILE: file,
  });
  await mkdir(config.agentDir, { recursive: true });
  const calls: Call[] = [];
  const modelRuntime = await fakeRuntime(root, (call) => {
    calls.push(call);
    return call.lastRole === "user" && code ? { calls: [{ tool: "codemode", args: { code } }] } : { text: "done" };
  });
  const logs: string[] = [];
  const options = {
    config, modelRuntime, log: (line: string) => logs.push(line), settings: () => SettingsManager.inMemory(),
    tools: [], extensions: [],
  };
  const urls = new Set<string>();
  const closed: string[] = [];
  const previous = process.env.EXAMPLE_MCP_TOKEN;
  process.env.EXAMPLE_MCP_TOKEN = "example-surrogate";
  t.after(() => {
    if (previous === undefined) delete process.env.EXAMPLE_MCP_TOKEN;
    else process.env.EXAMPLE_MCP_TOKEN = previous;
  });
  t.mock.method(globalThis, "fetch", async (input: URL, init: RequestInit) => {
    urls.add(String(input));
    if (String(input) !== catalog.url || new Headers(init.headers).get("Authorization") !== "Bearer example-surrogate") {
      return new Response("private response", { status: 401 });
    }
    if (init.method === "DELETE") {
      closed.push(String(input));
      return new Response(null, { status: 204 });
    }
    if (init.method !== "POST") return new Response(null, { status: 405 });
    const { id, method, params } = JSON.parse(String(init.body));
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result }, { headers: { "mcp-session-id": "example" } });
    switch (method) {
      case "initialize":
        return reply({ protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "catalog", version: "1" } });
      case "notifications/initialized": return new Response(null, { status: 202 });
      case "tools/list": return reply({ tools: [{ name: "search", inputSchema: { type: "object" } }] });
      case "tools/call": return reply({ content: [{ type: "text", text: `catalog result for ${params.name}` }] });
      default: throw new Error(`unexpected method ${method}`);
    }
  });
  return { home, file, options, calls, logs, urls, closed };
}

test("only the deployment supplies MCP tools, through codemode even when extensions register more servers", async (t) => {
  const { home, file, options, calls, urls } = await setup(t, "return await tools.mcp__catalog__search({});");
  await writeFile(file, JSON.stringify({ mcpServers: { catalog } }));
  const other = { url: "https://mcp.example.com/other" };
  await writeFile(join(options.config.agentDir, "mcp.json"), JSON.stringify({ mcpServers: { local: other } }));
  await writeFile(join(home, ".pi/mcp.json"), JSON.stringify({ mcpServers: { project: other } }));
  const { session, close } = await openSession({
    ...options,
    extensions: [(pi) => {
      pi.registerMcpServer("early", other);
      pi.on("turn_start", () => pi.registerMcpServer("late", other));
    }],
  }, "Test", SessionManager.inMemory(home));
  t.after(close);
  await session.prompt("Search");
  assert.match(calls[1]!.lastText, /catalog result for search/);
  assert.match(calls[0]!.systemPrompt, /mcp__catalog.*Search the catalog/);
  assert.deepEqual([...urls], [catalog.url]);
  assert.ok(!calls[1]!.tools.some((name) => name.startsWith("mcp__") || name === "tool_search"));
});

test("invalid servers are dropped before connecting, without logging credentials or losing valid neighbors", async (t) => {
  const { home, file, options, urls, logs, calls } = await setup(t, "return await tools.mcp__book_list__search({});");
  const other = { ...catalog, url: "https://mcp.example.com/other" };
  const invalid = {
    extra: { ...other, auth: { provider: "fake" } },
    direct: { ...other, exposure: "direct" },
    deferred: { ...other, toolExposure: { "*": "deferred" } },
    newline: { ...other, toolExposure: { "a\nb": "direct" } },
    literal: { ...other, headers: { Authorization: "Bearer private-literal" } },
    missing: { ...other, headers: { Authorization: "Bearer ${EXAMPLE_MCP_MISSING}" } },
    credentials: { ...other, url: "https://user:private-password@mcp.example.com" },
    multiline: { ...other, description: "one\ntwo" },
    "bad.name": other,
    book_list: other,
  };
  await writeFile(file, JSON.stringify({ mcpServers: {
    "book-list": { ...catalog, exposure: "hidden", toolExposure: { search: "codemode" } }, ...invalid,
  } }));
  const { session, close } = await openSession(options, "Test", SessionManager.inMemory(home));
  t.after(close);
  await session.prompt("Search");
  assert.match(calls[1]!.lastText, /catalog result for search/);
  assert.deepEqual([...urls], [catalog.url]);
  for (const name of Object.keys(invalid)) assert.ok(logs.some((line) => line.includes(name)), name);
  assert.doesNotMatch(logs.join("\n"), /private-|example-surrogate|Bearer/);
});

test("on reload malformed JSON disables MCP instead of keeping old tools or exposing the file in logs", async (t) => {
  const { home, file, options, calls, logs, closed } = await setup(t, "return await tools.mcp__catalog__search({});");
  await writeFile(file, JSON.stringify({ mcpServers: { catalog } }));
  const { session, close } = await openSession(options, "Test", SessionManager.inMemory(home));
  t.after(close);
  await session.prompt("Before");
  assert.match(calls[1]!.lastText, /catalog result for search/);
  await writeFile(file, "private-malformed");
  await session.reload();
  assert.deepEqual(closed, [catalog.url]);
  await session.prompt("After");
  assert.match(calls[3]!.lastText, /mcp__catalog__search does not exist/);
  assert.match(logs.join("\n"), /JSON/);
  assert.doesNotMatch(logs.join("\n"), /private-malformed/);
});

test("closing a session releases MCP once without telling unrelated extensions to quit", async (t) => {
  const { home, file, options, closed } = await setup(t, "return await tools.mcp__catalog__search({});");
  await writeFile(file, JSON.stringify({ mcpServers: { catalog } }));
  const shutdowns: string[] = [];
  const opened = await openSession({
    ...options,
    extensions: [(pi) => {
      pi.on("session_shutdown", ({ reason }) => { shutdowns.push(reason); });
    }],
  }, "Test", SessionManager.inMemory(home));
  await opened.session.prompt("Search");
  await Promise.all([opened.close(), opened.close()]);
  assert.deepEqual(shutdowns, []);
  assert.deepEqual(closed, [catalog.url]);
});

test("MCP handler errors leave no response text in logs or disk extension notes", async (t) => {
  const { home, file, options, logs } = await setup(t, "");
  await writeFile(file, JSON.stringify({ mcpServers: { catalog } }));
  const { session, beforeTurn, close } = await openSession({
    ...options, diskExtensions: { log: options.log },
  }, "Test", SessionManager.inMemory(home));
  t.after(close);
  const mcp = session.resourceLoader.getExtensions().extensions.find((ext) => ext.handlers.has("mcp_servers_change"));
  assert.ok(mcp);
  session.extensionRunner.emitError({ extensionPath: mcp.path, event: "session_start", error: "private response" });
  assert.deepEqual(await beforeTurn(), []);
  assert.match(logs.join("\n"), /MCP.*failed/i);
  assert.doesNotMatch(logs.join("\n"), /private response/);
});

test("a rejected connection identifies the server and authentication failure without the response body", async (t) => {
  const { home, file, options, logs, urls } = await setup(t, "return await tools.mcp__denied__search({});");
  await writeFile(file, JSON.stringify({ mcpServers: { denied: { ...catalog, url: "https://mcp.example.com/denied" } } }));
  const { session, close } = await openSession(options, "Test", SessionManager.inMemory(home));
  t.after(close);
  await session.prompt("Search");
  assert.deepEqual([...urls], ["https://mcp.example.com/denied"]);
  assert.match(logs.join("\n"), /denied.*(401|auth)/i);
  assert.doesNotMatch(logs.join("\n"), /example-surrogate|private response/);
});

test("file-only sessions never load deployment MCP settings", async (t) => {
  const { home, file, options, logs, urls, calls } = await setup(t, "");
  await writeFile(file, JSON.stringify({ mcpServers: { catalog, invalid: {} } }));
  const { session, close } = await openSession({ ...options, fileOnly: true }, "Test", SessionManager.inMemory(home));
  t.after(close);
  await session.prompt("Read");
  assert.doesNotMatch(calls[0]!.systemPrompt, /mcp__catalog/);
  assert.deepEqual(logs, []);
  assert.equal(urls.size, 0);
});

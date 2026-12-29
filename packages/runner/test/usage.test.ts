import assert from "node:assert/strict";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import type { UsageReportRequest } from "@penelope/contract";
import { Backend } from "@penelope/sandbox-client";

import { collectUsage } from "../src/usage.ts";

const timestamp = "2026-12-01T15:00:00.001Z";
const cost = { input: 0.01, output: 0.02, cacheRead: 0.03, cacheWrite: 0.04, total: 99, totalFromProvider: true };
const usage = { input: 100, output: 10, cacheRead: 2, cacheWrite: 8, reasoning: 3, cost };
const assistant = { role: "assistant", provider: "example", model: "one", usage, stopReason: "error", content: "private text" };
const message = (body: object) => JSON.stringify({ type: "message", timestamp, message: body }) + "\n";
const reflection = (data: boolean) => JSON.stringify({ type: "custom", customType: "penelope:night-reflection", data }) + "\n";
const compact = JSON.stringify({ type: "compaction", timestamp, tokensBefore: 500, usage }) + "\n";

function setup(t: TestContext, ...statuses: number[]) {
  const home = mkdtempSync(join(tmpdir(), "usage-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const sessions = join(home, ".pi", "agent", "sessions");
  const paths = { home, sessionDir: join(sessions, "main"), subAgentDir: join(sessions, "agents") };
  mkdirSync(paths.sessionDir, { recursive: true });
  const file = join(paths.sessionDir, "private-name.jsonl");
  const reports: UsageReportRequest[] = [];
  const logs: string[] = [];
  const backend = new Backend({ url: "https://example.com", token: "surrogate", agent: "main", fetch: async (url, init) => {
    assert.equal(url, "https://example.com/v1/usage");
    reports.push(JSON.parse(String(init?.body)));
    const status = statuses.shift() ?? 204;
    if (!status) throw new Error("private failure");
    return new Response(status === 204 ? null : "private response", { status });
  } });
  const scan = (home = paths.home) => collectUsage({ ...paths, home }, backend, line => logs.push(line));
  return { ...paths, file, reports, logs, scan, entries: () => reports.flatMap(report => report.entries) };
}

test("a restart resumes after the last newline with the reflection and model intact", async (t) => {
  const { file, scan, entries } = setup(t);
  writeFileSync(file, message(assistant) + reflection(true) + compact.trimEnd());
  await scan();
  assert.deepEqual(entries(), [{
    ended_at: timestamp, purpose: "turn", model: "example/one",
    tokens: { input: 100, output: 10, cache_read: 2, cache_write: 8 },
    usd: { input: 0.01, output: 0.02, cache_read: 0.03, cache_write: 0.04 },
  }]);
  appendFileSync(file, "\n" + message(assistant) + reflection(false) + message(assistant));
  await scan();
  await scan();
  assert.deepEqual(entries().map(e => [e.purpose, e.model]), [
    ["turn", "example/one"], ["compaction", "example/one"], ["night", "example/one"], ["turn", "example/one"],
  ]);
});

test("restoring only .pi under a new HOME counts just the lines appended since the backup", async (t) => {
  const before = setup(t);
  writeFileSync(before.file, message(assistant));
  await before.scan();
  assert.equal(before.entries().length, 1);

  const restored = setup(t);
  cpSync(join(before.home, ".pi"), join(restored.home, ".pi"), { recursive: true });
  appendFileSync(restored.file, message({ ...assistant, model: "new" }));
  await restored.scan();
  assert.deepEqual(restored.entries().map(e => e.model), ["example/new"]);
});

test("after losing a response, even a restart and new lines cannot change the pending report", async (t) => {
  const { file, home, scan, reports, logs } = setup(t, 0, 500, 204);
  writeFileSync(file, message(assistant));
  await scan();
  const state = readFileSync(join(home, ".pi", "penelope-usage.json"), "utf8");
  assert.doesNotMatch(state, /private text/);
  appendFileSync(file, message({ ...assistant, model: "two" }));
  await scan();
  assert.deepEqual(reports, [reports[0], reports[0]]);
  await scan();
  assert.deepEqual(reports[2], reports[0]);
  assert.notEqual(reports[3]?.report_id, reports[0]?.report_id);
  assert.deepEqual(reports[3]?.entries.map(e => e.model), ["example/two"]);
  assert.doesNotMatch(JSON.stringify([reports, logs]), /private/);
});

test("nothing is posted until the pending report can be saved", async (t) => {
  const { file, scan, reports, logs } = setup(t);
  writeFileSync(file, message(assistant));
  await scan(file);
  assert.deepEqual(reports, []);
  assert.doesNotMatch(logs.join(""), /private|EISDIR|\.json/);
  await scan();
  assert.equal(reports.length, 1);
});

test("a rejected batch is discarded and the next sample can still be delivered", async (t) => {
  const { file, scan, reports, logs } = setup(t, 400);
  writeFileSync(file, message(assistant).repeat(100) + message({ ...assistant, model: "next" }));
  await scan();
  await scan();
  assert.deepEqual(reports.map(report => report.entries.length), [100, 1]);
  assert.equal(reports[1]?.entries[0].model, "example/next");
  assert.match(logs.join(""), /100/);
  assert.doesNotMatch(logs.join(""), /private/);
});

test("night roles and sub-agents keep their own purpose except for compactions", async (t) => {
  const { sessionDir, subAgentDir, scan, entries } = setup(t);
  for (const [root, name] of [[sessionDir, "curator"], [sessionDir, "verifier"], [sessionDir, "summarizer"], [subAgentDir, "research"]] as const) {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.jsonl"), message({ ...assistant, model: name }) + compact);
  }
  symlinkSync(join(subAgentDir, "research"), join(subAgentDir, "copy"));
  symlinkSync(join(sessionDir, "curator", "a.jsonl"), join(sessionDir, "linked.jsonl"));
  await scan();
  assert.deepEqual(entries().map(e => `${e.model}:${e.purpose}`).sort(), [
    "example/curator:compaction", "example/curator:night", "example/research:compaction", "example/research:sub_agent",
    "example/summarizer:compaction", "example/summarizer:night", "example/verifier:compaction", "example/verifier:night",
  ]);
});

test("tool usage split across a UTF-8 read boundary and standalone usage keep the compaction model", async (t) => {
  const { file, scan, entries } = setup(t);
  writeFileSync(file, JSON.stringify({ type: "model_change", provider: "example", modelId: "main" }) + "\n" +
    message({ role: "toolResult", content: "あ".repeat(23000), usage }) +
    JSON.stringify({ type: "usage", timestamp, provider: "example", model: "helper", usage }) + "\n" + compact);
  await scan();
  assert.deepEqual(entries().map(e => [e.model, e.usd?.input]), [["unknown", 0.01], ["example/helper", 0.01], ["example/main", 0.01]]);
});

test("Claude bridge uses Anthropic rates without changing the model or falling back to provider totals", async (t) => {
  const { file, scan, entries } = setup(t);
  const bridge = { ...assistant, provider: "claude-bridge", model: "claude-sonnet-4-6" };
  writeFileSync(file, message(bridge) + message({ ...bridge, model: "missing" }) +
    message({ ...assistant, usage: { ...usage, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 5 } } }));
  await scan();
  assert.equal(entries()[0]?.model, "claude-bridge/claude-sonnet-4-6");
  assert.deepEqual(entries().map(e => e.usd), [
    { input: 3e-6 * 100, output: 0.00015, cache_read: 0.0000006, cache_write: 0.00003 }, null, null,
  ]);
});

test("a missing cost breakdown leaves the tokens unpriced even if the provider sent a total", async (t) => {
  const { file, scan, entries } = setup(t);
  writeFileSync(file, message({ ...assistant, usage: { ...usage, cost: { total: 10 } } }));
  await scan();
  assert.deepEqual(entries().map(e => [e.tokens.input, e.usd]), [[100, null]]);
});

test("broken lines and invalid usages do not spoil a valid neighbor", async (t) => {
  const { file, scan, entries } = setup(t);
  writeFileSync(file, "not json\nnull\n" + message({ ...assistant, usage: { ...usage, input: -1 } }) +
    message({ ...assistant, provider: "claude-bridge", model: "claude-sonnet-4-6", usage: { ...usage, cacheWrite1h: -1 } }) +
    message({ ...assistant, model: "bad\nmodel" }) + message({ ...assistant, usage: { ...usage, cost: { ...cost, output: -1 } } }) +
    message({ ...assistant, model: "good", usage: { ...usage, cost: undefined } }));
  await scan();
  assert.deepEqual(entries().map(e => [e.model, e.usd]), [["example/good", null]]);
});

test("replacing the last newline without changing the file size logs one reset across scans", async (t) => {
  const { file, scan, logs } = setup(t);
  const line = message(assistant);
  writeFileSync(file, line);
  await scan();
  writeFileSync(file, line.slice(0, -1) + " ");
  await scan();
  await scan();
  assert.equal(logs.length, 1);
});

test("a replaced file with an invalid offset resumes at its new end, not its start", async (t) => {
  const { file, scan, entries, logs } = setup(t);
  writeFileSync(file, message(assistant).repeat(2));
  await scan();
  writeFileSync(file, message({ ...assistant, model: "replacement" }));
  await scan();
  appendFileSync(file, message({ ...assistant, model: "new" }));
  await scan();
  assert.deepEqual(entries().map(e => e.model), ["example/one", "example/one", "example/new"]);
  assert.ok(logs.length);
  assert.doesNotMatch(logs.join(""), /private/);
});

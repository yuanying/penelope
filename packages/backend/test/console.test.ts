import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { test, type TestContext } from "node:test";

import type { ConsoleEvent, ConsoleSnapshot, PollResponse } from "@penelope/contract";

import { startBackend } from "../src/app.ts";
import { consoleWriter } from "../src/console-stream.ts";
import { loadConfig } from "../src/config.ts";
import { ask, tempDir, unwritable } from "./support.ts";

test("a stalled console is cut off once its pending stream exceeds four MiB", () => {
  const stalled = new Writable({ write() {} });
  const send = consoleWriter(stalled);
  const chunk = "a".repeat(64 * 1024);
  for (let i = 0; i < 64; i++) send(chunk);
  assert.equal(stalled.destroyed, false);
  send("!");
  assert.equal(stalled.destroyed, true);
});

const at = "2026-11-28T09:00:00Z";
const headers = { authorization: "Bearer test-token" };
const turn = { at, turn_id: "t" };
const part = { turn_id: "t", block: 0, n: 0, kind: "message", text: "a" };

async function start(t: TestContext, enabled = true, accessAgent?: string) {
  const dir = tempDir(t);
  const socketPath = join(dir, "console", "backend.sock");
  const config = loadConfig({
    PENELOPE_DATABASE: join(dir, "backend.sqlite"),
    PENELOPE_SOURCES_DIR: join(dir, "sources"),
    PENELOPE_MEMORY_DIR: join(dir, "memory"),
    PENELOPE_INTAKE_SOCKET: join(dir, "intake.sock"),
    PENELOPE_SANDBOX_SOCKET: join(dir, "sandbox.sock"),
    PENELOPE_CONSOLE_SOCKET: enabled ? socketPath : undefined,
    PENELOPE_ACCESS_AGENT: accessAgent,
    PENELOPE_LISTEN: "127.0.0.1:0",
    PENELOPE_SANDBOX_TOKEN_FILE: join(dir, "token"),
  }, () => "test-token");
  const backend = await startBackend(config, { now: () => Date.parse(at), log: () => {} });
  t.after(() => backend.close());
  const sandbox = { socketPath: config.sandboxSocket };
  return {
    config, socketPath, sandbox,
    message: (text: string) => ask({ socketPath }, "/v1/console/messages", { json: { text } }),
    post: (path: string, body: object) => ask(sandbox, `/v1/${path}`, { headers, json: { agent: "main", ...body } }),
    poll: async () => (await ask(sandbox, "/v1/events?agent=main", { headers })).json() as PollResponse,
  };
}

async function stream(t: TestContext, socketPath: string) {
  const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
    http.get({ socketPath, path: "/v1/console/stream" }, resolve).on("error", reject);
  });
  t.after(() => { response.destroy(); });
  const lines = createInterface({ input: response })[Symbol.asyncIterator]();
  async function next(): Promise<ConsoleEvent> {
    let event = "";
    for (;;) {
      const line = await lines.next();
      assert.ok(!line.done);
      if (line.value.startsWith("event: ")) event = line.value.slice(7);
      if (line.value.startsWith("data: ")) return { event, data: JSON.parse(line.value.slice(6)) } as ConsoleEvent;
    }
  }
  const first = await next();
  assert.equal(first.event, "snapshot");
  const snapshot: ConsoleSnapshot = first.data;
  return { snapshot, next };
}

test("without a console socket the sandbox learns the console is disabled", async (t) => {
  const { sandbox } = await start(t, false);
  const answer = await ask(sandbox, "/v1/console?agent=main", { headers });
  assert.deepEqual(answer.json(), { enabled: false });
});

test("only the owner socket accepts words; the sandbox learns availability, not the stream", async (t) => {
  const { socketPath, sandbox } = await start(t);
  assert.deepEqual((await ask(sandbox, "/v1/console?agent=main", { headers })).json(), { enabled: true });
  assert.equal(statSync(socketPath).mode & 0o777, 0o600);
  assert.equal((await ask(sandbox, "/v1/console/messages", { headers, json: { text: "owner" } })).status, 404);
  assert.equal((await ask(sandbox, "/v1/console/stream", { headers })).status, 404);
});

test("the console reads and saves the runner's daytime choice without exposing night settings", async (t) => {
  const { socketPath, sandbox } = await start(t);
  const models = [{ provider: "example", id: "org/chat", name: "Chat", context_window: 32000, thinking_levels: ["low", "high"] }];
  const fallback = { model: "example/org/chat", thinking: "low" };
  const selection = { ...fallback, thinking: "high" };
  await ask(sandbox, "/v1/model-settings", {
    method: "PUT", headers, json: { agent: "main", models, default: fallback, night_default: { thinking: "off" } },
  });
  const path = "/v1/console/settings";
  assert.deepEqual((await ask({ socketPath }, path)).json(), { models, default: fallback, selection: null });
  const saved = await ask({ socketPath }, path, { method: "PUT", json: selection });
  assert.deepEqual(saved.json(), { models, default: fallback, selection });
  assert.deepEqual((await ask(sandbox, "/v1/model-settings?agent=main", { headers })).json(), { selection, night_selection: null, sub_agent_selection: null });
});

test("disabled access has no approvals and refuses both sockets", async t => {
  const { sandbox, socketPath } = await start(t);
  assert.equal((await stream(t, socketPath)).snapshot.approvals, null);
  assert.equal((await ask(sandbox, "/v1/access/requests?agent=main", { headers })).status, 503);
  assert.equal((await ask({ socketPath }, "/v1/console/access/requests")).status, 503);
});

const publicKey = Buffer.concat([
  Buffer.from([0, 0, 0, 11]), Buffer.from("ssh-ed25519"), Buffer.from([0, 0, 0, 32]), Buffer.alloc(32, 1),
]);
const accessRequest = {
  kind: "ssh", reason: "repair", duration_minutes: 30, review: "none", plan: null,
  ssh: { public_key: `ssh-ed25519 ${publicKey.toString("base64")}`, targets: ["node-a"] },
};

test("even an authenticated sandbox cannot answer through either path", async t => {
  const { post, sandbox } = await start(t, true, "iris");
  assert.equal((await post("access/requests", { ...accessRequest, agent: "helper" })).status, 400);
  const created = await post("access/requests", accessRequest);
  assert.equal(created.status, 201);
  const { id } = created.json();
  const json = { version: 1, id, kind: "ssh", decision: "denied", reason: "no" };
  for (const prefix of ["/v1", "/v1/console"]) {
    assert.equal((await ask(sandbox, `${prefix}/access/requests/${id}/response`, { headers, json })).status, 404);
  }
  assert.equal((await ask(sandbox, `/v1/access/requests/${id}?agent=main`, { headers })).json().status, "pending");
});

test("competing owner responses publish just the winning outcome to the stream, snapshot and queue", { timeout: 5000 }, async t => {
  const { post, socketPath, poll } = await start(t, true, "iris");
  const { snapshot, next } = await stream(t, socketPath);
  assert.deepEqual(snapshot.approvals, []);
  const created = await post("access/requests", accessRequest);
  assert.equal(created.status, 201);
  const { id, agent } = created.json();
  assert.equal(agent, "iris");
  const pending = await next();
  assert.equal(pending.event, "approvals");
  assert.ok(pending.data.items[0]!.fields.some(f => f.claimed && f.value === "repair"));
  const results = await Promise.all(["first", "second"].map(reason =>
    ask({ socketPath }, `/v1/console/access/requests/${id}/response`, { json: { version: 1, id, kind: "ssh", decision: "denied", reason } })));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const reason = results.find(r => r.status === 200)!.json().response.reason;
  const closed = await next();
  assert.equal(closed.event, "approvals");
  assert.equal(closed.data.items[0]!.outcome?.reason, reason);
  assert.deepEqual((await stream(t, socketPath)).snapshot.approvals, closed.data.items);
  const events = (await poll()).events;
  assert.equal(events.length, 1);
  assert.ok(events[0]!.inline);
  assert.deepEqual(events[0]!.payload, { request_id: id, kind: "ssh", status: "denied", reason });
});

test("bad messages never enter the queue", async (t) => {
  const { socketPath, message, poll } = await start(t);
  for (const text of ["  ", "a\0b", "😀".repeat(20_001)]) {
    const answer = await message(text);
    assert.equal(answer.status, 400);
    assert.deepEqual(answer.json(), { error: "invalid-request" });
  }
  assert.equal((await ask({ socketPath }, "/v1/console/messages", { body: "hello" })).status, 415);
  assert.deepEqual((await poll()).events, []);
});

test("the console holds words during sleep until the owner wakes the agent", async (t) => {
  const { socketPath, message, post, poll } = await start(t);
  const wake_at = "2026-11-28T10:00:00Z";
  await post("sleep", { wake_at });
  await post("sessions/rotated", { seq: (await poll()).events[0]!.seq });
  const answer = await message("hello");
  assert.equal(answer.status, 202);
  assert.equal(answer.json().held, true);
  assert.deepEqual((await poll()).events, []);
  await ask({ socketPath }, "/v1/console/wake", { json: { wake_at } });
  assert.ok((await poll()).events.some(({ seq }) => seq === answer.json().seq));
});

test("console words arrive as an immediate inline event with no answer tool", async (t) => {
  const { message, poll } = await start(t);
  const answer = await message("  hello\nthere  ");
  const event = (await poll()).events.find(({ seq }) => seq === answer.json().seq)!;
  assert.equal(event.source, "console");
  assert.equal(event.delivery, "now");
  assert.equal(event.summary, "hello");
  assert.ok(event.inline);
  assert.deepEqual(event.payload, { text: "hello\nthere" });
  assert.equal(event.answer_via, undefined);
});

test("pausing refuses console words without appending or queueing them", async (t) => {
  const { config, message, socketPath } = await start(t);
  await ask({ socketPath: config.intakeSocket }, "/v1/pause", { method: "PUT", json: { paused: true } });
  const answer = await message("not now");
  assert.equal(answer.status, 409);
  assert.deepEqual(answer.json(), { error: "paused" });
  assert.equal(existsSync(join(config.sourcesDir, "console")), false);
  assert.deepEqual((await stream(t, socketPath)).snapshot.messages, []);
});

test("an unavailable sources file leaves no console event", async (t) => {
  const { message, poll, post } = await start(t);
  await message("first");
  const [event] = (await poll()).events;
  await post("events/ack", { seqs: [event!.seq] });
  const restore = unwritable(event!.appended.path);
  const answer = await message("try again");
  restore();
  assert.equal(answer.status, 503);
  assert.deepEqual((await poll()).events, []);
});

test("a gap discards a block once for all readers and keeps it out of later snapshots", { timeout: 5000 }, async (t) => {
  const { socketPath, post } = await start(t);
  await post("activity", { activities: [{ ...turn, kind: "turn_start" }] });
  await post("partials", { parts: [part] });
  const { snapshot, next } = await stream(t, socketPath);
  assert.deepEqual(snapshot.partials, [{ agent: "main", ...part }]);
  await post("partials", { parts: [{ ...part, n: 2 }, part, { ...part, n: 3 }, { ...part, block: 1 }] });
  assert.deepEqual(await next(), { event: "partial_discard", data: { agent: "main", turn_id: "t", block: 0 } });
  assert.deepEqual(await next(), { event: "partial", data: { agent: "main", ...part, block: 1 } });
  assert.deepEqual((await stream(t, socketPath)).snapshot.partials.map(p => p.block), [1]);
});

test("block numbers cannot grow the discarded-block set without bound", async (t) => {
  const { post } = await start(t);
  const response = await post("partials", { parts: [{ ...part, block: 65_536, n: 1 }] });
  assert.equal(response.status, 400);
});

test("one invalid partial rejects the entire batch", async (t) => {
  const { socketPath, post } = await start(t);
  await post("activity", { activities: [{ ...turn, kind: "turn_start" }] });
  assert.equal((await post("partials", { parts: [part, { ...part, n: -1 }] })).status, 400);
  assert.deepEqual((await stream(t, socketPath)).snapshot.partials, []);
});

test("the turn end request clears partials even without a turn_end activity", async (t) => {
  const { socketPath, post } = await start(t);
  await post("activity", { activities: [{ ...turn, kind: "turn_start" }] });
  await post("partials", { parts: [part, { ...part, n: 1, text: "b" }] });
  assert.deepEqual((await stream(t, socketPath)).snapshot.partials, [{ agent: "main", ...part, n: 1, text: "ab" }]);
  await post("turns/end", { turn_id: "t" });
  await post("partials", { parts: [part] });
  assert.deepEqual((await stream(t, socketPath)).snapshot.partials, []);
});

test("oversized UTF-8 text discards the open block even if no further delta arrives", { timeout: 5000 }, async (t) => {
  const { socketPath, post } = await start(t);
  await post("activity", { activities: [{ ...turn, kind: "turn_start" }] });
  await post("partials", { parts: [part] });
  const { next } = await stream(t, socketPath);
  await post("partials", { parts: [{ ...part, n: 1, text: "😀".repeat(65_536) }] });
  assert.deepEqual(await next(), { event: "partial_discard", data: { agent: "main", turn_id: "t", block: 0 } });
});

test("late partials cannot reopen a closed block or a closed sub-agent", async (t) => {
  const { socketPath, post } = await start(t);
  const agent = "helper";
  await post("agents", { agent, purpose: "read", closed: false });
  await post("activity", { agent, activities: [{ ...turn, kind: "turn_start" }, { ...turn, kind: "message", block: 0, text: "done" }] });
  await post("partials", { agent, parts: [part, { ...part, block: 1 }] });
  assert.deepEqual((await stream(t, socketPath)).snapshot.partials.map(p => p.block), [1]);
  await post("agents", { agent, purpose: "read", closed: true });
  await post("partials", { agent, parts: [part] });
  const { snapshot } = await stream(t, socketPath);
  assert.deepEqual(snapshot.partials, []);
  assert.deepEqual(snapshot.live, []);
});

test("turn_closed includes words beyond the record trigger limit; reconnect only links recorded ones", { timeout: 5000 }, async (t) => {
  const { socketPath, message, post } = await start(t);
  const seqs: number[] = [];
  for (let n = 0; n < 21; n++) seqs.push((await message(`word ${n}`)).json().seq);
  const { next } = await stream(t, socketPath);
  await post("turns/end", { turn_id: "t", result: "done", seqs });
  let event = await next();
  if (event.event === "status") event = await next();
  assert.deepEqual(event, { event: "turn_closed", data: { agent: "main", turn_id: "t", console_seqs: seqs } });
  const { snapshot } = await stream(t, socketPath);
  assert.equal(snapshot.messages.length, 20);
  assert.equal(snapshot.messages.at(-2)!.turn_id, "t");
  assert.equal(snapshot.messages.at(-1)!.turn_id, null);
  assert.equal(snapshot.recent[0]!.turn.trigger_count, 21);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";

import type { PollResponse } from "@penelope/contract";

import { startBackend } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { ask, FakeClock, tempDir } from "./support.ts";

const headers = { authorization: "Bearer test-token" };

async function start(t: TestContext, accessAgent?: string) {
  const dir = tempDir(t);
  const clock = new FakeClock("2026-11-28T09:00:00Z");
  const config = loadConfig({
    PENELOPE_ACCESS_AGENT: accessAgent,
    PENELOPE_CONSOLE_SOCKET: accessAgent && path.join(dir, "console", "api.sock"),
    PENELOPE_DATABASE: path.join(dir, "backend.sqlite"),
    PENELOPE_SOURCES_DIR: path.join(dir, "sources"),
    PENELOPE_MEMORY_DIR: path.join(dir, "memory"),
    PENELOPE_INTAKE_SOCKET: path.join(dir, "intake.sock"),
    PENELOPE_SANDBOX_SOCKET: path.join(dir, "sandbox.sock"),
    PENELOPE_LISTEN: "127.0.0.1:0",
    PENELOPE_SANDBOX_TOKEN_FILE: path.join(dir, "sandbox-token"),
    TZ: "UTC",
  }, () => "test-token");
  const backend = await startBackend(config, { now: clock.now, log: () => {} });
  t.after(() => backend.close());
  return { clock, intake: { socketPath: config.intakeSocket }, sandbox: { socketPath: config.sandboxSocket } };
}

test("the read-only plugin path distinguishes disabled access from no requests", async t => {
  const path = "/v1/access/approvals";
  const disabled = await start(t);
  assert.deepEqual((await ask(disabled.intake, path)).json(), { items: null });
  const { intake } = await start(t, "iris");
  assert.deepEqual((await ask(intake, path)).json(), { items: [] });
  assert.equal((await ask(intake, path, { json: {} })).status, 405);
});

test("the intake returns a fresh copy of the main agent's status without a token", async (t) => {
  const { clock, intake, sandbox } = await start(t);
  const initial = await ask(intake, "/v1/status");
  assert.equal(initial.status, 200);
  assert.deepEqual(initial.json(), { mood: null, mood_face: null, outfit: null, avatar_revision: null, paused: false, sleep: { state: "awake" }, sleepiness: 0, awake_seconds: 0, activity: "idle" });

  clock.advance(6 * 60);
  assert.equal((await ask(sandbox, "/v1/mood", { headers, json: { agent: "main", mood: "Calm", face: "neutral" } })).status, 204);
  const wake_at = "2026-11-28T16:00:00Z";
  assert.equal((await ask(sandbox, "/v1/sleep", { headers, json: { agent: "main", wake_at } })).status, 200);
  assert.deepEqual((await ask(intake, "/v1/status")).json(), {
    mood: "Calm", mood_face: "neutral", outfit: null, avatar_revision: null, paused: false, sleep: { state: "falling_asleep", wake_at: "2026-11-28T16:00:00.000+00:00" }, sleepiness: 25, awake_seconds: 21_600, activity: "idle",
  });
});

const ownerSleep = {
  id: "309bcf47-b2f0-4053-a6c9-967a67fe31d5", wake_at: "2026-11-28T16:00:00Z", expires_at: "2026-11-28T09:00:30Z",
};
const ownerSleepPath = "/v1/owner-sleep";

test("only the intake accepts an owner sleep with a UUID and ordered UTC times", async (t) => {
  const { intake, sandbox } = await start(t);
  assert.equal((await ask(sandbox, ownerSleepPath, { headers, json: ownerSleep })).status, 404);
  assert.equal((await ask(intake, ownerSleepPath, { body: "{}" })).status, 415);
  for (const change of [
    { id: ownerSleep.id.toUpperCase() }, { wake_at: "2026-11-28T16:00:00+09:00" },
    { expires_at: "2026-11-28T16:00:01Z" }, { expires_at: "bad" },
  ]) {
    assert.equal((await ask(intake, ownerSleepPath, { json: { ...ownerSleep, ...change } })).status, 400);
  }
});

test("an owner starts falling asleep without ending the main turn or letting it change the wake time", async (t) => {
  const { intake, sandbox } = await start(t);
  const turn = { turn_id: "working", at: "2026-11-28T09:00:00Z", kind: "turn_start" };
  await ask(sandbox, "/v1/activity", { headers, json: { agent: "main", activities: [turn] } });
  assert.equal((await ask(intake, ownerSleepPath, { json: ownerSleep })).status, 204);
  const response = await ask(sandbox, "/v1/sleep", { headers, json: { agent: "main", wake_at: "2026-11-28T12:00:00Z" } });
  assert.equal(response.status, 409);
  assert.match(response.json().error, /owner/);
  const status = (await ask(intake, "/v1/status")).json();
  assert.equal(status.activity, "thinking");
  assert.deepEqual(status.sleep, { state: "falling_asleep", wake_at: "2026-11-28T16:00:00.000+00:00" });
});

test("the intake refuses owner sleep at its deadline", async (t) => {
  const { intake, clock } = await start(t);
  clock.set(ownerSleep.expires_at);
  assert.equal((await ask(intake, ownerSleepPath, { json: ownerSleep })).status, 409);
});

test("a pause refuses owner sleep but does not consume the request", async (t) => {
  const { intake } = await start(t);
  await ask(intake, "/v1/pause", { method: "PUT", json: { paused: true } });
  assert.equal((await ask(intake, ownerSleepPath, { json: ownerSleep })).status, 409);
  await ask(intake, "/v1/pause", { method: "PUT", json: { paused: false } });
  assert.equal((await ask(intake, ownerSleepPath, { json: ownerSleep })).status, 204);
});

test("the owner cannot replace a sleep during or after the switch", async (t) => {
  const { intake, sandbox } = await start(t);
  await ask(sandbox, "/v1/sleep", { headers, json: { agent: "main", wake_at: "2026-11-28T10:00:00Z" } });
  assert.equal((await ask(intake, ownerSleepPath, { json: ownerSleep })).status, 409);
  const { events }: PollResponse = (await ask(sandbox, "/v1/events?agent=main", { headers })).json();
  await ask(sandbox, "/v1/sessions/rotated", { headers, json: { agent: "main", seq: events[0]!.seq } });
  assert.equal((await ask(intake, ownerSleepPath, { json: ownerSleep })).status, 409);
});

test("only the intake accepts a boolean pause request with a JSON content type", async (t) => {
  const { intake, sandbox } = await start(t);
  const method = "PUT";
  assert.equal((await ask(sandbox, "/v1/pause", { method, headers, json: { paused: true } })).status, 404);
  assert.equal((await ask(intake, "/v1/pause", { method, body: "{}" })).status, 415);
  assert.equal((await ask(intake, "/v1/pause", { method, json: { paused: "false" } })).status, 400);
});

test("pausing wakes a waiting poll and refuses sleep until the owner resumes", { timeout: 5000 }, async (t) => {
  const { intake, sandbox } = await start(t);
  const waiting = ask(sandbox, "/v1/events?agent=main&wait=30", { headers });
  await ask(sandbox, "/v1/status?agent=main", { headers });
  assert.equal((await ask(intake, "/v1/pause", { method: "PUT", json: { paused: true } })).status, 204);
  assert.deepEqual((await waiting).json(), { events: [], paused: true });
  assert.equal((await ask(sandbox, "/v1/sleep", { headers, json: { agent: "main", wake_at: "2026-11-28T10:00:00Z" } })).status, 409);
});

test("a pause drops valid intake without saving it and a repeated resume still delivers one notice", async (t) => {
  const { clock, intake, sandbox } = await start(t);
  const pause = (paused: boolean) => ask(intake, "/v1/pause", { method: "PUT", json: { paused } });
  await pause(true);
  clock.advance(1);
  assert.equal((await pause(true)).status, 204);
  const status = (await ask(intake, "/v1/status?avatar_photo=1")).json();
  assert.equal(status.paused, true);
  assert.equal(Date.parse(status.paused_at), Date.parse("2026-11-28T09:00:00Z"));
  const json = { source: "news", id: "1", occurred_at: "2026-11-28T09:00:00Z", summary: "news", payload: null, delivery: "now" };
  assert.equal((await ask(intake, "/v1/events", { json })).status, 202);
  assert.equal((await ask(intake, "/v1/events", { json: { ...json, source: "resume" } })).status, 400);
  await ask(intake, "/v1/heartbeat-notes/news", { method: "PUT", json: { latest: 1 } });
  await pause(false);
  assert.equal((await pause(false)).status, 204);
  const { events }: PollResponse = (await ask(sandbox, "/v1/events?agent=main", { headers })).json();
  assert.deepEqual(events.map(({ source }) => source), ["resume"]);
  const notice = events[0]!;
  assert.equal(notice.summary, "resumed by the owner");
  assert.equal(notice.inline, false);
  assert.equal(notice.status?.paused, false);
  assert.equal(notice.status?.paused_at, undefined);
  assert.deepEqual(notice.plugin_notes, { news: { latest: 1 } });
  assert.equal("payload" in notice, false);
  const saved = JSON.parse(readFileSync(notice.appended.path, "utf8"));
  assert.equal(saved.payload.paused_at, status.paused_at);
  assert.equal((await ask(intake, "/v1/events", { json })).status, 202);
  const next: PollResponse = (await ask(sandbox, "/v1/events?agent=main&after=" + notice.seq, { headers })).json();
  assert.deepEqual(next.events.map(({ source }) => source), ["news"]);
});

test("pause is refused during the switch and owner wake is refused during a paused sleep", async (t) => {
  const { intake, sandbox } = await start(t);
  const wake_at = "2026-11-28T10:00:00Z";
  const pause = () => ask(intake, "/v1/pause", { method: "PUT", json: { paused: true } });
  await ask(sandbox, "/v1/sleep", { headers, json: { agent: "main", wake_at } });
  assert.equal((await pause()).status, 409);
  const { events }: PollResponse = (await ask(sandbox, "/v1/events?agent=main", { headers })).json();
  await ask(sandbox, "/v1/sessions/rotated", { headers, json: { agent: "main", seq: events[0]!.seq } });
  assert.equal((await pause()).status, 204);
  assert.equal((await ask(intake, "/v1/wake", { json: { wake_at } })).status, 409);
});

test("an unfinished switch no longer blocks pausing at the wake deadline and the wake waits for resume", async (t) => {
  const { clock, intake, sandbox } = await start(t);
  const wake_at = "2026-11-28T09:01:00Z";
  assert.equal((await ask(sandbox, "/v1/sleep", { headers, json: { agent: "main", wake_at } })).status, 200);
  clock.set(wake_at);
  assert.equal((await ask(intake, "/v1/pause", { method: "PUT", json: { paused: true } })).status, 204);
  assert.equal((await ask(intake, "/v1/status")).json().sleep.state, "awake");
  assert.equal((await ask(intake, "/v1/pause", { method: "PUT", json: { paused: false } })).status, 204);
  const { events }: PollResponse = (await ask(sandbox, "/v1/events?agent=main", { headers })).json();
  assert.deepEqual(events.map(event => event.source), ["wake"]);
});

test("the intake wake ends a completed sleep with the matching wake time", async (t) => {
  const { intake, sandbox } = await start(t);
  const wake_at = "2026-11-28T10:00:00Z";
  await ask(sandbox, "/v1/sleep", { headers, json: { agent: "main", wake_at } });
  const { events }: PollResponse = (await ask(sandbox, "/v1/events?agent=main", { headers })).json();
  await ask(sandbox, "/v1/sessions/rotated", { headers, json: { agent: "main", seq: events[0]!.seq } });
  assert.equal((await ask(intake, "/v1/status")).json().sleep.state, "asleep");

  assert.equal((await ask(intake, "/v1/wake", { json: { wake_at } })).status, 204);
  assert.equal((await ask(intake, "/v1/status")).json().sleep.state, "awake");
});

test("the intake reports the main turn as using a tool until all its calls have results", async (t) => {
  const { intake, sandbox } = await start(t);
  const post = async (...activities: object[]) => {
    const result = await ask(sandbox, "/v1/activity", { headers, json: { agent: "main", activities } });
    assert.equal(result.status, 204);
  };
  const reported = async () => (await ask(intake, "/v1/status")).json().activity;
  const turn = { turn_id: "test-turn", at: "2026-11-28T09:00:00Z" };
  assert.equal(await reported(), "idle");

  await post({ ...turn, kind: "turn_start" });
  assert.equal(await reported(), "thinking");
  await post(
    { ...turn, kind: "tool_call", call_id: "first", name: "read", arguments: { path: "private" } },
    { ...turn, kind: "tool_call", call_id: "second", name: "read", arguments: { path: "private" } },
    { ...turn, kind: "tool_result", call_id: "second", is_error: false, output: "private" },
  );
  assert.equal(await reported(), "tool");
  await post({ ...turn, kind: "tool_result", call_id: "first", is_error: true, output: "private" });
  assert.equal(await reported(), "thinking");
  await post({ ...turn, kind: "turn_end" });
  assert.equal(await reported(), "idle");
});

test("the wake event carries a deposited note but not one withdrawn at the intake", async (t) => {
  const { clock, intake, sandbox } = await start(t);
  assert.equal((await ask(sandbox, "/v1/sleep", { headers, json: { agent: "main", wake_at: "2026-11-28T09:00:05Z" } })).status, 200);
  assert.equal((await ask(intake, "/v1/heartbeat-notes/room-view", { method: "PUT", json: { visitors: ["Lee"] } })).status, 204);
  assert.equal((await ask(intake, "/v1/heartbeat-notes/builds", { method: "PUT", json: ["passing"] })).status, 204);
  assert.equal((await ask(intake, "/v1/heartbeat-notes/builds", { method: "DELETE" })).status, 204);

  clock.set("2026-11-28T09:00:05Z");
  const { events }: PollResponse = (await ask(sandbox, "/v1/events?agent=main", { headers })).json();
  assert.deepEqual(events.find((event) => event.source === "wake")?.plugin_notes, { "room-view": { visitors: ["Lee"] } });
});

test("the intake counts UTF-8 bytes against the note limit", async (t) => {
  const { intake } = await start(t);
  const pathname = "/v1/heartbeat-notes/room-view";
  assert.equal((await ask(intake, pathname, { method: "PUT", json: "界".repeat(1364) + "ab" })).status, 204);
  assert.equal((await ask(intake, pathname, { method: "PUT", json: "界".repeat(1365) })).status, 413);
});

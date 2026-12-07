import assert from "node:assert/strict";
import path from "node:path";
import { test, type TestContext } from "node:test";

import type { PollResponse } from "@penelope/contract";

import { startBackend } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { ask, FakeClock, tempDir } from "./support.ts";

const headers = { authorization: "Bearer test-token" };

async function start(t: TestContext) {
  const dir = tempDir(t);
  const clock = new FakeClock("2026-11-28T09:00:00Z");
  const config = loadConfig({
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

test("the intake returns a fresh copy of the main agent's status without a token", async (t) => {
  const { clock, intake, sandbox } = await start(t);
  const initial = await ask(intake, "/v1/status");
  assert.equal(initial.status, 200);
  assert.deepEqual(initial.json(), { mood: null, mood_face: null, outfit: null, avatar_revision: null, sleep: { state: "awake" }, sleepiness: 0, awake_seconds: 0, activity: "idle" });

  clock.advance(6 * 60);
  assert.equal((await ask(sandbox, "/v1/mood", { headers, json: { agent: "main", mood: "Calm", face: "neutral" } })).status, 204);
  const wake_at = "2026-11-28T16:00:00Z";
  assert.equal((await ask(sandbox, "/v1/sleep", { headers, json: { agent: "main", wake_at } })).status, 200);
  assert.deepEqual((await ask(intake, "/v1/status")).json(), {
    mood: "Calm", mood_face: "neutral", outfit: null, avatar_revision: null, sleep: { state: "falling_asleep", wake_at: "2026-11-28T16:00:00.000+00:00" }, sleepiness: 25, awake_seconds: 21_600, activity: "idle",
  });
});

test("both intake status responses advertise carry support", async (t) => {
  const { intake } = await start(t);
  for (const pathname of ["/v1/status", "/v1/status?avatar_photo=1"]) {
    const answer = await ask(intake, pathname);
    assert.equal(answer.status, 200);
    assert.equal(answer.headers["x-penelope-event-carry"], "1", pathname);
  }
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

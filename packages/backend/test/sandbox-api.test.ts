import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { describe, it } from "node:test";

import { Inbox } from "../src/a2a/inbox.ts";
import { SubAgents } from "../src/agents.ts";
import { Assets } from "../src/assets.ts";
import { loadConfig } from "../src/config.ts";
import { Conversation } from "../src/conversation.ts";
import { openDatabase } from "../src/db.ts";
import { ModelSettings } from "../src/model-settings.ts";
import { Heartbeat } from "../src/heartbeat.ts";
import { close, listenTcp } from "../src/http.ts";
import { MemoryView } from "../src/memory-view.ts";
import { Memory } from "../src/memory.ts";
import { Queue } from "../src/queue.ts";
import { ActivityRecord } from "../src/record.ts";
import { sandboxHandler } from "../src/sandbox-api.ts";
import { Schedules } from "../src/schedules.ts";
import { Sleep } from "../src/sleep.ts";
import { Sleepiness } from "../src/sleepiness.ts";
import { Sources } from "../src/sources.ts";
import { Usage } from "../src/usage.ts";
import { ask, type Ask, FakeClock, tempDir } from "./support.ts";

const TOKEN = "the-real-token";

async function setup(
  t: { after: (fn: () => void | Promise<void>) => void },
  token: string | undefined = TOKEN,
  options: { inline?: string[]; delivery?: Record<string, "now" | "batch">; timeZone?: string } = {},
) {
  const dir = tempDir(t);
  const clock = new FakeClock("2026-11-14T09:00:00Z");
  const db = openDatabase(path.join(dir, "backend.sqlite"));
  const timeZone = options.timeZone ?? "UTC";
  const queue = new Queue(db, new Sources(path.join(dir, "sources"), timeZone), {
    now: clock.now,
    inline: new Set(options.inline ?? ["ui", "control"]),
    builtinDelivery: { self: "now", ...options.delivery },
    batch: { quietMs: 300_000, maxMs: 1_800_000 },
    timeZone,
    redeliverMs: 300_000,
  });
  const assets = new Assets(path.join(dir, "assets"));
  const conversation = new Conversation(db);
  const agents = new SubAgents(db, { now: clock.now });
  const memoryDir = path.join(dir, "memory");
  mkdirSync(memoryDir);
  const memory = new Memory(memoryDir, { name: "penelope-backend", email: "backend@penelope.invalid" });
  const memoryView = new MemoryView(memoryDir, db, { ...loadConfig({}, assert.fail).memoryView, now: clock.now, timeZone });
  const schedules = new Schedules(db, { now: clock.now, timeZone });
  const inbox = new Inbox(db, queue, { assets, now: clock.now, limits: { deadlineMs: 86_400_000, maxOpenTasks: 3 } });
  const record = new ActivityRecord(db, { now: clock.now, timeZone, sleepReportTimeoutMs: 60 * 60_000 });
  const modelSettings = new ModelSettings(db, clock.now);
  const usage = new Usage(db, clock.now, timeZone);
  const sleepiness = new Sleepiness(db, clock.now, timeZone);
  const logs: string[] = [];
  const log = (line: string) => logs.push(line);
  const heartbeat = new Heartbeat(queue, conversation, { now: clock.now, random: Math.random, inbox, record, sleepiness, log });
  const sleep = new Sleep(db, queue, sleepiness, {
    now: clock.now, timeZone, limits: { threshold: 90, defaultMs: 480 * 60_000, maxMs: 720 * 60_000 },
    notes: (at, since) => heartbeat.notes(at, since), log,
  });
  const server = await listenTcp(
    sandboxHandler({ token, queue, conversation, agents, schedules, memory, memoryView, inbox, record, usage, modelSettings, sleepiness, sleep, now: clock.now, log }),
    "127.0.0.1", 0,
  );
  const { port } = server.address() as AddressInfo;
  t.after(async () => {
    await close(server);
    db.close();
  });
  const call = (pathname: string, options: Ask = {}) =>
    ask({ port }, pathname, { ...options, headers: { connection: "close", authorization: `Bearer ${TOKEN}`, ...options.headers } });
  return { queue, conversation, record, sleep, schedules, memoryDir, memoryView, sourcesDir: path.join(dir, "sources"), call, logs, inbox, db, clock, modelSettings };
}

const self = (id: string) => ({ agent: "main", id, summary: `note ${id}`, payload: { id } });

describe("the sandbox's API", () => {
  const usageReport = {
    agent: "main", report_id: "6d0edb56-fdfe-4017-8c7a-919baf1f31fc",
    entries: [{ ended_at: "2026-11-14T10:00:00Z", model: "unknown", purpose: "sub_agent",
      tokens: { input: 1, output: 0, cache_read: 0, cache_write: 0 }, usd: null }],
  };

  it("can finish a turn, commit memory and ack after usage storage failed", async (t) => {
    const { call, db, memoryDir, logs } = await setup(t);
    await call("/v1/self-events", { json: self("work") });
    const [event] = (await call("/v1/events?agent=main")).json().events;
    db.exec("DROP TABLE usage_daily");
    assert.equal((await call("/v1/usage", { json: usageReport })).status, 500);
    assert.doesNotMatch(logs.join("\n"), /usage_daily/);
    writeFileSync(path.join(memoryDir, "always.md"), "kept");
    assert.equal((await call("/v1/turns/end", { json: { agent: "main", turn_id: "done" } })).status, 204);
    assert.equal(execFileSync("git", ["show", "HEAD:always.md"], { cwd: memoryDir, encoding: "utf8" }), "kept");
    assert.equal((await call("/v1/events/ack", { json: { agent: "main", seqs: [event.seq] } })).status, 204);
  });

  it("accepts usage only from main without exposing the totals", async (t) => {
    const { call } = await setup(t);
    const json = usageReport;
    assert.equal((await call("/v1/usage", { json: { ...json, agent: "other" } })).status, 400);
    assert.equal((await call("/v1/usage", { json })).status, 204);
    assert.equal((await call("/v1/usage")).status, 405);
  });

  it("requires the sandbox token and main agent to report a Claude window", async (t) => {
    const { call } = await setup(t);
    const json = { agent: "main", window: "5h", observed_at: "2026-11-14T09:00:00Z", utilization: 0.7, reset_at: "2026-11-14T12:00:00Z" };
    assert.equal((await call("/v1/claude-limits", { json, headers: { authorization: "" } })).status, 401);
    assert.equal((await call("/v1/claude-limits", { json: { ...json, agent: "other" } })).status, 400);
    assert.equal((await call("/v1/claude-limits", { json })).status, 204);
  });

  describe("authentication", () => {
    it("refuses a request without the real token", async (t) => {
      const { call } = await setup(t);
      for (const authorization of ["", "Bearer surrogate", `Basic ${TOKEN}`, `Bearer ${TOKEN}x`]) {
        const answer = await call("/v1/events?agent=main&wait=0", { headers: { authorization } });
        assert.equal(answer.status, 401, authorization);
        assert.equal(typeof answer.json().error, "string");
      }
    });

    it("refuses everyone when no token is set", async (t) => {
      const { call } = await setup(t, "");
      assert.equal((await call("/v1/events?agent=main&wait=0")).status, 401);
    });
  });

  it("reads the saved model without changing the catalog, default or selection", async (t) => {
    const { call, clock, modelSettings } = await setup(t);
    const selection = { model: "test/chosen", thinking: "low" };
    const report = await call("/v1/model-settings", { method: "PUT", json: {
      agent: "main",
      models: [{ provider: "test", id: "chosen", name: "Chosen", context_window: 1024, thinking_levels: ["low", "high"] }],
      default: { ...selection, thinking: "high" },
      night_default: null,
    } });
    assert.equal(report.status, 200);
    modelSettings.save(selection);
    clock.advance(1);
    const before = modelSettings.read();
    const answer = await call("/v1/model-settings?agent=main");
    assert.equal(answer.status, 200);
    assert.deepEqual(answer.json(), { selection, night_selection: null, sub_agent_selection: null });
    assert.deepEqual(modelSettings.read(), before);
    clock.advance(1);
    assert.deepEqual(modelSettings.read(), { models: [], default: null, night_default: null, selection: before.selection, night_selection: null, sub_agent_selection: null });
  });

  it("answers the night selection with the daytime one, and keeps the reported night default", async (t) => {
    const { call, modelSettings } = await setup(t);
    const catalog = {
      agent: "main",
      models: [{ provider: "test", id: "chosen", name: "Chosen", context_window: 1024, thinking_levels: ["low", "high"] }],
      default: { model: "test/chosen", thinking: "high" },
      night_default: { thinking: "low" },
    };
    assert.equal((await call("/v1/model-settings", { method: "PUT", json: catalog })).status, 200);
    const night = { model: "test/chosen", thinking: "low" };
    modelSettings.saveNight(night);
    assert.deepEqual((await call("/v1/model-settings", { method: "PUT", json: catalog })).json(), { selection: null, night_selection: night, sub_agent_selection: null });
    assert.deepEqual((await call("/v1/model-settings?agent=main")).json(), { selection: null, night_selection: night, sub_agent_selection: null });
    assert.deepEqual(modelSettings.read().night_default, { thinking: "low" });
    const invalid = await call("/v1/model-settings", { method: "PUT", json: { ...catalog, night_default: { model: "no-slash" } } });
    assert.equal(invalid.status, 400);
  });

  it("rejects a model catalog that omits night_default", async (t) => {
    const { call } = await setup(t);
    const answer = await call("/v1/model-settings", { method: "PUT", json: { agent: "main", models: [], default: null } });
    assert.equal(answer.status, 400);
  });

  it("answers 405 to an unsupported method on the model settings path", async (t) => {
    const { call } = await setup(t);
    const answer = await call("/v1/model-settings", { method: "POST" });
    assert.equal(answer.status, 405);
  });

  it("keeps the sleepiness peak but shows the smaller context after compaction or a model switch", async (t) => {
    const { call } = await setup(t);
    const end = (turn_id: string, tokens: number, context_window: number) =>
      call("/v1/turns/end", { json: { agent: "main", turn_id, context: { tokens, context_window } } });
    assert.equal((await end("full", 9_000, 10_000)).status, 204);
    assert.equal((await end("smaller", 1_000, 20_000)).status, 204);
    const status = await call("/v1/status?agent=main");
    assert.equal(status.status, 200);
    assert.deepEqual(status.json(), { sleep: { state: "awake" }, sleepiness: 90, awake_seconds: 0, context: { tokens: 1_000, context_window: 20_000 }, mood: null, mood_face: null, outfit: null, avatar_revision: null, paused: false });
  });

  it("uses time awake when a runner does not report context", async (t) => {
    const { call, clock } = await setup(t);
    clock.advance(6 * 60);
    assert.equal((await call("/v1/turns/end", { json: { agent: "main", turn_id: "legacy" } })).status, 204);
    const status = await call("/v1/status?agent=main");
    assert.equal(status.status, 200);
    assert.deepEqual(status.json(), { sleep: { state: "awake" }, sleepiness: 25, awake_seconds: 21_600, mood: null, mood_face: null, outfit: null, avatar_revision: null, paused: false });
  });

  it("rejects a context report that cannot describe a model window", async (t) => {
    const { call } = await setup(t);
    const end = await call("/v1/turns/end", { json: { agent: "main", turn_id: "invalid", context: { tokens: 0, context_window: 0 } } });
    assert.equal(end.status, 400);
  });

  it("does not use night workers or sub-agents to measure the main context", async (t) => {
    const { call } = await setup(t);
    const context = { tokens: 9_000, context_window: 10_000 };
    assert.equal((await call("/v1/turns/end", { json: { agent: "research", turn_id: "child", context } })).status, 204);
    const night = { seq: 7, stage: "reflection" };
    assert.equal((await call("/v1/turns/end", { json: { agent: "main", turn_id: "night", night, context } })).status, 204);
    assert.deepEqual((await call("/v1/status?agent=main")).json(), { sleep: { state: "awake" }, sleepiness: 0, awake_seconds: 0, mood: null, mood_face: null, outfit: null, avatar_revision: null, paused: false });
  });

  describe("mood", () => {
    it("replaces the current mood with the latest sentence from the main session", async (t) => {
      const { call } = await setup(t);
      const set = (mood: string) => call("/v1/mood", { json: { agent: "main", mood, face: "happy" } });
      const read = async () => (await call("/v1/status?agent=main")).json().mood;

      assert.equal(await read(), null);
      assert.equal((await set("Calm and curious.")).status, 204);
      assert.equal(await read(), "Calm and curious.");
      assert.equal((await set("  すこし嬉しい。🌱  ")).status, 204);
      assert.equal(await read(), "すこし嬉しい。🌱");
    });

    it("rejects a mood without a face and keeps the saved mood and face", async (t) => {
      const { call } = await setup(t);
      assert.equal((await call("/v1/mood", { json: { agent: "main", mood: "Calm.", face: "happy" } })).status, 204);
      assert.equal((await call("/v1/mood", { json: { agent: "main", mood: "Curious." } })).status, 400);
      const { mood, mood_face } = (await call("/v1/status?agent=main")).json();
      assert.deepEqual([mood, mood_face], ["Calm.", "happy"]);
    });

    it("rejects text that is not a short, nonempty line without changing the saved mood", async (t) => {
      const { call } = await setup(t);
      const set = (mood: unknown) => call("/v1/mood", { json: { agent: "main", mood, face: "happy" } });
      const mood = "🌱".repeat(160);
      assert.equal((await set(mood)).status, 204);
      for (const invalid of [null, 1, "  ", "first\nsecond", "a\0b", mood + "🌱"]) {
        assert.equal((await set(invalid)).status, 400, JSON.stringify(invalid));
      }
      assert.equal((await call("/v1/status?agent=main")).json().mood, mood);
    });

    it("does not let a sub-agent set the main agent's mood", async (t) => {
      const { call } = await setup(t);
      assert.equal((await call("/v1/mood", { json: { agent: "research", mood: "Curious.", face: "thinking" } })).status, 400);
    });
  });

  describe("sleep", () => {
    it("delivers only the switch until wake, then delivers both now and batch events with the wake notice", async (t) => {
      const { call, clock, queue } = await setup(t);
      const take = async (after = 0) => (await call(`/v1/events?agent=main&after=${after}`)).json().events;
      const wake_at = "2026-11-14T09:02:00.000Z";
      const response = await call("/v1/sleep", { json: { agent: "main", wake_at } });
      assert.deepEqual([response.status, response.json()], [200, { wake_at: "2026-11-14T09:02:00.000+00:00", duration_seconds: 120, clamped: false }]);
      await call("/v1/self-events", { json: self("after-sleep") });
      const batch = queue.accept({ source: "news", id: "waiting", occurred_at: new Date(clock.now()).toISOString(), summary: "News", payload: null }).seq;
      const [control, ...more] = await take();
      assert.equal(control.source, "control");
      assert.deepEqual(more, []);
      assert.deepEqual(await take(control.seq), []);

      clock.advance(2);
      const events = await take(control.seq);
      assert.deepEqual(events.map((event: { source: string }) => event.source), ["self", "news", "wake"]);
      assert.equal(events[1].seq, batch);
      assert.deepEqual(await take(events[2].seq), []);
    });

    it("includes still-open A2A work in the wake notice even with heartbeat off", async (t) => {
      const { call, clock, inbox } = await setup(t);
      const wake_at = "2026-11-14T09:02:00Z";
      await call("/v1/sleep", { json: { agent: "main", wake_at } });
      const task = inbox.receive("helper", { messageId: "review", text: "Review this" });
      clock.advance(2);
      const { events } = (await call("/v1/events?agent=main")).json();
      const wake = events.find((event: { source: string }) => event.source === "wake");
      assert.deepEqual(wake?.pending.a2a_tasks.items.map((item: { task_id: string }) => item.task_id), [task.taskId]);
    });

    it("replaces the wake time while falling asleep without starting another switch", async (t) => {
      const { call } = await setup(t, TOKEN, { timeZone: "Asia/Tokyo" });
      const first = "2026-11-14T09:05:00.000Z";
      const wake_at = "2026-11-14T10:00:00.000Z";
      for (const time of [first, wake_at]) assert.equal((await call("/v1/sleep", { json: { agent: "main", wake_at: time } })).status, 200);
      const { events } = (await call("/v1/events?agent=main")).json();
      assert.deepEqual(events.map((event: { source: string }) => event.source), ["control"]);
      assert.deepEqual((await call("/v1/status?agent=main")).json().sleep, { state: "falling_asleep", wake_at: "2026-11-14T19:00:00.000+09:00" });
    });

    it("clamps a later request to the maximum duration from the first request", async (t) => {
      const { call, clock } = await setup(t, TOKEN, { timeZone: "Asia/Tokyo" });
      await call("/v1/sleep", { json: { agent: "main", wake_at: "2026-11-14T10:00:00Z" } });
      clock.advance(10);
      const response = await call("/v1/sleep", { json: { agent: "main", wake_at: "2026-11-16T09:00:00Z" } });
      assert.deepEqual([response.status, response.json()], [200, {
        wake_at: "2026-11-15T06:00:00.000+09:00", duration_seconds: 42_600, clamped: true,
      }]);
    });

    it("uses the default sleep duration when a turn passes the safety limit", async (t) => {
      const { call } = await setup(t);
      const context = { tokens: 9_100, context_window: 10_000 };
      await call("/v1/turns/end", { json: { agent: "main", turn_id: "full", context } });
      assert.deepEqual((await call("/v1/status?agent=main")).json().sleep, {
        state: "falling_asleep", wake_at: "2026-11-14T17:00:00.000+00:00",
      });
    });

    it("uses one switch when a second sleep begins before the first switch finishes", async (t) => {
      const { call, clock } = await setup(t);
      const take = async (after = 0) => (await call(`/v1/events?agent=main&after=${after}`)).json().events;
      await call("/v1/sleep", { json: { agent: "main", wake_at: "2026-11-14T09:01:00Z" } });
      const [first] = await take();
      assert.equal(first.source, "control");

      clock.advance(1);
      await call("/v1/sleep", { json: { agent: "main", wake_at: "2026-11-14T09:10:00Z" } });
      assert.deepEqual(await take(first.seq), [], "do not hand out a second switch even while the first runner may still be working");

      const done = { result: "done" };
      await call("/v1/sessions/rotated", { json: {
        agent: "main", seq: first.seq, stages: { reflection: done, verifier: done, curator: done, session: done },
      } });
      clock.advance(9);
      assert.deepEqual((await take()).map((event: { source: string }) => event.source), ["wake", "wake"]);
    });

    it("drops context from the old session when the switch finishes after wake", async (t) => {
      const { call, clock } = await setup(t);
      await call("/v1/sleep", { json: { agent: "main", wake_at: "2026-11-14T09:01:00Z" } });
      const [control] = (await call("/v1/events?agent=main")).json().events;
      clock.advance(1);
      await call("/v1/status?agent=main");
      await call("/v1/turns/end", { json: {
        agent: "main", turn_id: "old-session", context: { tokens: 6100, context_window: 10000 },
      } });
      clock.advance(10);
      const done = { result: "done" };
      await call("/v1/sessions/rotated", { json: {
        agent: "main", seq: control.seq, stages: { reflection: done, verifier: done, curator: done, session: done },
      } });
      const context = { tokens: 500, context_window: 10000 };
      await call("/v1/turns/end", { json: { agent: "main", turn_id: "new-session", context } });
      assert.deepEqual((await call("/v1/status?agent=main")).json(), {
        sleep: { state: "awake" }, sleepiness: 5, awake_seconds: 600, context, mood: null, mood_face: null, outfit: null, avatar_revision: null, paused: false,
      });
    });

    it("refuses a sub-agent's sleep request", async (t) => {
      const { call } = await setup(t);
      assert.equal((await call("/v1/sleep", { json: { agent: "research", wake_at: "2026-11-14T10:00:00Z" } })).status, 400);
    });
  });

  describe("taking events", () => {
    it("hands over what is due, inline ones with their payload", async (t) => {
      const { call } = await setup(t);
      assert.equal((await call("/v1/self-events", { json: self("s-1") })).status, 202);
      const answer = await call("/v1/events?agent=main&wait=0");
      assert.equal(answer.status, 200);
      const { events } = answer.json();
      assert.equal(events.length, 1);
      assert.equal(events[0].source, "self");
      assert.equal(events[0].summary, "note s-1");
      assert.equal(events[0].delivery, "now");
      assert.equal(events[0].inline, false);
      assert.deepEqual(events[0].appended.lines, [1, 1]);
    });

    it("answers an empty list when nothing came within the wait", async (t) => {
      const { call } = await setup(t);
      const started = Date.now();
      const answer = await call("/v1/events?agent=main&after=0&wait=1");
      assert.deepEqual(answer.json(), { events: [] });
      assert.ok(Date.now() - started >= 900);
    });

    it("answers as soon as an event comes in during the wait", async (t) => {
      const { call, queue } = await setup(t);
      const started = Date.now();
      const polled = call("/v1/events?agent=main&wait=30");
      setTimeout(() => {
        queue.accept(
          { source: "ui", id: "m-1", occurred_at: new Date().toISOString(), summary: "hi", payload: { text: "hi" } },
          { builtin: true },
        );
      }, 200);
      const { events } = (await polled).json();
      assert.equal(events[0].inline, true);
      assert.deepEqual(events[0].payload, { text: "hi" });
      assert.ok(Date.now() - started < 5000);
    });

    it("does not hand an acked event over again", async (t) => {
      const { call } = await setup(t);
      await call("/v1/self-events", { json: self("s-1") });
      const [first] = (await call("/v1/events?agent=main&wait=0")).json().events;
      const ack = await call("/v1/events/ack", { json: { agent: "main", seqs: [first.seq] } });
      assert.equal(ack.status, 204);
      assert.deepEqual((await call("/v1/events?agent=main&after=0&wait=0")).json(), { events: [] });
    });

    it("refuses a poll without the agent or with a bad after or wait", async (t) => {
      const { call } = await setup(t);
      assert.equal((await call("/v1/events?wait=0")).status, 400);
      assert.equal((await call("/v1/events?agent=main&after=x&wait=0")).status, 400);
      assert.equal((await call("/v1/events?agent=main&wait=-1")).status, 400);
    });

    it("refuses a poll from an agent other than main, for now", async (t) => {
      const { call } = await setup(t);
      const answer = await call("/v1/events?agent=child&wait=0");
      assert.equal(answer.status, 400);
      assert.equal(typeof answer.json().error, "string");
    });

    it("refuses an ack whose seqs are not integers", async (t) => {
      const { call } = await setup(t);
      assert.equal((await call("/v1/events/ack", { json: { agent: "main", seqs: ["1"] } })).status, 400);
      assert.equal((await call("/v1/events/ack", { json: { seqs: [1] } })).status, 400);
    });
  });

  describe("events to herself", () => {
    it("are queued once per id", async (t) => {
      const { call } = await setup(t);
      assert.equal((await call("/v1/self-events", { json: self("s-1") })).status, 202);
      assert.equal((await call("/v1/self-events", { json: self("s-1") })).status, 202);
      assert.equal((await call("/v1/events?agent=main&wait=0")).json().events.length, 1);
    });

    it("are refused without an id", async (t) => {
      const { call } = await setup(t);
      assert.equal((await call("/v1/self-events", { json: { agent: "main", summary: "x", payload: 1 } })).status, 400);
    });
  });

  describe("the ends of her background jobs", () => {
    const ended = (id: string, agent = "main") => ({
      agent,
      id,
      summary: `[exit 0] make test`,
      payload: { job: id, command: "make test", end: "exited", exit_code: 0, tail: "ok\n" },
    });

    it("accepts but drops job and self notices during a pause without losing the job record", async (t) => {
      const { call, sleep, schedules, record, queue } = await setup(t);
      sleep.setPaused(true, schedules);
      const job = ended("j-1");
      const payload = { ...job.payload, started_at: "2026-11-14T08:59:59Z", ended_at: "2026-11-14T09:00:00Z", seconds: 1 };
      assert.equal((await call("/v1/job-events", { json: { ...job, payload } })).status, 202);
      assert.equal((await call("/v1/self-events", { json: self("s-1") })).status, 202);
      assert.deepEqual(record.day({ day: "2026-11-14" }).rows.map(r => r.id), ["j-1"]);
      sleep.setPaused(false, schedules);
      assert.deepEqual(queue.take({ after: 0 }).map(e => e.source), ["resume"]);
    });

    it("are queued as `job` events with no stream, once per id", async (t) => {
      // Guards against: the end of a job going in as a `self` event, which would make it share the inline setting of
      // the sub-agents' notices (ADR-0030).
      const { call, sourcesDir } = await setup(t, TOKEN, { inline: ["ui", "job", "control"], delivery: { job: "now" } });
      assert.equal((await call("/v1/job-events", { json: ended("j-1") })).status, 202);
      assert.equal((await call("/v1/job-events", { json: ended("j-1") })).status, 202);
      const { events } = (await call("/v1/events?agent=main&wait=0")).json();
      assert.equal(events.length, 1);
      assert.equal(events[0].source, "job");
      assert.equal(events[0].stream, undefined);
      assert.equal(events[0].id, "j-1");
      assert.equal(events[0].delivery, "now");
      assert.equal(events[0].inline, true);
      assert.deepEqual(events[0].payload, ended("j-1").payload);
      const [file] = readdirSync(path.join(sourcesDir, "job"));
      assert.match(file!, /^\d{4}-\d{2}-\d{2}\.jsonl$/);
      const [line] = readFileSync(path.join(sourcesDir, "job", file!), "utf8")
        .trim()
        .split("\n")
        .map((text) => JSON.parse(text));
      assert.equal(line.source, "job");
      assert.equal(line.id, "j-1");
    });

    it("are refused from a sub-agent, which has no jobs", async (t) => {
      const { call } = await setup(t);
      const answer = await call("/v1/job-events", { json: ended("j-1", "child") });
      assert.equal(answer.status, 400);
      assert.equal((await call("/v1/events?agent=main&wait=0")).json().events.length, 0);
    });

    it("are refused without an id, a summary or a payload", async (t) => {
      const { call } = await setup(t);
      assert.equal((await call("/v1/job-events", { json: { agent: "main", summary: "x", payload: 1 } })).status, 400);
      assert.equal((await call("/v1/job-events", { json: { agent: "main", id: "j-1", payload: 1 } })).status, 400);
      assert.equal((await call("/v1/job-events", { json: { agent: "main", id: "j-1", summary: "x" } })).status, 400);
    });
  });

  describe("activity", () => {
    const at = "2026-11-14T09:00:00Z";
    it("keeps the confirmed house speech ID on the turn the runner names", async (t) => {
      const { call, record } = await setup(t);
      const report = await call("/v1/activity", { json: { agent: "main", activities: [
        { kind: "turn_start", at, turn_id: "t-other" },
        { kind: "house_reply", at, turn_id: "t-speaker", speech_id: "house-1" },
      ] } });
      assert.equal(report.status, 204, report.text);
      const detail = record.turn("t-speaker");
      assert.deepEqual(detail.house_reply_ids, ["house-1"]);
      assert.equal(detail.turn.replies, 1);
      assert.deepEqual(record.turn("t-other").house_reply_ids ?? [], []);
    });

    it("is refused when a block is not one of the kinds", async (t) => {
      const { call } = await setup(t);
      for (const activity of [
        { kind: "token", at, turn_id: "t-1", text: "a" },
        { kind: "thinking", at, turn_id: "t-1" },
        { kind: "tool_call", at, turn_id: "t-1", call_id: "c-1", arguments: {} },
        { kind: "tool_result", at, turn_id: "t-1", call_id: "c-1", is_error: "no", output: "" },
        { kind: "turn_start", at: "now", turn_id: "t-1" },
        { kind: "turn_start", at },
      ]) {
        const answer = await call("/v1/activity", { json: { agent: "main", activities: [activity] } });
        assert.equal(answer.status, 400, JSON.stringify(activity));
      }
    });

    it("keeps none of a request with one block of the wrong shape", async (t) => {
      const { call, record } = await setup(t);
      const activities = [
        { kind: "turn_start", at, turn_id: "t-1" },
        { kind: "thinking", at, turn_id: "t-1" },
      ];
      assert.equal((await call("/v1/activity", { json: { agent: "main", activities } })).status, 400);
      assert.deepEqual(record.day({ day: "2026-11-14" }).rows, []);
    });
  });

  describe("memory reference repairs", () => {
    it("commits exactly the repaired files separately from the curator's move", async (t) => {
      const { call, memoryDir } = await setup(t);
      const git = (...args: string[]) => execFileSync("git", args, { cwd: memoryDir, encoding: "utf8" });
      writeFileSync(path.join(memoryDir, "new.md"), "the moved topic");
      writeFileSync(path.join(memoryDir, "a[1].md"), "[topic](old.md)");
      assert.equal((await call("/v1/turns/end", { json: { agent: "main", turn_id: "curator", night: { seq: 7, stage: "curator" } } })).status, 204);
      writeFileSync(path.join(memoryDir, "a[1].md"), "[topic](new.md)");
      writeFileSync(path.join(memoryDir, "a1.md"), "unrelated change");
      const repair = { paths: ["a[1].md"], moves: [{ from: "old.md", to: "new.md" }], night: { seq: 7, turn_id: "curator" } };
      assert.equal((await call("/v1/memory/repairs", { json: { agent: "main", ...repair } })).status, 204);
      assert.equal(git("show", "HEAD^:a[1].md"), "[topic](old.md)");
      assert.equal(git("diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"), "a[1].md\n");
      assert.equal(git("log", "-1", "--format=format:%B"),
        'Runner: repair memory references\n\n"old.md" → "new.md"\n\nNight-stage: reference-repair\nNight: 7\nRepair-turn: curator\n');
    });

    it("does not accept an unscoped repair commit", async (t) => {
      const { call, memoryDir } = await setup(t);
      writeFileSync(path.join(memoryDir, "always.md"), "unrelated change");
      for (const paths of [[], ["../always.md"], [".git/config"]]) {
        assert.equal((await call("/v1/memory/repairs", { json: { agent: "main", paths, moves: [{ from: "old.md", to: "new.md" }] } })).status, 400);
      }
      assert.ok(!existsSync(path.join(memoryDir, ".git")));
    });
  });

  describe("the end of a turn", () => {
    it("commits /memory", async (t) => {
      const { call, memoryDir } = await setup(t);
      writeFileSync(path.join(memoryDir, "always.md"), "# always\n");
      const answer = await call("/v1/turns/end", { json: { agent: "main", turn_id: "t-9" } });
      assert.equal(answer.status, 204);
      const log = execFileSync("git", ["-c", `safe.directory=${memoryDir}`, "log", "--format=%s"], { cwd: memoryDir, encoding: "utf8" });
      assert.equal(log, "Turn t-9\n");
    });

    it("answers 500 when the commit fails, and commits what is left at the next end", async (t) => {
      // Guards against: a turn's end taken as committed when /memory was not (docs/backend.md).
      const { call, memoryDir } = await setup(t);
      writeFileSync(path.join(memoryDir, "always.md"), "# always\n");
      writeFileSync(path.join(memoryDir, ".git"), "not a repository\n");
      assert.equal((await call("/v1/turns/end", { json: { agent: "main", turn_id: "t-1" } })).status, 500);
      rmSync(path.join(memoryDir, ".git"));
      assert.equal((await call("/v1/turns/end", { json: { agent: "main", turn_id: "t-2" } })).status, 204);
      const files = execFileSync("git", ["-c", `safe.directory=${memoryDir}`, "ls-files"], { cwd: memoryDir, encoding: "utf8" });
      assert.equal(files, "always.md\n");
    });

    it("logs the reason and affected count, not the paths from a Git commit error", async (t) => {
      const { call, memoryDir, logs } = await setup(t);
      execFileSync("git", ["init", "--quiet", "--initial-branch=main"], { cwd: memoryDir });
      writeFileSync(path.join(memoryDir, "private-note.md"), "private text");
      writeFileSync(path.join(memoryDir, ".git", "index.lock"), "");
      const answer = await call("/v1/turns/end", { json: { agent: "main", turn_id: "t-lock" } });

      assert.deepEqual(logs, ["memory: a turn could not be committed: git add: index.lock (affected=1)"]);
      assert.deepEqual(answer.json(), { error: "/memory could not be committed" });
    });

    it("distinguishes unreadable worktree files from an existing index lock", { skip: process.geteuid?.() === 0 }, async (t) => {
      const { call, memoryDir, logs } = await setup(t);
      writeFileSync(path.join(memoryDir, "unreadable.md"), "private text", { mode: 0o000 });
      await call("/v1/turns/end", { json: { agent: "main", turn_id: "t-denied" } });

      assert.deepEqual(logs, ["memory: a turn could not be committed: git add: permission denied (affected=1)"]);
    });

    it("keeps how the turn went and what it was given for the record", async (t) => {
      const { call, record } = await setup(t);
      const answer = await call("/v1/turns/end", { json: { agent: "main", turn_id: "t-9", result: "failed", reason: "the model's request failed", seqs: [] } });
      assert.equal(answer.status, 204);
      const { turn } = record.turn("t-9");
      assert.deepEqual([turn.result, turn.reason], ["failed", "the model's request failed"]);
    });

    it("is refused with a result, seqs or a night not of their shape", async (t) => {
      const { call } = await setup(t);
      for (const extra of [{ result: "crashed" }, { seqs: ["1"] }, { night: { seq: 1, stage: "dream" } }, { reason: 3 }]) {
        assert.equal((await call("/v1/turns/end", { json: { agent: "main", turn_id: "t-9", ...extra } })).status, 400, JSON.stringify(extra));
      }
    });
  });

  describe("schedules", () => {
    it("are made, listed and deleted", async (t) => {
      const { call } = await setup(t);
      const made = await call("/v1/schedules", { json: { agent: "main", reason: "every morning", cron: "0 9 * * *" } });
      assert.equal(made.status, 201);
      const schedule = made.json();
      assert.deepEqual(schedule, { id: schedule.id, agent: "main", reason: "every morning", cron: "0 9 * * *" });
      assert.deepEqual((await call("/v1/schedules?agent=main")).json(), { schedules: [schedule] });
      assert.equal((await call(`/v1/schedules/${schedule.id}?agent=main`, { method: "DELETE" })).status, 204);
      assert.equal((await call(`/v1/schedules/${schedule.id}?agent=main`, { method: "DELETE" })).status, 404);
      assert.deepEqual((await call("/v1/schedules?agent=main")).json(), { schedules: [] });
    });

    it("are refused with both a cron expression and a time, or neither, or a bad one", async (t) => {
      const { call } = await setup(t);
      const at = "2026-11-15T09:00:00Z";
      for (const body of [
        { agent: "main", reason: "x", cron: "0 9 * * *", at },
        { agent: "main", reason: "x" },
        { agent: "main", reason: "x", cron: "nonsense" },
        { agent: "main", reason: "x", at: "tomorrow" },
        { agent: "main", cron: "0 9 * * *" },
      ]) {
        assert.equal((await call("/v1/schedules", { json: body })).status, 400, JSON.stringify(body));
      }
    });
  });

  describe("the switch of the session", () => {
    it("is noted", async (t) => {
      const { call } = await setup(t);
      assert.equal((await call("/v1/sessions/rotated", { json: { agent: "main" } })).status, 204);
    });

    it("keeps the steps of the night for the record", async (t) => {
      const { call, record, clock } = await setup(t);
      const stages = { reflection: { result: "done" }, verifier: { result: "failed", reason: "no context left" }, curator: { result: "done" }, session: { result: "done" } };
      assert.equal((await call("/v1/sessions/rotated", { json: { agent: "main", seq: 7, stages } })).status, 204);
      const [night] = record.day({ day: new Date(clock.now()).toISOString().slice(0, 10), kind: "night" }).rows;
      assert.deepEqual(night?.kind === "night" && [night.result, night.stages], ["failed", stages]);
    });

    it("counts awake time from wake rather than session rotation", async (t) => {
      const { call, clock } = await setup(t);
      const status = async () => (await call("/v1/status?agent=main")).json();
      clock.advance(6 * 60);
      const wake_at = new Date(clock.now() + 480 * 60_000).toISOString();
      await call("/v1/sleep", { json: { agent: "main", wake_at } });
      const [control] = (await call("/v1/events?agent=main")).json().events;
      clock.advance(30);
      const done = { result: "done" };
      await call("/v1/sessions/rotated", { json: {
        agent: "main", seq: control.seq, stages: { reflection: done, verifier: done, curator: done, session: done },
      } });
      await call("/v1/events/ack", { json: { agent: "main", seqs: [control.seq] } });
      clock.advance(1);
      assert.deepEqual(await status(), { sleep: { state: "asleep", wake_at: wake_at.replace("Z", "+00:00") }, sleepiness: 25, awake_seconds: 21_600, mood: null, mood_face: null, outfit: null, avatar_revision: null, paused: false });

      clock.set(wake_at);
      assert.deepEqual(await status(), { sleep: { state: "awake" }, sleepiness: 0, awake_seconds: 0, mood: null, mood_face: null, outfit: null, avatar_revision: null, paused: false });
      clock.advance(60);
      assert.deepEqual(await status(), { sleep: { state: "awake" }, sleepiness: 4, awake_seconds: 3_600, mood: null, mood_face: null, outfit: null, avatar_revision: null, paused: false });
    });

    it("keeps the latest read snapshot when an older night or a legacy report arrives later", async (t) => {
      const { call, clock, memoryDir, memoryView } = await setup(t, TOKEN, { timeZone: "Asia/Tokyo" });
      clock.set("2026-11-14T23:00:00Z");
      writeFileSync(path.join(memoryDir, "guide.md"), "A sample guide\n");
      assert.equal((await call("/v1/turns/end", { json: { agent: "main", turn_id: "day" } })).status, 204);
      const done = { result: "done" };
      const stages = { reflection: done, verifier: done, curator: done, session: done };
      const day = "2026-11-15";
      const body = { agent: "main", stages };
      for (const json of [
        { ...body, seq: 8, memory_reads: { day, files: [{ path: "guide.md", dates: [day, day, "2026-10-01"] }] } },
        { ...body, seq: 7, memory_reads: { day, files: [] } },
        { agent: "main", seq: 8 },
      ]) assert.equal((await call("/v1/sessions/rotated", { json })).status, 204);
      assert.deepEqual((await memoryView.overview()).files[0]?.reads, { count_30_days: 2, last_day: day });
    });

    it("accepts optional memory warnings and weekly review reports without keeping extra fields", async (t) => {
      const { call, record } = await setup(t);
      const done = { result: "done" };
      const over = { total_bytes: 9, target_bytes: 5 };
      const content = { ...done, turn_id: "content" };
      const structure = { ...done, turn_id: "structure" };
      const stages = {
        reflection: done, verifier: { ...done, dropped_records: 2 }, session: done,
        curator: { ...done, always_read_over_target: { ...over, path: "example.md" }, review: {
          content: { ...content, text: "not part of the summary" }, structure,
        } },
      };
      assert.equal((await call("/v1/sessions/rotated", { json: { agent: "main", seq: 7, stages } })).status, 204);
      const [row] = record.day({ day: "2026-11-14" }).rows;
      assert.ok(row?.kind === "night");
      assert.deepEqual(row.stages, { ...stages, curator: { ...done, always_read_over_target: over, review: { content, structure } } });
    });

    it("totals measured summary work even when one job failed, counting one failed night", async (t) => {
      const { call, record, memoryDir } = await setup(t);
      const done = { result: "done" };
      const failed = { result: "failed", reason: "timeout" };
      const turns = [{ ...done, turn_id: "a" }, { ...failed, turn_id: "b" }];
      for (const turn of turns) {
        writeFileSync(path.join(memoryDir, "example.md"), turn.turn_id + "\n");
        const json = { agent: "main", ...turn, night: { seq: 7, stage: "summarizer" } };
        assert.equal((await call("/v1/turns/end", { json })).status, 204);
      }
      const stages = { reflection: done, verifier: done, curator: done, summarizer: { ...failed, turns, text: "discard" }, session: done };
      assert.equal((await call("/v1/sessions/rotated", { json: { agent: "main", seq: 7, stages } })).status, 204);
      const { rows, failures } = record.day({ day: "2026-11-14" });
      assert.equal(failures, 1);
      const [night] = rows;
      assert.ok(night?.kind === "night");
      assert.deepEqual(night.stages.summarizer, {
        ...failed, memory_change: { files: 2, added: 2, removed: 1 },
        turns: [
          { ...turns[0], memory_change: { files: 1, added: 1, removed: 0 } },
          { ...turns[1], memory_change: { files: 1, added: 1, removed: 1 } },
        ],
      });
    });

    it("distinguishes an idle summarizer from a skipped one without reporting zero changes", async (t) => {
      const { call, record } = await setup(t);
      const done = { result: "done" };
      for (const result of ["done", "skipped"]) {
        const verifier = result === "done" ? done : { result: "failed", reason: "timeout" };
        const summarizer = { result, turns: [] };
        const stages = { reflection: done, verifier, curator: done, summarizer, session: done };
        assert.equal((await call("/v1/sessions/rotated", { json: { agent: "main", seq: 7, stages } })).status, 204);
        const [row] = record.day({ day: "2026-11-14" }).rows;
        assert.ok(row?.kind === "night");
        assert.deepEqual(row.stages.summarizer, summarizer);
        assert.deepEqual(record.night(row.id).turns.summarizer, []);
      }
    });

    it("completes sleep when a summary failed before reaching a turn", async (t) => {
      const { call, clock, record } = await setup(t);
      const wake_at = new Date(clock.now() + 480 * 60_000).toISOString();
      await call("/v1/sleep", { json: { agent: "main", wake_at } });
      const [control] = (await call("/v1/events?agent=main")).json().events;
      const done = { result: "done" };
      const failed = { result: "failed", reason: "could not start" };
      const summarizer = { ...failed, turns: [failed] };
      const stages = { reflection: done, verifier: done, curator: done, summarizer, session: done };
      assert.equal((await call("/v1/sessions/rotated", { json: { agent: "main", seq: control.seq, stages } })).status, 204);
      assert.equal((await call("/v1/status?agent=main")).json().sleep.state, "asleep");
      const [night] = record.day({ day: "2026-11-14" }).rows;
      assert.ok(night?.kind === "night");
      assert.deepEqual(night.stages.summarizer, summarizer);
    });

    it("refuses malformed or inconsistent summary jobs", async (t) => {
      const { call } = await setup(t);
      const done = { result: "done" };
      const job = { ...done, turn_id: "a" };
      for (const summarizer of [
        done, { ...done, turns: {} }, { ...done, turns: [done] }, { ...done, turns: [{ result: "skipped" }] },
        { ...done, turns: [{ result: "failed" }] }, { ...done, turns: [job, job] },
        { result: "skipped", turns: [job] },
        { ...done, turns: Array.from({ length: 16 }, (_, i) => ({ ...done, turn_id: String(i) })) },
      ]) {
        const stages = { reflection: done, verifier: done, curator: done, summarizer, session: done };
        assert.equal((await call("/v1/sessions/rotated", { json: { agent: "main", seq: 7, stages } })).status, 400);
      }
    });

    it("reports the committed memory changes separately from each night's stage result", async (t) => {
      const { call, record, memoryDir } = await setup(t);
      const done = { result: "done" };
      const failed = { result: "failed" };
      // Reflection made no edits, but the verifier finished the handoff even though its turn failed.
      writeFileSync(path.join(memoryDir, "notes\tfor tomorrow.md"), "old\nkeep\n");
      await call("/v1/turns/end", { json: { agent: "main", turn_id: "day" } });
      const end = async (stage: string, outcome: { result: string }) => {
        assert.equal((await call("/v1/turns/end", { json: { agent: "main", turn_id: stage, ...outcome, night: { seq: 7, stage } } })).status, 204);
        return { ...outcome, turn_id: stage };
      };
      const reflection = await end("reflection", done);
      writeFileSync(path.join(memoryDir, "handoff.md"), "read this\n");
      const verifier = await end("verifier", failed);
      writeFileSync(path.join(memoryDir, "notes\tfor tomorrow.md"), "keep\nnew\nnewer\n");
      const curator = await end("curator", done);
      assert.equal((await call("/v1/sessions/rotated", { json: { agent: "main", seq: 7, stages: { reflection, verifier, curator, session: done } } })).status, 204);

      const [night] = record.day({ day: "2026-11-14", kind: "night" }).rows;
      assert.ok(night?.kind === "night");
      assert.deepEqual(night.stages, {
        reflection: { ...done, memory_change: { files: 0, added: 0, removed: 0, handoff_changed: false } },
        verifier: { ...failed, memory_change: { files: 1, added: 1, removed: 0 } },
        curator: { ...done, memory_change: { files: 1, added: 2, removed: 1 } },
        session: done,
      });
    });

    it("does not borrow the memory changes of a prior attempt when a stage did not reach a turn", async (t) => {
      const { call, record, memoryDir } = await setup(t);
      writeFileSync(path.join(memoryDir, "handoff.md"), "read this\n");
      const done = { result: "done" };
      const failed = { result: "failed" };
      await call("/v1/turns/end", { json: { agent: "main", turn_id: "first", ...done, night: { seq: 7, stage: "reflection" } } });
      const rotate = (reflection: { result: string; turn_id?: string }) =>
        call("/v1/sessions/rotated", { json: { agent: "main", seq: 7, stages: { reflection, verifier: done, curator: done, session: failed } } });
      assert.equal((await rotate({ ...done, turn_id: "first" })).status, 204);
      const [first] = record.day({ day: "2026-11-14", kind: "night" }).rows;
      assert.ok(first?.kind === "night");
      assert.deepEqual(first.stages.reflection.memory_change, { files: 1, added: 1, removed: 0, handoff_changed: true });

      assert.equal((await rotate(failed)).status, 204);
      assert.deepEqual(record.night(first.id).night.stages.reflection, failed);
    });

    it("accepts only one to three split attempts with distinct curator turn IDs", async (t) => {
      const { call, record } = await setup(t);
      const done = { result: "done" };
      const split = { ...done, turn_id: "split" };
      const rotate = (curator: object) => call("/v1/sessions/rotated", { json: {
        agent: "main", seq: 7, stages: { reflection: done, verifier: done, curator, session: done },
      } });
      for (const splits of [[], [split, split], [done], [{ result: "skipped" }], [{ ...done, turn_id: "a\nb" }],
        Array(4).fill({ result: "failed" }), [{ ...done, turn_id: "daily" }]]) {
        assert.equal((await rotate({ ...done, turn_id: "daily", splits })).status, 400);
      }
      assert.equal((await rotate({ ...done, review: { content: split, structure: done }, splits: [split] })).status, 400);
      const curator = { ...done, turn_id: "daily", splits: [split, { result: "failed" }] };
      assert.equal((await rotate(curator)).status, 204);
      const [row] = record.day({ day: "2026-11-14", kind: "night" }).rows;
      assert.ok(row?.kind === "night");
      assert.deepEqual(row.stages.curator, curator);
    });

    it("is refused with steps not of their shape, or with no seq of their night", async (t) => {
      const { call } = await setup(t);
      const ok = { result: "done" };
      for (const body of [
        { seq: 7, stages: { reflection: ok, verifier: { result: "maybe" }, curator: ok, session: ok } },
        { seq: 7, stages: { reflection: { ...ok, turn_id: "" }, verifier: ok, curator: ok, session: ok } },
        { seq: 7, stages: { reflection: ok, verifier: { ...ok, dropped_records: -1 }, curator: ok, session: ok } },
        { seq: 7, stages: { reflection: ok, curator: { ...ok, always_read_over_target: { total_bytes: 5, target_bytes: 5 } }, session: ok } },
        { seq: 7, stages: { reflection: ok, curator: { ...ok, review: { content: ok } }, session: ok } },
        { seq: 7, stages: { reflection: ok, curator: ok } },
        { stages: { reflection: ok, curator: ok, session: ok } },
        { seq: "7" },
      ]) {
        assert.equal((await call("/v1/sessions/rotated", { json: { agent: "main", ...body } })).status, 400, JSON.stringify(body));
      }
    });
  });

  describe("sub-agents", () => {
    const at = "2026-11-14T09:00:00Z";
    const started = { agent: "review-pr-22", purpose: "review PR 22", closed: false };
    const block = (agent: string, kind: string, extra: Record<string, unknown> = {}) => ({
      agent,
      activities: [{ kind, at, turn_id: "t-1", ...extra }],
    });

    it("records the sub-agent's purpose and closure for the activity record", async (t) => {
      const { call, record } = await setup(t);
      assert.equal((await call("/v1/agents", { json: started })).status, 204);
      assert.equal(record.subAgent(started.agent).sub_agent.closed_at, undefined);
      assert.equal((await call("/v1/agents", { json: { ...started, closed: true } })).status, 204);
      const { sub_agent } = record.subAgent(started.agent);
      assert.equal(sub_agent.purpose, started.purpose);
      assert.ok(sub_agent.closed_at);
    });

    it("are refused as main, under a name of another shape, or without a purpose or closed", async (t) => {
      const { call } = await setup(t);
      for (const body of [
        { ...started, agent: "main" },
        { ...started, agent: "Review" },
        { ...started, agent: "-a" },
        { ...started, agent: "a/b" },
        { ...started, agent: "a".repeat(64) },
        { purpose: "x", closed: false },
        { agent: "a", closed: false },
        { agent: "a", purpose: 1, closed: false },
        { agent: "a", purpose: "x" },
        { agent: "a", purpose: "x", closed: "no" },
      ]) {
        const answer = await call("/v1/agents", { json: body });
        assert.equal(answer.status, 400, JSON.stringify(body));
        assert.equal(typeof answer.json().error, "string");
      }
      assert.equal((await call("/v1/agents")).status, 405);
    });

    it("cannot report a house reply, answer an A2A task or touch the schedules", async (t) => {
      // Guards against: a sub-agent's words reaching the owner or another agent (ADR-0022).
      const { call } = await setup(t);
      const agent = "review-pr-22";
      for (const [pathname, options] of [
        ["/v1/activity", { json: block(agent, "house_reply", { speech_id: "h-1" }) }],
        ["/v1/a2a/replies", { json: { agent, in_reply_to: 1, state: "completed" } }],
        ["/v1/schedules", { json: { agent, reason: "x", cron: "0 9 * * *" } }],
        [`/v1/schedules?agent=${agent}`, {}],
        [`/v1/schedules/s-1?agent=${agent}`, { method: "DELETE" }],
        ["/v1/schedules/s-1", { method: "DELETE" }],
      ] as const) {
        const answer = await call(pathname, options);
        assert.equal(answer.status, 400, pathname);
        assert.equal(typeof answer.json().error, "string");
      }
    });

    it("tell the main agent they stopped by events to herself, under their own stream", async (t) => {
      const { call, sourcesDir } = await setup(t);
      const payload = { reason: "stopped", purpose: "review PR 22", text: "Two comments.\nFirst, ..." };
      const notice = { agent: "review-pr-22", id: "review-pr-22/1", summary: "Two comments.", payload };
      assert.equal((await call("/v1/self-events", { json: notice })).status, 202);
      assert.equal((await call("/v1/self-events", { json: notice })).status, 202);
      const { events } = (await call("/v1/events?agent=main&wait=0")).json();
      assert.equal(events.length, 1);
      assert.equal(events[0].source, "self");
      assert.equal(events[0].stream, "review-pr-22");
      assert.equal(path.dirname(events[0].appended.path), path.join(sourcesDir, "self", "review-pr-22"));
      const line = JSON.parse(readFileSync(events[0].appended.path, "utf8"));
      assert.equal(line.stream, "review-pr-22");
      assert.deepEqual(line.payload, payload);
    });

    it("leave the main agent's events to herself without a stream", async (t) => {
      const { call, sourcesDir } = await setup(t);
      await call("/v1/self-events", { json: self("s-1") });
      const [event] = (await call("/v1/events?agent=main&wait=0")).json().events;
      assert.equal(event.stream, undefined);
      assert.equal(path.dirname(event.appended.path), path.join(sourcesDir, "self"));
    });

    it("cannot put an event to herself under a name of another shape", async (t) => {
      const { call } = await setup(t);
      for (const agent of ["Review", "../x", "a.b", ""]) {
        const answer = await call("/v1/self-events", { json: { ...self("s-1"), agent } });
        assert.equal(answer.status, 400, agent);
      }
      assert.deepEqual((await call("/v1/events?agent=main&wait=0")).json(), { events: [] });
    });

    it("have /memory committed under their name", async (t) => {
      const { call, memoryDir } = await setup(t);
      await call("/v1/agents", { json: started });
      await call("/v1/activity", { json: block("review-pr-22", "turn_start") });
      writeFileSync(path.join(memoryDir, "notes.md"), "# notes\n");
      // The runner sends the turn_end block before the end of the turn.
      await call("/v1/activity", { json: block("review-pr-22", "turn_end") });
      assert.equal((await call("/v1/turns/end", { json: { agent: "review-pr-22", turn_id: "t-1" } })).status, 204);
      const log = execFileSync("git", ["-c", `safe.directory=${memoryDir}`, "log", "--format=%s%n%b"], { cwd: memoryDir, encoding: "utf8" });
      assert.equal(log.trim(), "Turn t-1\nAgent: review-pr-22");
    });

    it("cannot send activity or end a turn under a name of another shape", async (t) => {
      const { call } = await setup(t);
      assert.equal((await call("/v1/activity", { json: block("Dig", "turn_start") })).status, 400);
      assert.equal((await call("/v1/turns/end", { json: { agent: "a b", turn_id: "t-1" } })).status, 400);
    });
  });

  it("answers 413 to a body over the 16 MiB of the spec, and keeps none of it", async (t) => {
    // Guards against: a sandbox that can make the backend read and keep a body of any size.
    const { call, record } = await setup(t);
    const answer = await call("/v1/activity", { json: { agent: "main", activities: [], padding: "x".repeat(16 * 1024 * 1024) } });
    assert.equal(answer.status, 413);
    assert.deepEqual(record.day({ day: "2026-11-14" }).rows, []);
  });

  it("distinguishes unsupported methods from unknown paths", async (t) => {
    const { call } = await setup(t);
    assert.equal((await call("/v1/nothing")).status, 404);
    assert.equal((await call("/v1/sleep")).status, 405);
    const events = await call("/v1/events", { method: "POST" });
    assert.equal(events.status, 405);
    assert.deepEqual(events.json(), { error: "only GET" });
    const schedule = await call("/v1/schedules/s-1");
    assert.equal(schedule.status, 405);
    assert.deepEqual(schedule.json(), { error: "only DELETE" });
  });

  describe("A2A replies", () => {
    it("answers in the task of the a2a event it names, and says what became of the task", async (t) => {
      // Guards against: her answer to another agent not reaching its task.
      const { call, inbox, queue } = await setup(t);
      const task = inbox.receive("claude", { text: "Restart it?", messageId: "m-1" });
      const [event] = queue.take({ after: 0 });
      const asked = await call("/v1/a2a/replies", { method: "POST", json: { agent: "main", in_reply_to: event!.seq, state: "input-required", text: "Which one?" } });
      assert.equal(asked.status, 200);
      assert.deepEqual(asked.json(), { task_id: task.taskId, state: "input-required" });
      assert.equal(inbox.task("claude", task.taskId)!.messages.at(-1)!.text, "Which one?");
    });

    it("does not complete a Task if a reply contains an invalid image", async (t) => {
      const { call, inbox, queue } = await setup(t);
      const task = inbox.receive("claude", { text: "Show me", messageId: "m-1" });
      const [event] = queue.take({ after: 0 });
      const answer = await call("/v1/a2a/replies", { method: "POST", json: {
        agent: "main", in_reply_to: event!.seq, state: "completed", text: "Here it is.",
        images: [{ name: "not-an-image.gif", data: "bm90IGFuIGltYWdl" }],
      } });
      assert.equal(answer.status, 400);
      const unchanged = inbox.task("claude", task.taskId)!;
      assert.equal(unchanged.state, "working");
      assert.deepEqual(unchanged.messages.map((m) => m.text), ["Show me"]);
    });

    it("refuses a reply to an event that is no A2A task's, to a closed task, and a question without text", async (t) => {
      // Guards against: a reply that goes nowhere taken as sent, so that she believes the agent has it.
      const { call, inbox, queue } = await setup(t);
      inbox.receive("claude", { text: "hello", messageId: "m-1" });
      const [event] = queue.take({ after: 0 });
      const reply = (body: Record<string, unknown>) => call("/v1/a2a/replies", { method: "POST", json: { agent: "main", ...body } });
      assert.equal((await reply({ in_reply_to: 9999, state: "completed" })).status, 404);
      assert.equal((await reply({ in_reply_to: event!.seq, state: "input-required" })).status, 400);
      assert.equal((await reply({ in_reply_to: event!.seq, state: "failed" })).status, 400);
      assert.equal((await reply({ state: "completed" })).status, 400);
      assert.equal((await reply({ in_reply_to: event!.seq, state: "completed" })).status, 200);
      const again = await reply({ in_reply_to: event!.seq, state: "completed", text: "more" });
      assert.equal(again.status, 409);
      assert.match(again.json().error, /completed/);
    });
  });
});

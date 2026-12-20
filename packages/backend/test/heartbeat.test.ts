import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import type { Activity } from "@penelope/contract";

import { Inbox } from "../src/a2a/inbox.ts";
import { Assets } from "../src/assets.ts";
import { loadConfig } from "../src/config.ts";
import { Conversation } from "../src/conversation.ts";
import { openDatabase } from "../src/db.ts";
import { Heartbeat } from "../src/heartbeat.ts";
import { PluginNotes } from "../src/plugin-notes.ts";
import { Queue } from "../src/queue.ts";
import { ActivityRecord } from "../src/record.ts";
import { Schedules } from "../src/schedules.ts";
import { Sleep } from "../src/sleep.ts";
import { Sleepiness } from "../src/sleepiness.ts";
import { Sources } from "../src/sources.ts";
import { iso } from "../src/time.ts";
import { FakeClock, tempDir } from "./support.ts";

const QUIET_MINUTES = 60;

function setup(
  t: { after: (fn: () => void) => void },
  { start = "2026-11-16T09:00:00Z", quietMs = QUIET_MINUTES * 60_000, jitterMinutes = 0, random = Math.random } = {},
) {
  const dir = tempDir(t);
  const clock = new FakeClock(start);
  const db = openDatabase(path.join(dir, "backend.sqlite"));
  t.after(() => db.close());
  const queue = new Queue(db, new Sources(path.join(dir, "sources"), "UTC"), {
    now: clock.now,
    inline: new Set(["ui", "control"]),
    builtinDelivery: { ui: "now", cron: "now", a2a: "now", self: "now" },
    batch: { quietMs: 5 * 60_000, maxMs: 30 * 60_000 },
    timeZone: "UTC",
    redeliverMs: 5 * 60_000,
  });
  const conversation = new Conversation(db);
  const record = new ActivityRecord(db, { now: clock.now, timeZone: "UTC", sleepReportTimeoutMs: 60 * 60_000 });
  const inbox = new Inbox(db, queue, {
    assets: new Assets(path.join(dir, "assets")),
    now: clock.now,
    limits: { maxOpenTasks: 3, deadlineMs: 120 * 60_000 },
  });
  const sleepiness = new Sleepiness(db, clock.now, "UTC");
  const pluginNotes = new PluginNotes();
  const heartbeat = new Heartbeat(queue, conversation, { now: clock.now, timing: { quietMs, jitterMinutes }, random, log: () => {}, inbox, record, sleepiness, pluginNotes });
  let turns = 0;
  /** The runner's blocks of one turn: its start, or its end. */
  const turn = (kind: "turn_start" | "turn_end") => {
    if (kind === "turn_start") turns++;
    const activity: Activity = { kind, at: iso(clock.ms), turn_id: `turn-${turns}` };
    conversation.activities("main", [activity]);
  };
  /** Takes what is due and acks it, as the runner does at a turn's end. */
  const takeAll = () => {
    const events = queue.take({ after: 0 });
    queue.ack(events.map((event) => event.seq));
    return events;
  };
  const sleep = new Sleep(db, queue, sleepiness, {
    now: clock.now, timeZone: "UTC", limits: { threshold: 90, defaultMs: 120 * 60_000, maxMs: 120 * 60_000 },
    notes: (at, since) => heartbeat.notes(at, since), log: assert.fail,
  });
  const schedules = new Schedules(db, { now: clock.now, timeZone: "UTC" });
  const pause = (paused: boolean) => sleep.setPaused(paused, schedules);
  return { db, clock, queue, conversation, heartbeat, inbox, record, sleepiness, pluginNotes, turn, takeAll, sleep, pause };
}

describe("the heartbeat", () => {
  it("is queued after the set minutes since the last turn ended", (t) => {
    const { clock, queue, heartbeat, turn } = setup(t);
    turn("turn_start");
    turn("turn_end");
    clock.advance(QUIET_MINUTES - 1);
    heartbeat.tick();
    assert.deepEqual(queue.take({ after: 0 }), []);

    clock.advance(1);
    heartbeat.tick();
    const [event, ...more] = queue.take({ after: 0 });
    assert.deepEqual(more, []);
    assert.equal(event?.source, "heartbeat");
    assert.equal(event?.delivery, "now");
    assert.equal(event?.id, "heartbeat@2026-11-16T10:00:00.000Z");
    assert.equal(Date.parse(event!.occurred_at), clock.ms);
    assert.equal(event?.summary, "no turn for 60 minutes");
    assert.equal(event?.inline, false);
    assert.ok(event && !("pending" in event));
  });

  it("keeps the startup wait across ticks and picks a new wait after a turn", (t) => {
    let draw = 0.99;
    const config = loadConfig({ PENELOPE_HEARTBEAT_MINUTES: "30", PENELOPE_HEARTBEAT_JITTER_MINUTES: "10" }, () => "");
    const { clock, heartbeat, turn, takeAll } = setup(t, { ...config.heartbeat, random: () => draw });
    heartbeat.tick();
    draw = 0;
    clock.advance(30);
    heartbeat.tick();
    clock.advance(9.75);
    heartbeat.tick();
    assert.deepEqual(takeAll(), []);

    clock.advance(0.25);
    heartbeat.tick();
    assert.equal(takeAll()[0]?.summary, "no turn for 40 minutes");

    turn("turn_start");
    clock.advance(1);
    turn("turn_end");
    clock.advance(20);
    heartbeat.tick();
    assert.equal(takeAll()[0]?.summary, "no turn for 20 minutes");
  });

  it("records the chosen wait, not the base or the time of a late tick", (t) => {
    const { clock, heartbeat, takeAll } = setup(t, { quietMs: 30 * 60_000, jitterMinutes: 10, random: () => 0.25 });
    clock.advance(26);
    heartbeat.tick();
    const { summary, appended } = takeAll()[0]!;
    const line = JSON.parse(readFileSync(appended.path, "utf8").split("\n")[appended.lines[0] - 1]!);
    assert.equal(summary, "no turn for 25 minutes");
    assert.equal(line.payload.quiet_minutes, 25);
  });

  it("delivers the status sampled when the heartbeat was queued", (t) => {
    const { clock, heartbeat, queue, sleepiness } = setup(t);
    clock.advance(6 * 60);
    sleepiness.setMood("Quietly hopeful.", "happy");
    heartbeat.tick();
    clock.advance(10);
    sleepiness.setMood("Ready for a break.", "sleepy");
    const [event] = queue.take({ after: 0 });
    assert.deepEqual(event?.status, { sleep: { state: "awake" }, sleepiness: 25, awake_seconds: 21_600, mood: "Quietly hopeful.", mood_face: "happy", outfit: null, avatar_revision: null, paused: false });
  });

  it("delivers only the latest note per source sampled when the heartbeat was queued", (t) => {
    const { clock, heartbeat, queue, pluginNotes } = setup(t);
    clock.advance(QUIET_MINUTES - 0.25);
    pluginNotes.set("room-view", { visitors: [] }, clock.now());
    clock.advance(0.2);
    pluginNotes.set("room-view", { visitors: ["Lee"] }, clock.now());
    clock.advance(0.05);
    pluginNotes.set("builds", ["passing"], clock.now());
    heartbeat.tick();
    pluginNotes.delete("room-view");

    assert.deepEqual(queue.take({ after: 0 })[0]?.plugin_notes, {
      "room-view": { visitors: ["Lee"] },
      builds: ["passing"],
    });
  });

  it("still delivers a heartbeat without notes when a plugin stops refreshing", (t) => {
    const { clock, heartbeat, queue, pluginNotes } = setup(t);
    clock.advance(QUIET_MINUTES - 0.25);
    pluginNotes.set("room-view", { visitors: ["Lee"] }, clock.now());
    clock.advance(0.25);
    heartbeat.tick();

    const [event] = queue.take({ after: 0 });
    assert.equal(event?.source, "heartbeat");
    assert.ok(!("plugin_notes" in event!));
  });

  it("writes since when it counted and how long it waited as the payload", (t) => {
    const { clock, heartbeat, turn, queue } = setup(t);
    turn("turn_start");
    turn("turn_end");
    clock.advance(QUIET_MINUTES);
    heartbeat.tick();
    const { appended } = queue.take({ after: 0 })[0]!;
    // The payload is not handed over (heartbeat is not inline); it is in /sources.
    const line = JSON.parse(readFileSync(appended.path, "utf8").split("\n")[appended.lines[0] - 1]!);
    assert.equal(line.payload.since, "2026-11-16T09:00:00.000Z");
    assert.equal(line.payload.quiet_minutes, QUIET_MINUTES);
  });

  it("includes only unexpired open A2A tasks and points to the sender's latest event", (t) => {
    const { clock, heartbeat, inbox, takeAll } = setup(t);
    inbox.receive("old", { messageId: "expired", text: "Expired request" });
    takeAll();
    clock.advance(60);
    const working = inbox.receive("helper", { messageId: "request", text: "Original request" });
    const waiting = inbox.receive("helper", { messageId: "waiting", text: "Waiting request" });
    const closed = inbox.receive("helper", { messageId: "closed", text: "Finished request" });
    const [request, question, finished] = takeAll();
    inbox.reply({ in_reply_to: request!.seq, state: "input-required", text: "Which one?" });
    inbox.reply({ in_reply_to: question!.seq, state: "input-required", text: "When?" });
    inbox.reply({ in_reply_to: finished!.seq, state: "completed" });
    clock.advance(1);
    const answerAt = iso(clock.ms);
    inbox.receive("helper", { taskId: working.taskId, messageId: "answer", text: "x".repeat(201) + "\nDo not include this body" });
    const [answer] = takeAll();
    clock.advance(59);
    heartbeat.tick();
    const [event] = takeAll();
    assert.deepEqual(event?.pending?.a2a_tasks, {
      items: [
        { sender: "helper", state: "input-required", task_id: waiting.taskId, since: question!.received_at, seq: question!.seq, summary: "Waiting request" },
        { sender: "helper", state: "working", task_id: working.taskId, since: answerAt, seq: answer!.seq, summary: "x".repeat(199) + "…" },
      ],
      omitted: 0,
    });
  });

  it("counts the open tasks that do not fit in the heartbeat", (t) => {
    const { clock, heartbeat, inbox, takeAll } = setup(t);
    for (let i = 0; i < 7; i++) inbox.receive(`helper-${i}`, { messageId: "request", text: `Request ${i}` });
    const tasks = takeAll();
    clock.advance(60);
    heartbeat.tick();
    const [event] = takeAll();
    assert.deepEqual(event?.pending?.a2a_tasks?.items.map(({ seq }) => seq), tasks.slice(0, 5).map(({ seq }) => seq));
    assert.equal(event?.pending?.a2a_tasks?.omitted, 2);
  });

  it("only includes failures recorded after the previous heartbeat was queued", (t) => {
    const { clock, heartbeat, record, takeAll } = setup(t);
    clock.advance(60);
    record.turnEnded("main", { turn_id: "already-known", result: "failed", reason: "Previous failure" });
    heartbeat.tick();
    // The report comes while the heartbeat is still queued, not yet delivered or acked.
    clock.advance(1);
    const at = iso(clock.ms);
    record.turnEnded("main", { turn_id: "new-failure", result: "failed", reason: "Model failed\nDetails" });
    takeAll();
    clock.advance(59);
    heartbeat.tick();
    const [event] = takeAll();
    assert.deepEqual(event?.pending?.failures, { items: [{ kind: "turn", at, reason: "Model failed" }], omitted: 0 });
  });

  it("bounds the first heartbeat's failure lookup to one quiet interval", (t) => {
    const { clock, heartbeat, record, takeAll } = setup(t);
    clock.advance(1);
    record.turnEnded("main", { turn_id: "older", result: "failed" });
    clock.advance(60);
    const at = iso(clock.ms);
    record.turnEnded("main", { turn_id: "recent", result: "failed" });
    heartbeat.tick();
    assert.deepEqual(takeAll()[0]?.pending?.failures, { items: [{ kind: "turn", at }], omitted: 0 });
  });

  it("uses activity-record failures without including interrupted work or nightly results", (t) => {
    const { clock, heartbeat, record, takeAll } = setup(t);
    clock.advance(59);
    const at = iso(clock.ms);
    record.turnEnded("main", { turn_id: "stopped", result: "stopped" });
    record.turnEnded("main", { turn_id: "night", result: "failed", night: { seq: 123, stage: "reflection" } });
    const job = { command: "example command", started_at: at, ended_at: at, seconds: 0 };
    record.jobEnded("interrupted", { ...job, end: "interrupted" });
    record.jobEnded("failed", { ...job, end: "exited", exit_code: 2 });
    clock.advance(1);
    heartbeat.tick();
    const [event] = takeAll();
    assert.deepEqual(event?.pending?.failures, { items: [{ kind: "job", at, command: "example command", exit_code: 2 }], omitted: 0 });
  });

  it("shares the five newest failure slots between turns and jobs", (t) => {
    const { clock, heartbeat, record, takeAll } = setup(t);
    const times: string[] = [];
    for (let i = 0; i < 8; i++) {
      clock.advance(8);
      const at = iso(clock.ms);
      times.unshift(at);
      if (i % 2 === 0) record.turnEnded("main", { turn_id: `failed-${i}`, result: "failed" });
      else record.jobEnded(`failed-${i}`, { command: "example", started_at: at, ended_at: at, seconds: 0, end: "timed-out" });
    }
    heartbeat.tick();
    const failures = takeAll()[0]?.pending?.failures;
    assert.deepEqual(failures?.items.map(({ at }) => at), times.slice(0, 5));
    assert.equal(failures?.omitted, 3);
  });

  it("still delivers the other pending work when one lookup fails", (t) => {
    const { clock, heartbeat, inbox, record, takeAll } = setup(t);
    t.mock.method(record, "heartbeatFailures", () => {
      throw new Error("cannot read failures");
    });
    inbox.receive("helper", { messageId: "request", text: "Open request" });
    takeAll();
    clock.advance(60);
    heartbeat.tick();
    const [event] = takeAll();
    assert.deepEqual(Object.keys(event?.pending ?? {}), ["a2a_tasks"]);
  });

  it("says its seconds when they are not whole minutes (the tests'), and ticks every second for them", (t) => {
    // Guards against: a heartbeat of the tests' seconds named as 0 minutes, or left for the 15 s tick.
    t.mock.timers.enable({ apis: ["setInterval"] });
    const { clock, queue, heartbeat, turn } = setup(t, { quietMs: 5_000 });
    turn("turn_start");
    turn("turn_end");
    const stop = heartbeat.start();
    t.after(stop);
    clock.ms += 5_000;
    t.mock.timers.tick(1_000);
    const { summary, appended } = queue.take({ after: 0 })[0]!;
    assert.equal(summary, "no turn for 5 seconds");
    const line = JSON.parse(readFileSync(appended.path, "utf8").split("\n")[appended.lines[0] - 1]!);
    assert.equal(line.payload.since, "2026-11-16T09:00:00.000Z");
    assert.equal(line.payload.quiet_minutes, 5 / 60);
  });

  it("is not queued while a turn runs", (t) => {
    const { clock, queue, heartbeat, turn } = setup(t);
    turn("turn_start");
    clock.advance(QUIET_MINUTES * 3);
    heartbeat.tick();
    assert.deepEqual(queue.take({ after: 0 }), []);
  });

  it("is queued once, and counts again from the end of the turn it made", (t) => {
    const { clock, heartbeat, turn, takeAll } = setup(t);
    turn("turn_start");
    turn("turn_end");
    clock.advance(QUIET_MINUTES);
    heartbeat.tick();
    clock.advance(1);
    heartbeat.tick();
    // The runner has not taken it yet: still one.
    assert.equal(takeAll().length, 1);

    turn("turn_start");
    clock.advance(1);
    turn("turn_end");
    clock.advance(QUIET_MINUTES - 1);
    heartbeat.tick();
    assert.deepEqual(takeAll(), []);
    clock.advance(1);
    heartbeat.tick();
    assert.deepEqual(takeAll().map((event) => event.source), ["heartbeat"]);
  });

  it("is not queued while an event waits to be handed over or acked", (t) => {
    // Guards against: a heartbeat beside the owner's message about to start a turn, or during the nightly switch,
    // whose control event is acked only once the new session has started.
    const { clock, queue, heartbeat, turn } = setup(t);
    turn("turn_start");
    turn("turn_end");
    clock.advance(QUIET_MINUTES);
    queue.accept({ source: "control", id: "nightly@x", occurred_at: iso(clock.ms), summary: "the nightly switch", payload: { kind: "nightly" } }, { builtin: true });
    heartbeat.tick();
    const handed = queue.take({ after: 0 });
    assert.deepEqual(handed.map((event) => event.source), ["control"]);
    heartbeat.tick();
    assert.deepEqual(queue.take({ after: handed[0]!.seq }), []);

    queue.ack([handed[0]!.seq]);
    heartbeat.tick();
    assert.deepEqual(queue.take({ after: handed[0]!.seq }).map((event) => event.source), ["heartbeat"]);
  });

  it("takes the held batch with it", (t) => {
    const { clock, queue, heartbeat, turn } = setup(t);
    turn("turn_start");
    turn("turn_end");
    clock.advance(QUIET_MINUTES - 2);
    queue.accept({ source: "slack", id: "1", occurred_at: iso(clock.ms), summary: "a message", payload: {} });
    clock.advance(2);
    heartbeat.tick();
    assert.deepEqual(
      queue.take({ after: 0 }).map((event) => [event.source, event.delivery]),
      [
        ["slack", "batch"],
        ["heartbeat", "now"],
      ],
    );
  });

  it("queues the heartbeat on time even with pending and unacked carry", (t) => {
    const { clock, queue, heartbeat } = setup(t);
    const at = iso(clock.ms);
    queue.accept({ source: "house", id: "1", occurred_at: at, summary: "a reaction", delivery: "carry", payload: null });
    queue.accept({ source: "house", id: "2", occurred_at: at, summary: "a message", delivery: "now", payload: null });
    assert.deepEqual(queue.take({ after: 0 }).map(({ id }) => id), ["1", "2"]);
    queue.ack([2]);
    clock.advance(QUIET_MINUTES - 1);
    queue.accept({ source: "house", id: "3", occurred_at: iso(clock.ms), summary: "another reaction", delivery: "carry", payload: null });

    clock.advance(1);
    heartbeat.tick();
    assert.deepEqual(queue.take({ after: 2 }).map(({ source }) => source), ["house", "house", "heartbeat"]);
  });

  it("counts a fresh quiet interval from resume, not the turn before the pause", (t) => {
    const { clock, heartbeat, turn, takeAll, pause } = setup(t);
    turn("turn_start");
    turn("turn_end");
    pause(true);
    clock.advance(QUIET_MINUTES);
    heartbeat.tick();
    assert.deepEqual(takeAll(), []);
    pause(false);
    takeAll();
    heartbeat.tick();
    assert.deepEqual(takeAll(), []);
    clock.advance(QUIET_MINUTES);
    heartbeat.tick();
    assert.deepEqual(takeAll().map(e => e.source), ["heartbeat"]);
  });

  it("a paused inbox rejects new tasks and leaves an unanswered question pending for resume", (t) => {
    const { inbox, takeAll, pause } = setup(t);
    const { taskId } = inbox.receive("sender", { messageId: "1", text: "Find it" });
    inbox.reply({ in_reply_to: takeAll()[0]!.seq, state: "input-required", text: "Where?" });
    pause(true);
    const rejected = inbox.receive("sender", { messageId: "2", text: "New request" });
    assert.equal(rejected.state, "rejected");
    assert.match(rejected.reason!, /paused/);
    assert.equal(inbox.task("sender", rejected.taskId)?.messages[0]?.text, "New request");
    assert.throws(() => inbox.receive("sender", { taskId, messageId: "3", text: "Here" }), { kind: "not-waiting" });
    assert.equal(inbox.task("sender", taskId)?.state, "input-required");
    pause(false);
    assert.deepEqual(takeAll()[0]?.pending?.a2a_tasks?.items.map(task => task.task_id), [taskId]);
  });

  it("does not queue a heartbeat after the switch completes but before wake", (t) => {
    const { clock, heartbeat, sleep, takeAll } = setup(t);
    sleep.request(clock.now() + 120 * 60_000);
    sleep.completed(takeAll()[0]!.seq);
    clock.advance(QUIET_MINUTES);
    heartbeat.tick();
    assert.deepEqual(takeAll(), []);
    clock.advance(QUIET_MINUTES);
    sleep.tick();
    assert.deepEqual(takeAll().map((event) => event.source), ["wake"]);
  });

  it("counts from when the backend started when there has been no turn", (t) => {
    const { clock, queue, heartbeat } = setup(t);
    clock.advance(QUIET_MINUTES - 1);
    heartbeat.tick();
    assert.deepEqual(queue.take({ after: 0 }), []);
    clock.advance(1);
    heartbeat.tick();
    assert.deepEqual(queue.take({ after: 0 }).map((event) => event.source), ["heartbeat"]);
  });

  it("is left for the next tick when it cannot be queued", (t) => {
    const { clock, queue, heartbeat } = setup(t);
    clock.advance(QUIET_MINUTES);
    const accept = queue.accept.bind(queue);
    let refuse = true;
    queue.accept = (...args) => {
      if (refuse) throw new Error("/sources is not writable");
      return accept(...args);
    };
    heartbeat.tick();
    refuse = false;
    heartbeat.tick();
    assert.deepEqual(queue.take({ after: 0 }).map((event) => event.source), ["heartbeat"]);
  });
});

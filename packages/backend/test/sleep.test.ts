import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";

import { MIGRATIONS, openDatabase } from "../src/db.ts";
import { close, listenTcp } from "../src/http.ts";
import { metricsHandler } from "../src/metrics.ts";
import { Queue } from "../src/queue.ts";
import { ActivityRecord } from "../src/record.ts";
import { Scheduler, Schedules } from "../src/schedules.ts";
import { Sleep } from "../src/sleep.ts";
import { Sleepiness } from "../src/sleepiness.ts";
import { Sources } from "../src/sources.ts";
import { Usage } from "../src/usage.ts";
import { ask, FakeClock, tempDir } from "./support.ts";

const minute = 60_000;

function setup(dir: string, clock: FakeClock, log: (line: string) => void = assert.fail) {
  const db = openDatabase(path.join(dir, "backend.sqlite"));
  const timeZone = "Asia/Tokyo";
  const queue = new Queue(db, new Sources(path.join(dir, "sources"), timeZone), {
    now: clock.now, inline: new Set(["control"]), builtinDelivery: {}, timeZone,
    batch: { quietMs: 5 * minute, maxMs: 30 * minute }, redeliverMs: 5 * minute,
  });
  const sleepiness = new Sleepiness(db, clock.now, timeZone);
  const sleep = new Sleep(db, queue, sleepiness, {
    now: clock.now, timeZone, limits: { threshold: 90, defaultMs: 480 * minute, maxMs: 720 * minute },
    notes: () => ({}), log,
  });
  const record = new ActivityRecord(db, { now: clock.now, timeZone, sleepReportTimeoutMs: 60 * minute });
  const schedules = new Schedules(db, { now: clock.now, timeZone });
  return { db, queue, sleep, sleepiness, record, schedules, pause: (paused: boolean) => sleep.setPaused(paused, schedules) };
}

test("upgrading starts awake and leaves ordinary queued events intact", (t) => {
  const dir = tempDir(t);
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  const old = new DatabaseSync(path.join(dir, "backend.sqlite"));
  for (const migration of MIGRATIONS.slice(0, 17)) old.exec(migration);
  old.exec("PRAGMA user_version = 17");
  old.prepare("INSERT INTO sleepiness VALUES (1, ?, NULL, 99, 990, 1000)").run(clock.now());
  const oldQueue = new Queue(old, new Sources(path.join(dir, "sources"), "Asia/Tokyo"), {
    now: clock.now, inline: new Set(["control"]), builtinDelivery: {}, timeZone: "Asia/Tokyo",
    batch: { quietMs: 5 * minute, maxMs: 30 * minute }, redeliverMs: 5 * minute,
  });
  const at = new Date(clock.now()).toISOString();
  oldQueue.accept({ source: "control", id: `nightly@${at}`, occurred_at: at, summary: "old switch", payload: { kind: "nightly" } }, { builtin: true });
  oldQueue.accept({ source: "ui", id: "hello", occurred_at: at, summary: "Hello", payload: null }, { builtin: true });
  old.close();

  const { db, queue, sleep, sleepiness } = setup(dir, clock);
  t.after(() => db.close());
  sleep.start()();
  assert.equal(sleepiness.status().sleep.state, "awake");
  assert.deepEqual(queue.take({ after: 0 }).map(({ id }) => id), ["hello"]);
});

const owner = {
  id: "fd85a098-a3fc-462a-aa31-a1a547286064", wake_at: "2026-11-16T10:00:00Z", expires_at: "2026-11-16T09:00:30Z",
};

test("a version 25 switch and its unsent wake survive the upgrade to owner sleep", (t) => {
  const dir = tempDir(t);
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  const old = new DatabaseSync(path.join(dir, "backend.sqlite"));
  for (const migration of MIGRATIONS.slice(0, 25)) old.exec(migration);
  old.exec(`
    PRAGMA user_version = 25;
    INSERT INTO events (source, id, occurred_at, received_ms, summary, delivery, inline, payload, path, line, due_ms)
      VALUES ('control', 'sleep@old', '2026-11-16T08:00:00Z', 0, 'nightly switch', 'now', 1, '{"kind":"nightly"}', '', 1, 0);
  `);
  old.prepare("INSERT INTO sleeps (control_seq, requested_ms, requested_by, wake_ms, woken_ms) VALUES (1, ?, 'agent', ?, ?)")
    .run(clock.now() - minute, clock.now(), clock.now());
  old.close();

  const { db, sleep, queue } = setup(dir, clock);
  t.after(() => db.close());
  sleep.tick();
  assert.deepEqual(queue.take({ after: 0 }).map(event => event.id), ["sleep@old", "wake@1"]);
  sleep.completed(1);
  sleep.requestByOwner(owner);
  assert.deepEqual(queue.take({ after: 0 }).map(event => event.id), [`sleep@${owner.id}`]);
});

test("replaying an accepted owner request after a restart and early wake never starts another sleep", (t) => {
  const dir = tempDir(t);
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  const first = setup(dir, clock);
  first.sleep.requestByOwner(owner);
  first.sleep.completed(first.queue.take({ after: 0 })[0]!.seq);
  first.sleep.wakeByOwner(Date.parse(owner.wake_at));
  first.db.close();

  const { db, sleep, sleepiness } = setup(dir, clock);
  t.after(() => db.close());
  sleep.requestByOwner(owner);
  assert.equal(sleepiness.status().sleep.state, "awake");
  clock.advance(1);
  sleep.requestByOwner(owner);
});

test("an early wake tells the new session both who requested sleep and who woke the agent", (t) => {
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  const { db, sleep, queue } = setup(tempDir(t), clock);
  t.after(() => db.close());
  sleep.requestByOwner(owner);
  sleep.completed(queue.take({ after: 0 })[0]!.seq);
  sleep.wakeByOwner(Date.parse(owner.wake_at));
  const [notice] = queue.take({ after: 0 });
  assert.equal(notice!.summary, "woken by the owner (put to sleep by the owner)");
  const { payload } = JSON.parse(readFileSync(notice!.appended.path, "utf8"));
  assert.equal(payload.requested_by, "owner");
  assert.equal(payload.woken_by, "owner");
});

test("the deployment limit shortens even an owner's requested sleep", (t) => {
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  const { db, sleep, sleepiness } = setup(tempDir(t), clock);
  t.after(() => db.close());
  sleep.requestByOwner({ ...owner, wake_at: "2026-11-16T22:00:00Z" });
  assert.deepEqual(sleepiness.status().sleep, { state: "falling_asleep", wake_at: "2026-11-17T06:00:00.000+09:00" });
});

test("the scrape counts an owner's request once even after redelivery", async (t) => {
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  const { db, sleep, sleepiness } = setup(tempDir(t), clock);
  t.after(() => db.close());
  sleep.requestByOwner(owner);
  sleep.requestByOwner(owner);
  const scrape = await scrapeAt(t, db, sleepiness, clock);
  assert.ok((await scrape()).includes('penelope_sleep_requests_7d{requested_by="owner"} 1'));
});

test("pause closes unacked and undelivered events of every delivery kind across restart", (t) => {
  const dir = tempDir(t);
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  const first = setup(dir, clock);
  const event = { source: "news", occurred_at: new Date(clock.now()).toISOString(), summary: "old", payload: null };
  first.queue.accept({ ...event, id: "sent", delivery: "now" });
  assert.equal(first.queue.take({ after: 0 }).length, 1);
  for (const delivery of ["now", "carry", "batch"] as const) first.queue.accept({ ...event, id: delivery, delivery });
  first.pause(true);
  first.db.close();
  const next = setup(dir, clock);
  t.after(() => next.db.close());
  assert.equal(next.sleepiness.status().paused, true);
  next.pause(false);
  assert.deepEqual(next.queue.take({ after: 0 }).map(e => e.source), ["resume"]);
});

test("the safety net does not start a sleep during a long pause", (t) => {
  const { db, pause, sleep, sleepiness } = setup(tempDir(t), new FakeClock("2026-11-16T09:00:00Z"));
  t.after(() => db.close());
  pause(true);
  sleepiness.turnEnded({ tokens: 999, context_window: 1000 });
  sleep.tick();
  assert.equal(sleepiness.status().sleep.state, "awake");
});

test("a scheduler tick during a pause consumes due schedules without queuing their events", (t) => {
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  const { db, pause, schedules, queue } = setup(tempDir(t), clock);
  t.after(() => db.close());
  const scheduler = new Scheduler(schedules, queue, { now: clock.now, log: assert.fail });
  schedules.create({ agent: "main", reason: "once", at: "2026-11-16T09:01:00Z" });
  const daily = schedules.create({ agent: "main", reason: "daily", cron: "1 18 * * *" });
  pause(true);
  clock.advance(1);
  scheduler.tick();
  assert.deepEqual(schedules.entries("main").map(s => [s.id, s.next_at]), [[daily.id, "2026-11-17T09:01:00.000Z"]]);
  pause(false);
  assert.deepEqual(queue.take({ after: 0 }).map(event => event.source), ["resume"]);
});

test("resuming between scheduler ticks skips every occurrence due during the pause", (t) => {
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  const { db, pause, schedules } = setup(tempDir(t), clock);
  t.after(() => db.close());
  schedules.create({ agent: "main", reason: "once", at: "2026-11-16T09:00:02Z" });
  schedules.create({ agent: "main", reason: "again", cron: "* * * * *" });
  pause(true);
  clock.advance(1);
  pause(false);
  assert.deepEqual(schedules.entries("main").map(s => s.next_at), ["2026-11-16T09:02:00.000Z"]);
});

test("resuming before wake stays asleep and a later paused wake survives restart as one ordinary wake", (t) => {
  const dir = tempDir(t);
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  const first = setup(dir, clock);
  first.sleep.request(clock.now() + 60 * minute);
  first.sleep.completed(first.queue.take({ after: 0 })[0]!.seq);
  first.pause(true);
  first.pause(false);
  assert.deepEqual(first.queue.take({ after: 0 }), []);
  first.pause(true);
  clock.advance(60);
  first.sleep.tick();
  assert.equal(first.sleepiness.status().sleep.state, "awake");
  assert.deepEqual(first.queue.take({ after: 0 }), []);
  first.db.close();
  const next = setup(dir, clock);
  t.after(() => next.db.close());
  next.sleep.start()();
  clock.advance(1);
  next.pause(false);
  next.sleep.tick();
  const events = next.queue.take({ after: 0 });
  assert.deepEqual(events.map(e => e.source), ["wake"]);
  assert.equal(Date.parse(events[0]!.occurred_at), Date.parse("2026-11-16T10:00:00Z"));
});

test("failure to store a deferred wake leaves the agent paused so resuming can retry", (t) => {
  const dir = tempDir(t);
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  const { db, sleep, queue, pause, sleepiness } = setup(dir, clock);
  t.after(() => db.close());
  sleep.request(clock.now() + minute);
  sleep.completed(queue.take({ after: 0 })[0]!.seq);
  pause(true);
  clock.advance(1);
  const blocked = path.join(dir, "sources", "wake", "2026-11-16.jsonl");
  mkdirSync(blocked, { recursive: true });
  assert.throws(() => pause(false));
  assert.equal(sleepiness.status().paused, true);
  rmdirSync(blocked);
  pause(false);
  assert.deepEqual(queue.take({ after: 0 }).map(e => e.source), ["wake"]);
});

test("startup wakes an overdue persisted sleep exactly once", (t) => {
  const dir = tempDir(t);
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  const first = setup(dir, clock);
  first.sleepiness.setMood("Quietly hopeful.", "happy");
  first.sleep.request(clock.now() + minute);
  const [control] = first.queue.take({ after: 0 });
  first.sleep.completed(control!.seq);
  first.queue.ack([control!.seq]);
  first.db.close();

  clock.advance(10);
  const second = setup(dir, clock);
  second.sleep.start()();
  const { mood, mood_face, sleep, sleepiness, awake_seconds } = second.sleepiness.status();
  assert.equal(mood, "Quietly hopeful.", "waking after a restart preserves the mood");
  assert.equal(mood_face, "happy", "waking after a restart preserves the mood's face");
  assert.deepEqual({ sleep, sleepiness, awake_seconds }, { sleep: { state: "awake" }, sleepiness: 0, awake_seconds: 0 });
  const events = second.queue.take({ after: 0 });
  assert.deepEqual(events.map(({ source }) => source), ["wake"]);
  second.queue.ack(events.map(({ seq }) => seq));
  second.db.close();

  const third = setup(dir, clock);
  t.after(() => third.db.close());
  third.sleep.start()();
  assert.deepEqual(third.queue.take({ after: 0 }), []);
});

test("the first page after wake includes the notice without losing older queued work", (t) => {
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  const { db, queue, sleep } = setup(tempDir(t), clock);
  t.after(() => db.close());
  sleep.request(clock.now() + minute);
  const [control] = queue.take({ after: 0 });
  sleep.completed(control!.seq);
  for (const id of ["one", "two", "three"]) {
    queue.accept({ source: "ui", id, occurred_at: new Date(clock.now()).toISOString(), summary: id, payload: null }, { builtin: true });
  }

  clock.advance(1);
  sleep.tick();
  const first = queue.take({ after: control!.seq, limit: 2 });
  assert.deepEqual(first.map(({ id, source }) => source === "wake" ? source : id), ["one", "wake"]);
  assert.deepEqual(queue.take({ after: first[1]!.seq, limit: 2 }).map(({ id }) => id), ["two", "three"]);
});

test("carry saved while falling asleep or asleep rides the wake notice", (t) => {
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  const { db, queue, sleep } = setup(tempDir(t), clock);
  t.after(() => db.close());
  const reaction = { source: "house", id: "before", occurred_at: "2026-11-16T09:00:00Z", summary: "a reaction", delivery: "carry", payload: null } as const;

  sleep.request(clock.now() + minute);
  queue.accept(reaction);
  const controls = queue.take({ after: 0 });
  assert.deepEqual(controls.map(({ source }) => source), ["control"]);
  sleep.completed(controls[0]!.seq);
  queue.accept({ ...reaction, id: "during" });
  assert.deepEqual(queue.take({ after: controls[0]!.seq }), []);

  clock.advance(1);
  sleep.tick();
  assert.deepEqual(queue.take({ after: controls[0]!.seq }).map(({ source }) => source), ["house", "house", "wake"]);
});

test("the owner's wake releases held batch events with a wake notice dated at the actual wake time", (t) => {
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  const { db, queue, sleep } = setup(tempDir(t), clock);
  t.after(() => db.close());
  const wakeAt = clock.now() + 60 * minute;
  sleep.request(wakeAt);
  const [control] = queue.take({ after: 0 });
  sleep.completed(control!.seq);
  queue.accept({ source: "news", id: "queued", occurred_at: "2026-11-16T09:00:00Z", summary: "News", payload: null });

  clock.advance(1);
  sleep.wakeByOwner(wakeAt);
  const events = queue.take({ after: control!.seq });
  assert.deepEqual(events.map(({ source }) => source), ["news", "wake"]);
  assert.equal(events[1]?.summary, "woken by the owner");
  assert.equal(Date.parse(events[1]!.occurred_at), clock.now());
});

test("a wake notice keeps the owner marker when the write is retried", (t) => {
  const dir = tempDir(t);
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  const { db, queue, sleep } = setup(dir, clock, () => {});
  t.after(() => db.close());
  const wakeAt = clock.now() + 60 * minute;
  sleep.request(wakeAt);
  const [control] = queue.take({ after: 0 });
  sleep.completed(control!.seq);
  const blocked = path.join(dir, "sources", "wake", "2026-11-16.jsonl");
  mkdirSync(blocked, { recursive: true });

  sleep.wakeByOwner(wakeAt);
  rmdirSync(blocked);
  sleep.tick();
  const [notice] = queue.take({ after: control!.seq });
  assert.equal(notice?.summary, "woken by the owner");
});

test("an owner wake does not repeat at the original wake time", (t) => {
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  const { db, queue, sleep } = setup(tempDir(t), clock);
  t.after(() => db.close());
  const wakeAt = clock.now() + 60 * minute;
  sleep.request(wakeAt);
  const [control] = queue.take({ after: 0 });
  sleep.completed(control!.seq);
  sleep.wakeByOwner(wakeAt);
  const [notice] = queue.take({ after: control!.seq });
  queue.ack([notice!.seq]);

  clock.advance(60);
  sleep.tick();
  assert.deepEqual(queue.take({ after: notice!.seq }), []);
});

test("a failed wake notice write does not keep the agent asleep", (t) => {
  const dir = tempDir(t);
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  const { db, queue, sleep } = setup(dir, clock, () => {});
  t.after(() => db.close());
  sleep.request(clock.now() + minute);
  const [control] = queue.take({ after: 0 });
  queue.ack([control!.seq]);
  queue.accept({ source: "news", id: "queued", occurred_at: "2026-11-16T09:00:00Z", summary: "News", payload: null });
  const blocked = path.join(dir, "sources", "wake", "2026-11-16.jsonl");
  mkdirSync(blocked, { recursive: true });

  clock.advance(1);
  sleep.tick();
  assert.deepEqual(queue.take({ after: control!.seq }).map(({ source }) => source), ["news"]);
  rmdirSync(blocked);
  sleep.tick();
  assert.deepEqual(queue.take({ after: control!.seq + 1 }).map(({ source }) => source), ["wake"]);
});

test("the safety net uses elapsed awake time after a backend restart without another turn", (t) => {
  const dir = tempDir(t);
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  setup(dir, clock).db.close();
  clock.advance(22 * 60);

  const { db, queue, sleep, sleepiness } = setup(dir, clock);
  t.after(() => db.close());
  sleep.start()();
  assert.deepEqual(sleepiness.status().sleep, { state: "falling_asleep", wake_at: "2026-11-18T00:00:00.000+09:00" });
  assert.deepEqual(queue.take({ after: 0 }).map(({ source }) => source), ["control"]);
});

test("even with split and summary failures, review counts seven local dates from the successful review's sleep request", (t) => {
  const clock = new FakeClock("2026-11-17T14:55:00Z"); // Nov 17, 23:55 in Tokyo
  const { db, queue, sleep, record } = setup(tempDir(t), clock);
  t.after(() => db.close());
  sleep.request(clock.now() + 60 * minute);
  const [first] = queue.take({ after: 0 });
  assert.deepEqual(first?.payload, { kind: "nightly", review_date: "2026-11-17" });
  const done = { result: "done" as const };
  clock.advance(10); // The report arrives after local midnight.
  record.nightReported({ seq: first!.seq, stages: {
    reflection: done, verifier: done, curator: { ...done, splits: [{ result: "failed" }], review: { content: done, structure: done } },
    summarizer: { result: "failed", reason: "planning failed", turns: [] }, session: done,
  } });
  sleep.completed(first!.seq);

  clock.set("2026-11-23T14:59:00Z"); // Still Nov 23 locally.
  sleep.request(clock.now() + minute);
  const ordinary = queue.take({ after: first!.seq })[0]!;
  assert.deepEqual(ordinary.payload, { kind: "nightly" });
  sleep.completed(ordinary.seq);

  clock.advance(1); // Nov 24 locally, even though less than 7×24 hours have passed.
  sleep.request(clock.now() + minute);
  assert.deepEqual(queue.take({ after: ordinary.seq })[0]?.payload, { kind: "nightly", review_date: "2026-11-24" });
});

async function scrapeAt(t: TestContext, db: DatabaseSync, sleepiness: Sleepiness, clock: FakeClock) {
  const server = await listenTcp(metricsHandler(db, sleepiness, new Usage(db, clock.now, "UTC"), clock.now), "127.0.0.1", 0);
  t.after(() => close(server));
  return async () => (await ask({ port: (server.address() as AddressInfo).port }, "/metrics")).text.split("\n");
}

test("the scrape keeps the last completed sleep across a restart and pruning", async (t) => {
  const dir = tempDir(t);
  const clock = new FakeClock("2026-11-16T09:00:00.500Z");
  const first = setup(dir, clock);
  first.sleep.request(clock.now() + 2 * minute);
  const [control] = first.queue.take({ after: 0 });
  clock.advance(1);
  first.sleep.completed(control!.seq);
  const completed = clock.now() / 1_000;
  clock.advance(1);
  first.sleep.request(clock.now() + minute);
  clock.advance(1);
  first.sleep.tick();
  first.db.close();

  clock.advance(366 * 24 * 60);
  const { db, record, sleepiness } = setup(dir, clock);
  t.after(() => db.close());
  await record.prune();
  const scrape = await scrapeAt(t, db, sleepiness, clock);
  assert.ok((await scrape()).includes(`penelope_sleep_last_completed_timestamp_seconds ${completed}`));
});

test("the scrape shows the measured sleepiness with the figures behind it", async (t) => {
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  const { db, sleepiness } = setup(tempDir(t), clock);
  t.after(() => db.close());
  clock.advance(10);
  sleepiness.turnEnded({ tokens: 840, context_window: 2000 });
  const scrape = await scrapeAt(t, db, sleepiness, clock);
  const lines = await scrape();
  assert.ok(lines.includes("penelope_sleepiness 42"));
  assert.ok(lines.includes("penelope_awake_seconds 600"));
  assert.ok(lines.includes("penelope_context_tokens 840"));
  assert.ok(lines.includes("penelope_context_window_tokens 2000"));
});

test("the scrape distinguishes a safety net sleep from an agent request", async (t) => {
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  const { db, sleep, sleepiness } = setup(tempDir(t), clock);
  t.after(() => db.close());
  sleep.request(clock.now() + minute);
  clock.advance(1);
  sleep.tick();
  clock.advance(22 * 60);
  sleep.tick();
  const scrape = await scrapeAt(t, db, sleepiness, clock);
  const lines = await scrape();
  assert.ok(lines.includes('penelope_sleep_requests_7d{requested_by="agent"} 1'));
  assert.ok(lines.includes('penelope_sleep_requests_7d{requested_by="safety_net"} 1'));
});

test("the scrape distinguishes falling asleep, asleep, and awake", async (t) => {
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  const { db, queue, sleep, sleepiness } = setup(tempDir(t), clock);
  t.after(() => db.close());
  const scrape = await scrapeAt(t, db, sleepiness, clock);
  const wake = clock.now() + minute;
  const activeState = (lines: string[]) => lines.filter((line) => line.startsWith("penelope_sleep_state{") && line.endsWith(" 1"));

  sleep.request(wake);
  const [control] = queue.take({ after: 0 });
  assert.deepEqual(activeState(await scrape()), ['penelope_sleep_state{state="falling_asleep"} 1']);

  sleep.completed(control!.seq);
  const sleeping = await scrape();
  assert.deepEqual(activeState(sleeping), ['penelope_sleep_state{state="asleep"} 1']);
  assert.ok(sleeping.includes(`penelope_sleep_wake_timestamp_seconds ${wake / 1_000}`));

  clock.advance(1);
  sleep.tick();
  assert.deepEqual(activeState(await scrape()), ['penelope_sleep_state{state="awake"} 1']);
});

test("the next sleep retries a failed weekly review", (t) => {
  const clock = new FakeClock("2026-11-16T09:00:00Z");
  const { db, queue, sleep, record } = setup(tempDir(t), clock);
  t.after(() => db.close());
  sleep.request(clock.now() + minute);
  const [first] = queue.take({ after: 0 });
  const done = { result: "done" as const };
  const failed = { result: "failed" as const };
  record.nightReported({ seq: first!.seq, stages: {
    reflection: done, verifier: done, curator: { ...failed, review: { content: done, structure: failed } }, session: done,
  } });
  queue.ack([first!.seq]);
  clock.advance(2);
  sleep.request(clock.now() + minute);
  assert.deepEqual(queue.take({ after: first!.seq })[0]?.payload, { kind: "nightly", review_date: "2026-11-16" });
});

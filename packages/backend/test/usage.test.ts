import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";

import type { UsageSample } from "@penelope/contract";

import { openDatabase } from "../src/db.ts";
import { usageMetrics } from "../src/metrics.ts";
import { Usage } from "../src/usage.ts";
import { FakeClock } from "./support.ts";

const sample: UsageSample = {
  ended_at: "2026-12-01T15:00:00Z", model: "example/a/b", purpose: "turn",
  tokens: { input: 2, output: 3, cache_read: 4, cache_write: 5 },
  usd: { input: 0.00001, output: 0.00002, cache_read: 0, cache_write: 0.00003 },
};

function setup(t: TestContext) {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const clock = new FakeClock("2026-12-02T01:00:00Z");
  const usage = new Usage(db, clock.now, "Asia/Tokyo");
  return { db, clock, usage };
}

const measured = { ...sample, ended_at: "2026-12-02T10:00:00+09:00" };

test("only replies at or after the first metrics start count, even with the listener off again", (t) => {
  const { usage, db, clock } = setup(t);
  usage.record({ agent: "main", report_id: randomUUID(), entries: [sample] });
  assert.deepEqual(usage.totals(), []);
  usage.startTotals();
  clock.advance(1);
  const offline = new Usage(db, clock.now, "Asia/Tokyo");
  offline.record({ agent: "main", report_id: randomUUID(), entries: [
    { ...sample, ended_at: "2026-12-02T00:59:59.999Z" }, measured,
  ] });
  const restarted = new Usage(db, clock.now, "Asia/Tokyo");
  restarted.startTotals();
  restarted.record({ agent: "main", report_id: randomUUID(), entries: [measured] });
  assert.equal(restarted.totals()[0]?.tokens.input, 4);
  assert.equal(restarted.read(7, []).days.at(-1)?.rows[0]?.tokens.input, 8);
});

test("a retry cannot add tokens or cost twice, and unpriced usage adds only tokens", (t) => {
  const { usage } = setup(t);
  usage.startTotals();
  const unpriced = { ...measured, usd: null };
  const report = { agent: "main", report_id: randomUUID(), entries: [unpriced, measured, measured, unpriced] };
  usage.record(report);
  usage.record(report);
  assert.deepEqual(usage.totals(), [{
    model: sample.model, purpose: "turn", tokens: { input: 8, output: 12, cache_read: 16, cache_write: 20 },
    usd: { input: 0.00002, output: 0.00004, cache_read: 0, cache_write: 0.00006 },
  }]);
});

test("a failed counter update rolls back daily usage and lets the same ID retry", (t) => {
  const { usage, db } = setup(t);
  usage.startTotals();
  const report = { agent: "main", report_id: randomUUID(), entries: [measured] };
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON usage_totals BEGIN SELECT RAISE(ABORT, 'failed'); END");
  assert.throws(() => usage.record(report));
  assert.equal(usage.read(7, []).since, null);
  db.exec("DROP TRIGGER fail");
  usage.record(report);
  assert.equal(usage.totals()[0]?.tokens.input, 2);
});

test("daily retention neither removes counters nor excludes late replies after measurement began", async (t) => {
  const { usage, clock } = setup(t);
  usage.startTotals();
  usage.record({ agent: "main", report_id: randomUUID(), entries: [measured] });
  clock.advance(365 * 24 * 60);
  await usage.prune();
  usage.record({ agent: "main", report_id: randomUUID(), entries: [measured] });
  assert.equal(usage.totals()[0]?.tokens.input, 4);
});

test("only new model IDs after the first 128 share other, outside the daily rows", (t) => {
  const { usage } = setup(t);
  usage.startTotals();
  const entries = Array.from({ length: 130 }, (_, i) => ({ ...measured, model: `example/${i}` }));
  usage.record({ agent: "main", report_id: randomUUID(), entries: entries.slice(0, 100) });
  usage.record({ agent: "main", report_id: randomUUID(), entries: [
    { ...measured, model: "unknown" }, ...entries.slice(100), entries[0],
  ] });
  const counts = new Map(usage.totals().map(row => [row.model, row.tokens.input]));
  assert.equal(counts.get("example/0"), 4);
  assert.equal(counts.get("unknown"), 2);
  assert.equal(counts.get("example/127"), 2);
  assert.equal(counts.get("other"), 4);
  assert.equal(usage.read(7, []).models.length, 131);
});

test("a scrape escapes the model and omits unknown costs rather than reporting zero", (t) => {
  const { usage, clock } = setup(t);
  usage.startTotals();
  usage.record({ agent: "main", report_id: randomUUID(), entries: [
    { ...measured, model: 'example/a"b\\c', usd: null }, measured,
  ] });
  const lines = usageMetrics(usage, clock.now());
  assert.ok(lines.includes(String.raw`penelope_usage_tokens_total{model="example/a\"b\\c",purpose="turn",kind="cache_write"} 5`));
  assert.ok(!lines.some(line => line.startsWith('penelope_usage_usd_total{model="example/a\\')));
  assert.ok(lines.includes('penelope_usage_usd_total{model="example/a/b",purpose="turn",kind="cache_read"} 0'));
});

const limit = {
  agent: "main", window: "5h", observed_at: "2026-12-02T00:59:00Z", utilization: 0.8, reset_at: "2026-12-02T02:00:00Z",
};

test("only a newer observation replaces a Claude window, even if its reset moves earlier", (t) => {
  const { usage, clock } = setup(t);
  usage.recordClaudeLimit(limit);
  usage.recordClaudeLimit({ ...limit, observed_at: "2026-12-02T01:00:00Z", utilization: 0.6, reset_at: "2026-12-02T01:30:00Z" });
  usage.recordClaudeLimit({ ...limit, observed_at: "2026-12-02T01:00:00.000Z" });
  usage.recordClaudeLimit(limit);
  const lines = usageMetrics(usage, clock.now());
  assert.ok(lines.includes('penelope_claude_usage_ratio{window="5h"} 0.6'));
  assert.ok(lines.includes(`penelope_claude_reset_timestamp_seconds{window="5h"} ${Date.parse("2026-12-02T01:30:00Z") / 1000}`));
});

test("a scrape drops both gauges at reset without losing the other window", (t) => {
  const { usage, clock } = setup(t);
  usage.recordClaudeLimit(limit);
  usage.recordClaudeLimit({ ...limit, window: "7d", utilization: 0, reset_at: "2026-12-09T01:04:00Z" });
  clock.set(limit.reset_at);
  const lines = usageMetrics(usage, clock.now());
  assert.ok(!lines.some(line => line.includes('window="5h"')));
  assert.ok(lines.includes('penelope_claude_usage_ratio{window="7d"} 0'));
});

test("a report already expired on arrival does not displace a live window", (t) => {
  const { usage, clock } = setup(t);
  usage.recordClaudeLimit(limit);
  usage.recordClaudeLimit({ ...limit, observed_at: "2026-12-02T00:59:30Z", reset_at: "2026-12-02T01:00:00Z" });
  assert.ok(usageMetrics(usage, clock.now()).includes('penelope_claude_usage_ratio{window="5h"} 0.8'));
});

test("invalid Claude reports cannot replace a valid observation", (t) => {
  const { usage, clock } = setup(t);
  usage.recordClaudeLimit(limit);
  for (const invalid of [
    { window: "1h" }, { extra: true }, { utilization: -0.1 }, { utilization: 1.01 }, { utilization: "0" },
    { observed_at: "2026-12-02T01:00:00.001Z" }, { observed_at: "2026-12-02 00:59:00Z" },
    { reset_at: limit.observed_at }, { reset_at: "2026-12-02T06:04:01Z" }, { reset_at: "bad" },
  ]) {
    assert.throws(() => usage.recordClaudeLimit({ ...limit, ...invalid }), { status: 400 });
  }
  assert.ok(usageMetrics(usage, clock.now()).includes('penelope_claude_usage_ratio{window="5h"} 0.8'));
});

test("retrying a report after a lost response adds nothing to the daily total", (t) => {
  const { usage } = setup(t);
  const report = { agent: "main", report_id: randomUUID(), entries: [sample] };
  usage.record(report);
  usage.record({ ...report, report_id: randomUUID() });
  usage.record(report);
  assert.deepEqual(usage.read(7, []).days.at(-1)?.rows, [
    { model: sample.model, purpose: "turn", tokens: { input: 4, output: 6, cache_read: 8, cache_write: 10 },
      usd: { input: 0.00002, output: 0.00004, cache_read: 0, cache_write: 0.00006 } },
  ]);
});

test("unpriced tokens stay separate under the same model and purpose", (t) => {
  const { usage } = setup(t);
  usage.record({ agent: "main", report_id: randomUUID(), entries: [sample, { ...sample, usd: null }] });
  const { days, models } = usage.read(7, [{ provider: "example", id: "a/b", name: "A" }]);
  assert.deepEqual(days.at(-1)?.rows, [
    { model: sample.model, purpose: "turn", tokens: sample.tokens, usd: null },
    { model: sample.model, purpose: "turn", tokens: sample.tokens, usd: sample.usd },
  ]);
  assert.deepEqual(models, [{ ref: sample.model, name: "A" }]);
});

test("the deployment's midnight separates days and future usage stays hidden", (t) => {
  const { usage } = setup(t);
  usage.record({ agent: "main", report_id: randomUUID(), entries: [
    { ...sample, ended_at: "2026-12-01T14:59:59.999Z", model: "unknown" }, sample,
    { ...sample, ended_at: "2026-12-02T15:00:00Z", model: "example/tomorrow" },
  ] });
  const response = usage.read(7, []);
  assert.equal(response.today, "2026-12-02");
  assert.equal(response.since, "2026-12-01");
  assert.deepEqual(response.days.map(({ day, rows }) => [day, rows.length]), [
    ["2026-11-26", 0], ["2026-11-27", 0], ["2026-11-28", 0], ["2026-11-29", 0], ["2026-11-30", 0], ["2026-12-01", 1], ["2026-12-02", 1],
  ]);
  assert.deepEqual(response.models, [{ ref: "unknown", name: "モデル不明" }, { ref: sample.model, name: sample.model }]);
});

test("since covers all 365 calendar days, even before cleanup and outside the selected range", (t) => {
  const { usage, clock } = setup(t);
  usage.record({ agent: "main", report_id: randomUUID(), entries: [sample] });
  clock.set("2027-12-01T00:00:00Z");
  assert.equal(usage.read(30, []).since, "2026-12-02");
  clock.advance(24 * 60);
  assert.equal(usage.read(90, []).since, null);
});

test("cleanup expires receipts after 30 days from first acceptance, not the last retry", async (t) => {
  const { usage, clock } = setup(t);
  const report = { agent: "main", report_id: randomUUID(), entries: [sample] };
  usage.record(report);
  clock.advance(30 * 24 * 60);
  await usage.prune();
  usage.record(report);
  clock.advance(1);
  await usage.prune();
  usage.record(report);
  assert.equal(usage.read(90, []).days.at(-31)?.rows[0]?.tokens.input, 4);
});

test("one large counter cannot make the entire range unreadable", (t) => {
  const { usage } = setup(t);
  const large = { ...sample, tokens: { input: 2 ** 52, output: 0, cache_read: 0, cache_write: 0 } };
  usage.record({ agent: "main", report_id: randomUUID(), entries: [large, large] });
  assert.equal(usage.read(7, []).days.at(-1)?.rows[0]?.tokens.input, 2 ** 53);
});

test("a failed batch rolls back the receipt and the earlier additions together", (t) => {
  const { usage, db } = setup(t);
  db.exec(`CREATE TRIGGER fail BEFORE INSERT ON usage_daily WHEN NEW.model = 'unknown' BEGIN SELECT RAISE(ABORT, 'failed'); END`);
  const report = { agent: "main", report_id: randomUUID(), entries: [sample, { ...sample, model: "unknown" }] };
  assert.throws(() => usage.record(report));
  db.exec("DROP TRIGGER fail");
  usage.record(report);
  assert.deepEqual(usage.read(7, []).days.at(-1)?.rows.map(row => row.tokens.input), [2, 2]);
});

test("one invalid sample rejects the whole report without recording its ID", (t) => {
  const { usage } = setup(t);
  const report = { agent: "main", report_id: randomUUID(), entries: [sample] };
  for (const invalid of [
    { model: "example/" }, { model: "example/a\nb" }, { model: " x/y" }, { model: "a/" + "x".repeat(511) },
    { ended_at: "2026-12-01 15:00:00Z" }, { purpose: "other" }, { text: "extra" },
    { tokens: { ...sample.tokens, input: Number.MAX_SAFE_INTEGER } }, { tokens: { ...sample.tokens, output: 0.5 } },
    { usd: { ...sample.usd, cache_write: -1 } }, { usd: { ...sample.usd, total: 1 } },
  ]) {
    assert.throws(() => usage.record({ ...report, entries: [sample, { ...sample, ...invalid }] }), { status: 400 });
  }
  assert.equal(usage.read(7, []).since, null);
  usage.record(report);
  assert.equal(usage.read(7, []).since, "2026-12-02");
});

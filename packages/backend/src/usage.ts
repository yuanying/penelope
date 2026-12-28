import type { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";

import {
  dayIn, isRfc3339Instant, isUuid, modelRef, type AvailableModel, type ClaudeLimitReportRequest, type UsageKinds, type UsagePurpose,
  type UsageRange, type UsageResponse, type UsageRow, type UsageSample,
} from "@penelope/contract";

import { transaction } from "./db.ts";
import { HttpError, isJsonObject } from "./http.ts";
import { DAY_MS, iso } from "./time.ts";

function kinds(value: unknown): value is UsageKinds {
  if (!isJsonObject(value) || Object.keys(value).length !== 4) return false;
  return [value.input, value.output, value.cache_read, value.cache_write]
    .every(n => typeof n === "number" && Number.isFinite(n) && n >= 0);
}

function sample(value: unknown): value is UsageSample {
  if (!isJsonObject(value) || Object.keys(value).length !== 5) return false;
  const { ended_at, model, purpose, tokens, usd } = value;
  if (!isRfc3339Instant(ended_at) || typeof model !== "string" || model.length > 512 || model.trim() !== model ||
      /[\p{Cc}\u2028\u2029]/u.test(model) || (model !== "unknown" && !/^[^/]+\/.+$/u.test(model))) return false;
  if (purpose !== "turn" && purpose !== "sub_agent" && purpose !== "night" && purpose !== "compaction") return false;
  if (!kinds(tokens) || !Object.values(tokens).every(Number.isSafeInteger) || !(usd === null || kinds(usd))) return false;
  const total = tokens.input + tokens.output + tokens.cache_read + tokens.cache_write;
  return total > 0 && Number.isSafeInteger(total);
}

// Shift the calendar label, not the instant: a local day need not last 24 hours.
function daysBefore(day: string, count: number): string {
  return iso(Date.parse(day) - count * DAY_MS).slice(0, 10);
}

type Counts = {
  model: string; purpose: UsagePurpose;
  input: bigint; output: bigint; cache_read: bigint; cache_write: bigint;
} & (
  | { usd_input: null }
  | { usd_input: number; usd_output: number; usd_cache_read: number; usd_cache_write: number }
);

function usageRow(row: Counts): UsageRow {
  return {
    model: row.model, purpose: row.purpose,
    tokens: { input: Number(row.input), output: Number(row.output), cache_read: Number(row.cache_read), cache_write: Number(row.cache_write) },
    usd: row.usd_input === null ? null : {
      input: row.usd_input, output: row.usd_output, cache_read: row.usd_cache_read, cache_write: row.usd_cache_write,
    },
  };
}

const ADD_COUNTS = `ON CONFLICT DO UPDATE SET
  input = input + excluded.input, output = output + excluded.output,
  cache_read = cache_read + excluded.cache_read, cache_write = cache_write + excluded.cache_write,
  usd_input = coalesce(usd_input + excluded.usd_input, usd_input, excluded.usd_input),
  usd_output = coalesce(usd_output + excluded.usd_output, usd_output, excluded.usd_output),
  usd_cache_read = coalesce(usd_cache_read + excluded.usd_cache_read, usd_cache_read, excluded.usd_cache_read),
  usd_cache_write = coalesce(usd_cache_write + excluded.usd_cache_write, usd_cache_write, excluded.usd_cache_write)`;

type ClaudeLimit = {
  window: ClaudeLimitReportRequest["window"];
  observed: number;
  utilization: number;
  reset: number;
};

export class Usage {
  private readonly limits = new Map<ClaudeLimit["window"], ClaudeLimit>();
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  private readonly timeZone: string;
  private readonly day: (ms: number) => string;

  constructor(db: DatabaseSync, now: () => number, timeZone: string) {
    this.db = db;
    this.now = now;
    this.timeZone = timeZone;
    this.day = dayIn(timeZone);
  }

  recordClaudeLimit(report: Record<string, unknown>): void {
    const { agent, window, observed_at, utilization, reset_at } = report;
    if (Object.keys(report).length !== 5 || agent !== "main" || (window !== "5h" && window !== "7d") ||
        typeof utilization !== "number" || !Number.isFinite(utilization) || utilization < 0 || utilization > 1 ||
        !isRfc3339Instant(observed_at) || !observed_at.endsWith("Z") ||
        !isRfc3339Instant(reset_at) || !reset_at.endsWith("Z")) throw new HttpError(400, "invalid Claude limit report");
    const observed = Date.parse(observed_at);
    const reset = Date.parse(reset_at);
    const now = this.now();
    const duration = window === "5h" ? 5 * 3_600_000 : 7 * DAY_MS;
    if (observed > now || reset <= observed || reset > observed + duration + 300_000) {
      throw new HttpError(400, "invalid Claude limit times");
    }
    const previous = this.limits.get(window);
    if (reset <= now || (previous && observed <= previous.observed)) return;
    this.limits.set(window, { window, observed, utilization, reset });
  }

  claudeLimits(at: number): ClaudeLimit[] {
    return [...this.limits.values()].filter(limit => limit.reset > at);
  }

  startTotals(): void {
    this.db.prepare("INSERT INTO usage_start (singleton, started_at) VALUES (1, ?) ON CONFLICT DO NOTHING").run(iso(this.now()));
  }

  totals(): UsageRow[] {
    const rows = this.db.prepare("SELECT * FROM usage_totals ORDER BY model, purpose");
    rows.setReadBigInts(true);
    return (rows.all() as Counts[]).map(usageRow);
  }

  private prepareTotals() {
    const start = this.db.prepare("SELECT started_at FROM usage_start").get();
    if (!start) return;
    const since = Date.parse(start.started_at as string);
    const add = this.db.prepare(`INSERT INTO usage_totals
      (model, purpose, input, output, cache_read, cache_write, usd_input, usd_output, usd_cache_read, usd_cache_write)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ${ADD_COUNTS}`);
    const models = new Set(this.db.prepare("SELECT DISTINCT model FROM usage_totals WHERE model NOT IN ('unknown', 'other')")
      .all().map(row => row.model));
    return { since, add, models };
  }

  record(report: Record<string, unknown>): void {
    const { agent, report_id, entries } = report;
    if (agent !== "main" || !isUuid(report_id) || Object.keys(report).length !== 3 || !Array.isArray(entries) ||
        entries.length < 1 || entries.length > 100 || !entries.every(sample)) throw new HttpError(400, "invalid usage report");
    const now = this.now();
    const oldest = daysBefore(this.day(now), 364);
    transaction(this.db, () => {
      const receipt = this.db.prepare("INSERT INTO usage_receipts (report_id, received_at) VALUES (?, ?) ON CONFLICT DO NOTHING");
      if (!receipt.run(report_id, iso(now)).changes) return;
      const daily = this.db.prepare(`INSERT INTO usage_daily
        (day, model, purpose, priced, input, output, cache_read, cache_write, usd_input, usd_output, usd_cache_read, usd_cache_write)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ${ADD_COUNTS}`);
      const totals = this.prepareTotals();
      for (const { ended_at, model, purpose, tokens, usd } of entries) {
        const ended = Date.parse(ended_at);
        const day = this.day(ended);
        const counts = [tokens.input, tokens.output, tokens.cache_read, tokens.cache_write,
          usd?.input ?? null, usd?.output ?? null, usd?.cache_read ?? null, usd?.cache_write ?? null];
        if (day >= oldest) daily.run(day, model, purpose, usd === null ? 0 : 1, ...counts);
        if (!totals || ended < totals.since) continue;
        const { models, add } = totals;
        if (model !== "unknown" && models.size < 128) models.add(model);
        add.run(model === "unknown" || models.has(model) ? model : "other", purpose, ...counts);
      }
    });
  }

  read(range: UsageRange, catalog: Pick<AvailableModel, "provider" | "id" | "name">[]): UsageResponse {
    const today = this.day(this.now());
    const { since } = this.db.prepare("SELECT min(day) AS since FROM usage_daily WHERE day BETWEEN ? AND ?")
      .get(daysBefore(today, 364), today) as { since: string | null };
    const days = new Map<string, UsageRow[]>();
    for (let i = range - 1; i >= 0; i--) days.set(daysBefore(today, i), []);
    const names = new Map(catalog.map(model => [modelRef(model), model.name]));
    names.set("unknown", "モデル不明");
    const models = new Set<string>();
    const rows = this.db.prepare("SELECT * FROM usage_daily WHERE day BETWEEN ? AND ? ORDER BY day, model, purpose, priced");
    rows.setReadBigInts(true);
    for (const row of rows.iterate(daysBefore(today, range - 1), today) as Iterable<Counts & { day: string }>) {
      models.add(row.model);
      days.get(row.day)!.push(usageRow(row));
    }
    return {
      time_zone: this.timeZone, today, since,
      days: Array.from(days, ([day, rows]) => ({ day, rows })),
      models: Array.from(models, ref => ({ ref, name: names.get(ref) ?? ref })),
    };
  }

  async prune(): Promise<void> {
    const now = this.now();
    const daily = this.db.prepare("DELETE FROM usage_daily WHERE rowid IN (SELECT rowid FROM usage_daily WHERE day < ? LIMIT 500)");
    const receipts = this.db.prepare("DELETE FROM usage_receipts WHERE rowid IN (SELECT rowid FROM usage_receipts WHERE received_at < ? LIMIT 500)");
    const oldest = daysBefore(this.day(now), 364);
    const cutoff = iso(now - 30 * DAY_MS);
    while (daily.run(oldest).changes === 500) await setImmediate();
    while (receipts.run(cutoff).changes === 500) await setImmediate();
  }

  start(log: (line: string) => void): () => void {
    const prune = () => { void this.prune().catch(() => log("usage: 1 cleanup failed")); };
    prune();
    const timer = setInterval(prune, 3_600_000);
    timer.unref();
    return () => clearInterval(timer);
  }
}

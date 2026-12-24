import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { type ControlPayload, dayIn, deliveryTimeIn, type OwnerSleepRequest, type PresenceNotes, type ResumePayload, type SleepResponse, type WakePayload } from "@penelope/contract";

import { transaction } from "./db.ts";
import type { Queue } from "./queue.ts";
import type { Schedules } from "./schedules.ts";
import type { Sleepiness } from "./sleepiness.ts";
import { iso } from "./time.ts";

const REVIEW_DAYS = 7;
const CHECK_MS = 15_000;

type SleepRow = {
  control_seq: number;
  requested_ms: number;
  requested_by: "agent" | "safety_net" | "owner";
  wake_ms: number;
  completed_ms: number | null;
  woken_ms: number | null;
};

type WakeNotice = Pick<SleepRow, "control_seq" | "requested_ms" | "requested_by" | "wake_ms"> & { woken_ms: number };
type PauseRow = { paused_ms: number | null; resumed_ms: number | null };

export function currentPause(db: DatabaseSync): PauseRow {
  return db.prepare("SELECT paused_ms, resumed_ms FROM pause").get() as PauseRow;
}

export type SleepLimits = { threshold: number; defaultMs: number; maxMs: number };

export function currentSleep(db: DatabaseSync):
  | { state: "awake"; wokenMs?: number }
  | { state: "falling_asleep" | "asleep"; controlSeq: number; requestedBy: SleepRow["requested_by"]; requestedMs: number; wakeMs: number } {
  const last = db.prepare("SELECT * FROM sleeps ORDER BY control_seq DESC LIMIT 1").get() as SleepRow | undefined;
  if (!last) return { state: "awake" };
  if (last.woken_ms !== null) return { state: "awake", wokenMs: last.woken_ms };
  return {
    state: last.completed_ms === null ? "falling_asleep" : "asleep",
    controlSeq: last.control_seq, requestedBy: last.requested_by, requestedMs: last.requested_ms, wakeMs: last.wake_ms,
  };
}

export class SleepRefusal extends Error {
  readonly status: 400 | 409;

  constructor(status: 400 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

type Options = {
  now: () => number;
  timeZone: string;
  limits: SleepLimits;
  notes: (now: number, since: number) => PresenceNotes;
  changed?: () => void;
  log: (line: string) => void;
};

export class Sleep {
  private readonly db: DatabaseSync;
  private readonly queue: Queue;
  private readonly sleepiness: Sleepiness;
  private readonly options: Options;
  private readonly deliveryTime: (value: string) => string;
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(db: DatabaseSync, queue: Queue, sleepiness: Sleepiness, options: Options) {
    this.db = db;
    this.queue = queue;
    this.sleepiness = sleepiness;
    this.options = options;
    this.deliveryTime = deliveryTimeIn(options.timeZone);
  }

  requestByOwner(request: OwnerSleepRequest): void {
    const id = `sleep@${request.id}`;
    if (this.db.prepare("SELECT 1 FROM events WHERE source = 'control' AND id = ?").get(id)) return;
    const now = this.options.now();
    if (Date.parse(request.expires_at) <= now) throw new SleepRefusal(409, "the sleep request expired");
    this.beginSleep(Date.parse(request.wake_at), "owner", id, now);
  }

  request(wake: number, by: "agent" | "safety_net" = "agent"): SleepResponse {
    const now = this.options.now();
    const wakeMs = this.beginSleep(wake, by, `sleep@${randomUUID()}`, now);
    return { wake_at: this.deliveryTime(iso(wakeMs)), duration_seconds: Math.ceil((wakeMs - now) / 1_000), clamped: wakeMs < wake };
  }

  private beginSleep(wake: number, by: SleepRow["requested_by"], id: string, now: number): number {
    if (!Number.isFinite(wake) || wake <= now) throw new SleepRefusal(400, "wake_at must be in the future");
    if (currentPause(this.db).paused_ms !== null) throw new SleepRefusal(409, "the agent is paused");
    this.advanceWake(now);
    const current = currentSleep(this.db);
    if (current.state === "asleep") throw new SleepRefusal(409, "already asleep");
    const wakeMs = Math.min(wake, (current.state === "falling_asleep" ? current.requestedMs : now) + this.options.limits.maxMs);
    if (current.state === "falling_asleep") {
      if (by === "owner") throw new SleepRefusal(409, "already falling asleep");
      if (current.requestedBy === "owner") throw new SleepRefusal(409, "the owner requested sleep and set the wake time");
      if (wakeMs <= now) throw new SleepRefusal(409, "the original request has reached the maximum duration");
      this.db.prepare("UPDATE sleeps SET wake_ms = ? WHERE control_seq = ?").run(wakeMs, current.controlSeq);
    } else {
      const payload: ControlPayload = { kind: "nightly" };
      const day = dayIn(this.options.timeZone)(now);
      const { previous } = this.db.prepare(`
        SELECT MAX(json_extract(e.payload, '$.review_date')) AS previous
        FROM session_rotations r JOIN events e ON e.seq = r.seq
        WHERE e.source = 'control' AND json_extract(r.stages, '$.curator.result') = 'done'
          AND json_type(r.stages, '$.curator.review') = 'object'
      `).get() as { previous: string | null };
      // Compare date labels in UTC, so local midnight and DST do not change the day count.
      if (previous === null || (Date.parse(day) - Date.parse(previous)) / 86_400_000 >= REVIEW_DAYS) {
        payload.review_date = day;
      }
      transaction(this.db, () => {
        const { seq, duplicate } = this.queue.accept({
          source: "control", id, occurred_at: iso(now), summary: "the nightly switch for sleep", payload,
        }, { builtin: true });
        if (duplicate) return;
        this.db.prepare("INSERT INTO sleeps (control_seq, requested_ms, requested_by, wake_ms) VALUES (?, ?, ?, ?)")
          .run(seq, now, by, wakeMs);
      });
    }
    this.arm();
    this.options.changed?.();
    return wakeMs;
  }

  setPaused(paused: boolean, schedules: Schedules): void {
    const { paused_ms } = currentPause(this.db);
    if (paused === (paused_ms !== null)) return;
    const now = this.options.now();
    if (paused_ms === null) {
      transaction(this.db, () => {
        this.db.prepare("UPDATE pause SET paused_ms = ?").run(now);
        this.advanceWake(now);
        if (currentSleep(this.db).state === "falling_asleep") throw new SleepRefusal(409, "the agent is falling asleep");
        this.queue.closeAll(now);
      });
      this.options.changed?.();
      return;
    }

    // The deadline can pass between timer ticks. Record the wake even if the notice cannot be written.
    this.advanceWake(now);
    transaction(this.db, () => {
      for (const row of schedules.due(now)) schedules.fired(row, now);
      this.db.prepare("UPDATE pause SET paused_ms = NULL, resumed_ms = ?").run(now);
      if (currentSleep(this.db).state !== "awake") return;
      const [wake] = this.unsentWakes();
      if (wake) return this.queueWake(wake, now);
      const payload: ResumePayload = { paused_at: iso(paused_ms), ...this.options.notes(now, paused_ms) };
      this.queue.accept({
        source: "resume", id: `resume@${randomUUID()}`, occurred_at: iso(now), summary: "resumed by the owner", payload,
      }, { builtin: true });
    });
    this.options.changed?.();
  }

  wakeByOwner(targetWakeMs: number): void {
    if (currentPause(this.db).paused_ms !== null) throw new SleepRefusal(409, "the agent is paused");
    if (!this.advanceWake(this.options.now(), targetWakeMs)) {
      throw new SleepRefusal(409, "the agent is not asleep with the requested wake time");
    }
    this.arm();
  }

  completed(seq: number): void {
    transaction(this.db, () => {
      if (!this.db.prepare("SELECT 1 FROM sleeps WHERE control_seq = ? AND completed_ms IS NULL").get(seq)) return;
      // All requests made before this report are satisfied by the new session.
      const completed = this.db.prepare("UPDATE sleeps SET completed_ms = ? WHERE completed_ms IS NULL RETURNING control_seq")
        .all(this.options.now()) as { control_seq: number }[];
      this.queue.ack(completed.map(({ control_seq }) => control_seq));
      if (currentSleep(this.db).state === "awake") this.sleepiness.reset();
    });
    this.options.changed?.();
  }

  // Runs on startup, at the wake deadline, and after an ordinary turn's context report.
  tick(): void {
    const now = this.options.now();
    try {
      this.advanceWake(now);
      const status = this.sleepiness.status(now);
      if (!status.paused && status.sleep.state === "awake" && status.sleepiness > this.options.limits.threshold) {
        this.request(now + this.options.limits.defaultMs, "safety_net");
      }
    } catch (error) {
      this.options.log(`sleep: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  start(): () => void {
    this.running = true;
    this.tick();
    this.arm();
    return () => {
      this.running = false;
      clearTimeout(this.timer);
    };
  }

  private advanceWake(now: number, targetWakeMs?: number): boolean {
    const current = currentSleep(this.db);
    const early = current.state === "asleep" && current.wakeMs === targetWakeMs && now < current.wakeMs;
    if (current.state !== "awake" && (early || current.wakeMs <= now)) {
      transaction(this.db, () => {
        this.db.prepare("UPDATE sleeps SET woken_ms = ? WHERE control_seq = ?").run(now, current.controlSeq);
        this.sleepiness.reset();
        this.queue.releaseHeldBatch(now);
      });
      this.options.changed?.();
    }

    if (currentPause(this.db).paused_ms !== null) return early;
    for (const wake of this.unsentWakes()) {
      try {
        transaction(this.db, () => this.queueWake(wake, now));
      } catch (error) {
        this.options.log(`sleep: wake notice not queued: ${error instanceof Error ? error.message : String(error)}`);
        break;
      }
    }
    return early;
  }

  private unsentWakes(): WakeNotice[] {
    return this.db.prepare(`
      SELECT control_seq, requested_ms, requested_by, wake_ms, woken_ms FROM sleeps WHERE woken_ms IS NOT NULL AND wake_notice_seq IS NULL ORDER BY control_seq
    `).all() as WakeNotice[];
  }

  private queueWake({ control_seq, requested_ms, requested_by, wake_ms, woken_ms }: WakeNotice, now: number): void {
    const wokenByOwner = woken_ms < wake_ms;
    const summary = wokenByOwner ? "woken by the owner" : "woke up";
    const payload: WakePayload = {
      sleep_seq: control_seq, wake_at: iso(wake_ms), ...this.options.notes(now, requested_ms),
      ...(requested_by === "owner" ? { requested_by } : {}),
      ...(wokenByOwner ? { woken_by: "owner" } : {}),
    };
    const { seq } = this.queue.accept({
      source: "wake", id: `wake@${control_seq}`, occurred_at: iso(woken_ms),
      summary: requested_by === "owner" ? `${summary} (put to sleep by the owner)` : summary, payload,
    }, { builtin: true });
    this.db.prepare("UPDATE sleeps SET wake_notice_seq = ? WHERE control_seq = ?").run(seq, control_seq);
  }

  private arm(): void {
    if (!this.running) return;
    clearTimeout(this.timer);
    const current = currentSleep(this.db);
    const untilWake = current.state === "awake" ? CHECK_MS : current.wakeMs - this.options.now();
    this.timer = setTimeout(() => {
      this.tick();
      this.arm();
    }, Math.min(CHECK_MS, untilWake > 0 ? untilWake : 1_000));
    this.timer.unref();
  }
}

// The one queue of events (ADR-0002, ADR-0013, docs/events.md): what the
// intake takes in, when each event may be handed to the runner, and what the
// runner has acked.
import type { DatabaseSync } from "node:sqlite";

import { type AnswerVia, type DeliveredAttachment, type DeliveredEvent, type Delivery, deliveryTimeIn, type IntakeEvent, isPresenceSource, type PresenceNotes } from "@penelope/contract";

import type { BatchTiming } from "./batch.ts";
import { transaction } from "./db.ts";
import { currentPause, currentSleep } from "./sleep.ts";
import type { Attachment, Sources } from "./sources.ts";
import { iso } from "./time.ts";

export type QueueOptions = {
  now: () => number;
  /** The sources whose payload goes into the turn as it is. */
  inline: ReadonlySet<string>;
  /** The delivery of the backend's own sources when their event does not say. `control` is always now. */
  builtinDelivery: Readonly<Record<string, Delivery>>;
  batch: BatchTiming;
  timeZone: string;
  /** An event handed over and not acked within this long is handed over again. */
  redeliverMs: number;
};

export type Accepted = { seq: number; duplicate: boolean };
type AcceptOptions = {
  builtin?: boolean;
  /** Some files refer to siblings by the name assigned from the event sequence. */
  attachments?: readonly Attachment[] | ((seq: number, dir: string) => readonly Attachment[]);
};

type IntakeDelivery = NonNullable<IntakeEvent["delivery"]>;

type Row = {
  seq: number;
  source: string;
  id: string;
  stream: string | null;
  occurred_at: string;
  received_ms: number;
  summary: string;
  delivery: IntakeDelivery;
  delivered_ms: number | null;
  inline: number;
  payload: string;
  answer_via: string | null;
  path: string;
  line: number;
  attachments: string | null;
};

export const DEFAULT_TAKE_LIMIT = 100;
const CARRY_LIMIT = 50;
const REQUEST_CONTEXT_BYTES = 16 * 1024;
const REQUEST_CONTEXT_LIMIT = 256;
const ELIGIBLE_FOR_DELIVERY = "acked_ms IS NULL AND (delivered_ms IS NULL OR seq > ? OR delivered_ms <= ?)";

export class Queue {
  private readonly db: DatabaseSync;
  private readonly sources: Sources;
  private readonly options: QueueOptions;
  private readonly deliveryTime: (value: string) => string;
  private readonly requestContexts = new Map<number, string>();
  private readonly listeners = new Set<() => void>();

  constructor(db: DatabaseSync, sources: Sources, options: QueueOptions) {
    this.db = db;
    this.sources = sources;
    this.options = options;
    this.deliveryTime = deliveryTimeIn(options.timeZone);
  }

  get pause() {
    return currentPause(this.db);
  }

  closeAll(now: number): void {
    this.db.prepare("UPDATE events SET acked_ms = ? WHERE acked_ms IS NULL").run(now);
    this.requestContexts.clear();
    this.changed();
  }

  offer(event: IntakeEvent, options: AcceptOptions): void {
    if (this.pause.paused_ms === null) this.accept(event, options);
  }

  /**
   * Takes an event in. One already taken with the same source and id is
   * dropped and answered with its seq. The event is kept only once its line
   * and its attachments are written to /sources; when they cannot be, this
   * throws and nothing of it is kept, so the source sends it again.
   *
   * `builtin` marks the backend's own sources,
   * whose delivery defaults to the backend's setting instead of batch.
   */
  accept(event: IntakeEvent, { builtin = false, attachments = [] }: AcceptOptions = {}): Accepted {
    const delivery = this.deliveryOf(event, builtin);
    const expired: number[] = [];
    const accepted = transaction(this.db, () => {
      const known = this.db.prepare("SELECT seq FROM events WHERE source = ? AND id = ?").get(event.source, event.id) as
        | { seq: number }
        | undefined;
      if (known) return { seq: known.seq, duplicate: true };

      const now = this.options.now();
      const inline = !isPresenceSource(event.source) && this.options.inline.has(event.source);
      // The row comes first for its seq; the files are named after it.
      const { lastInsertRowid } = this.db
        .prepare(
          `INSERT INTO events (source, id, stream, occurred_at, received_ms, summary, delivery, inline, payload, answer_via, path, line, due_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0, ?)`,
        )
        .run(
          event.source,
          event.id,
          event.stream ?? null,
          event.occurred_at,
          now,
          event.summary,
          delivery,
          inline ? 1 : 0,
          JSON.stringify(event.payload ?? null),
          event.answer_via === undefined ? null : JSON.stringify(event.answer_via),
          delivery === "now" ? now : null,
        );
      if (delivery === "carry") expired.push(...this.closeExcessUndeliveredCarry(now));
      const seq = Number(lastInsertRowid);
      const files = typeof attachments === "function" ? attachments(seq, this.sources.dir) : attachments;
      const saved = this.sources.saveAttachments(event.source, seq, files);
      const appended = this.sources.append({
        seq,
        received_at: iso(now),
        occurred_at: event.occurred_at,
        source: event.source,
        ...(event.stream === undefined ? {} : { stream: event.stream }),
        id: event.id,
        summary: event.summary,
        ...(event.answer_via === undefined ? {} : { answer_via: event.answer_via }),
        ...(saved.length === 0 ? {} : { attachments: saved.map((file) => file.path) }),
        payload: event.payload,
      });
      this.db
        .prepare("UPDATE events SET path = ?, line = ?, attachments = ? WHERE seq = ?")
        .run(appended.path, appended.lines[0], saved.length === 0 ? null : JSON.stringify(saved), seq);
      return { seq, duplicate: false };
    });
    if (accepted.duplicate) return accepted;
    for (const seq of expired) this.requestContexts.delete(seq);
    if (event.request_context !== undefined) {
      const json = JSON.stringify(event.request_context);
      if (Buffer.byteLength(json) <= REQUEST_CONTEXT_BYTES) {
        this.requestContexts.set(accepted.seq, json);
        if (this.requestContexts.size > REQUEST_CONTEXT_LIMIT) this.requestContexts.delete(this.requestContexts.keys().next().value!);
      }
    }
    if (delivery !== "carry") this.changed();
    return accepted;
  }

  /**
   * The events to hand over now, in seq order, marked as handed over. They
   * are the ones due and not acked that are either
   *
   * - never handed over yet (whatever `after` says: a batch is handed over
   *   after later now events, so its seqs can be below what the runner has),
   * - handed over with a seq above `after` (the runner says it has not got
   *   them, as after a restart with `after` 0), or
   * - handed over longer ago than the redelivery time without an ack.
   *
   * Eligible carry fills space left by ordinary events only when the page
   * contains new turn input.
   */
  take({ after, limit = DEFAULT_TAKE_LIMIT }: { after: number; limit?: number }): DeliveredEvent[] {
    return transaction(this.db, () => {
      const now = this.options.now();
      const sleep = currentSleep(this.db);
      const gate = this.sleepGate(sleep.state === "awake");
      if (sleep.state === "awake") this.releaseBatch(now);
      const redeliverBefore = now - this.options.redeliverMs;
      const rows = this.db
        .prepare(
          `SELECT * FROM events
           WHERE due_ms <= ? AND ${ELIGIBLE_FOR_DELIVERY} AND (${gate.where})
           ORDER BY (source = 'wake') DESC, seq LIMIT ?`,
        )
        .all(now, after, redeliverBefore, gate.seq, limit) as Row[];
      const remaining = limit - rows.length;
      if (remaining > 0 && sleep.state === "awake" && rows.some((row) => row.delivered_ms === null && row.source !== "control")) {
        const carried = this.db.prepare(
          `SELECT * FROM events WHERE delivery = 'carry' AND ${ELIGIBLE_FOR_DELIVERY} ORDER BY seq LIMIT ?`,
        ).all(after, redeliverBefore, remaining) as Row[];
        rows.push(...carried);
      }
      // Reserve room for the wake notice in the first page, but deliver that page in seq order.
      rows.sort((a, b) => a.seq - b.seq);
      const mark = this.db.prepare("UPDATE events SET delivered_ms = ? WHERE seq = ?");
      for (const row of rows) mark.run(now, row.seq);
      return rows.map((row) => delivered(row, this.deliveryTime(row.occurred_at), this.requestContexts.get(row.seq)));
    });
  }

  /** Marks the events as done. Unknown and already acked seqs are ignored. */
  ack(seqs: readonly number[]): void {
    const now = this.options.now();
    transaction(this.db, () => {
      const mark = this.db.prepare("UPDATE events SET acked_ms = ? WHERE seq = ? AND acked_ms IS NULL");
      for (const seq of seqs) mark.run(now, seq);
    });
    for (const seq of seqs) this.requestContexts.delete(seq);
  }

  /**
   * The earliest time something may become ready to hand over without a new
   * event coming in: the end of the held batch, or an ack falling overdue.
   */
  nextWakeAt(): number | undefined {
    const times: number[] = [];
    const sleep = currentSleep(this.db);
    const gate = this.sleepGate(sleep.state === "awake");
    const batchEnd = sleep.state === "awake" ? this.batchEnd() : sleep.wakeMs;
    if (batchEnd !== undefined) times.push(batchEnd);
    const { oldest } = this.db
      .prepare(`SELECT MIN(delivered_ms) AS oldest FROM events WHERE acked_ms IS NULL AND due_ms IS NOT NULL AND delivered_ms IS NOT NULL
        AND (${gate.where})`)
      .get(gate.seq) as { oldest: number | null };
    if (oldest !== null) times.push(oldest + this.options.redeliverMs);
    return times.length === 0 ? undefined : Math.min(...times);
  }

  /**
   * Whether an event is due and not acked: one waiting to be handed over, or
   * handed over and its turn not over yet. A batch still held is not.
   */
  hasUnacked(): boolean {
    return this.db.prepare("SELECT 1 FROM events WHERE acked_ms IS NULL AND due_ms IS NOT NULL LIMIT 1").get() !== undefined;
  }

  /** When the last heartbeat, wake or resume notice entered the queue. */
  lastPresenceAt(): number | undefined {
    const row = this.db.prepare("SELECT received_ms FROM events WHERE source IN ('heartbeat', 'wake', 'resume') ORDER BY seq DESC LIMIT 1").get() as
      | { received_ms: number }
      | undefined;
    return row?.received_ms;
  }

  /** Calls `listener` on pause or when a new event other than carry is taken in. Returns the way to stop. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of [...this.listeners]) listener();
  }

  private sleepGate(awake: boolean): { where: string; seq: number | null } {
    // Never let the runner buffer a second sleep control while a switch can still satisfy both.
    const next = this.db.prepare(`
      SELECT MIN(s.control_seq) AS seq FROM sleeps s JOIN events e ON e.seq = s.control_seq
      WHERE s.completed_ms IS NULL AND e.acked_ms IS NULL
    `).get() as { seq: number | null };
    return { where: awake ? "source <> 'control' OR seq IS ? OR seq NOT IN (SELECT control_seq FROM sleeps)" : "seq = ?", seq: next.seq };
  }

  private closeExcessUndeliveredCarry(now: number): number[] {
    return this.db.prepare(`
      UPDATE events SET acked_ms = ? WHERE seq IN (
        SELECT seq FROM events WHERE delivery = 'carry' AND delivered_ms IS NULL AND acked_ms IS NULL
        ORDER BY seq DESC LIMIT -1 OFFSET ?
      ) RETURNING seq
    `).all(now, CARRY_LIMIT).map(({ seq }) => Number(seq));
  }

  private deliveryOf(event: IntakeEvent, builtin: boolean): IntakeDelivery {
    if (builtin && (event.source === "control" || isPresenceSource(event.source))) return "now";
    if (event.delivery !== undefined) return event.delivery;
    return builtin ? (this.options.builtinDelivery[event.source] ?? "now") : "batch";
  }

  /**
   * When the batch being held is handed over: `quietMs` after its last event,
   * no later than `maxMs` after its first.
   */
  private batchEnd(): number | undefined {
    const { seq, first, last } = this.db.prepare(`
      SELECT MIN(seq) AS seq, MIN(received_ms) AS first, MAX(received_ms) AS last
      FROM events WHERE delivery = 'batch' AND due_ms IS NULL AND acked_ms IS NULL
    `).get() as { seq: number | null; first: number | null; last: number | null };
    if (seq === null || first === null || last === null) return undefined;
    const { batch } = this.options;
    const { quietMs, maxMs } = typeof batch === "function" ? batch(seq) : batch;
    return Math.min(last + quietMs, first + maxMs);
  }

  releaseHeldBatch(now: number): void {
    this.db.prepare("UPDATE events SET due_ms = ? WHERE delivery = 'batch' AND due_ms IS NULL AND acked_ms IS NULL").run(now);
  }

  /**
   * Releases the held batch when it is due, or when a now event is about to
   * be handed over for the first time: the batch then goes with it, whatever
   * the time, so that the turn sees what led up to it.
   */
  private releaseBatch(now: number): void {
    const end = this.batchEnd();
    if (end === undefined) return;
    const nowWaiting = this.db
      .prepare("SELECT 1 FROM events WHERE delivery = 'now' AND delivered_ms IS NULL AND acked_ms IS NULL LIMIT 1")
      .get();
    if (end <= now || nowWaiting !== undefined) this.releaseHeldBatch(now);
  }
}

function delivered(row: Row, occurred_at: string, context: string | undefined): DeliveredEvent {
  const delivery: Delivery = row.delivery === "carry" ? "batch" : row.delivery;
  const base = {
    seq: row.seq,
    ...(context === undefined ? {} : { request_context: JSON.parse(context) }),
    source: row.source,
    id: row.id,
    ...(row.stream === null ? {} : { stream: row.stream }),
    occurred_at,
    received_at: iso(row.received_ms),
    summary: row.summary,
    delivery,
    ...(row.answer_via === null ? {} : { answer_via: JSON.parse(row.answer_via) as AnswerVia }),
    appended: { path: row.path, lines: [row.line, row.line] as [number, number] },
    ...(row.attachments === null ? {} : { attachments: JSON.parse(row.attachments) as DeliveredAttachment[] }),
  };
  if (isPresenceSource(row.source)) {
    const { pending, status, plugin_notes } = (JSON.parse(row.payload) as PresenceNotes | null) ?? {};
    return {
      ...base, inline: false,
      ...(pending === undefined ? {} : { pending }),
      ...(status === undefined ? {} : { status }),
      ...(plugin_notes === undefined ? {} : { plugin_notes }),
    };
  }
  return row.inline === 1 ? { ...base, inline: true, payload: JSON.parse(row.payload) } : { ...base, inline: false };
}

import type { HeartbeatPayload, PresenceNotes } from "@penelope/contract";

import type { Inbox } from "./a2a/inbox.ts";
import type { Conversation } from "./conversation.ts";
import type { PluginNotes } from "./plugin-notes.ts";
import type { Queue } from "./queue.ts";
import type { ActivityRecord } from "./record.ts";
import type { Sleepiness } from "./sleepiness.ts";
import { iso, tickMs } from "./time.ts";

export type HeartbeatTiming = { quietMs: number; jitterMinutes: number };

export class Heartbeat {
  private readonly queue: Queue;
  private readonly conversation: Conversation;
  private readonly inbox: Inbox;
  private readonly record: ActivityRecord;
  private readonly sleepiness: Sleepiness;
  private readonly pluginNotes: PluginNotes | undefined;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly timing: HeartbeatTiming | undefined;
  private wait: { from: number; quietMs: number } | undefined;
  private readonly log: (line: string) => void;
  /** Where the count starts when she has had no turn: when the backend started. */
  private readonly started: number;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    queue: Queue,
    conversation: Conversation,
    options: {
      now: () => number;
      random: () => number;
      timing?: HeartbeatTiming | undefined;
      inbox: Inbox;
      record: ActivityRecord;
      sleepiness: Sleepiness;
      pluginNotes?: PluginNotes;
      log?: (line: string) => void;
    },
  ) {
    this.queue = queue;
    this.conversation = conversation;
    this.inbox = options.inbox;
    this.record = options.record;
    this.sleepiness = options.sleepiness;
    this.pluginNotes = options.pluginNotes;
    this.now = options.now;
    this.random = options.random;
    this.timing = options.timing;
    this.log = options.log ?? console.error;
    this.started = this.now();
  }

  /**
   * Queues a heartbeat when it is due: the agent is awake, waiting
   * for the set time since her last turn ended, and no event waiting to be
   * handed over or acked. The last covers a heartbeat not yet taken, an event
   * about to start a turn, and the nightly switch, whose control event is
   * acked only once the new session has started.
   */
  tick(): void {
    if (this.timing === undefined) return;
    const now = this.now();
    const { state, since } = this.conversation.stateOf("main");
    if (state === "thinking") return;
    const { paused_ms, resumed_ms } = this.queue.pause;
    if (paused_ms !== null) return;
    const last = since === undefined ? this.started : Date.parse(since);
    const from = Math.max(last, resumed_ms ?? last);
    if (!this.wait || this.wait.from !== from) {
      const { quietMs, jitterMinutes } = this.timing;
      const offset = jitterMinutes === 0 ? 0 : Math.floor(this.random() * (2 * jitterMinutes + 1)) - jitterMinutes;
      this.wait = { from, quietMs: quietMs + offset * 60_000 };
    }
    const { quietMs } = this.wait;
    if (now - from < quietMs || this.queue.hasUnacked() || this.sleepiness.status(now).sleep.state !== "awake") return;
    const at = iso(now);
    try {
      const payload: HeartbeatPayload = { since: iso(from), quiet_minutes: quietMs / 60_000, ...this.notes(now, now - quietMs) };
      this.queue.accept(
        { source: "heartbeat", id: `heartbeat@${at}`, occurred_at: at, summary: `no turn for ${quietText(quietMs)}`, payload },
        { builtin: true },
      );
    } catch (error) {
      // The next tick tries again.
      this.log(`heartbeat: not queued: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  notes(now: number, since: number): PresenceNotes {
    const a2a_tasks = this.gather("a2a_tasks", () => this.inbox.heartbeatTasks(now));
    const failures = this.gather("failures", () => this.record.heartbeatFailures(iso(this.queue.lastPresenceAt() ?? since)));
    const plugin_notes = this.gather("plugin_notes", () => this.pluginNotes?.snapshot(now));
    return {
      status: this.sleepiness.status(now),
      ...(plugin_notes === undefined ? {} : { plugin_notes }),
      ...(a2a_tasks === undefined && failures === undefined ? {} : {
        pending: { ...(a2a_tasks === undefined ? {} : { a2a_tasks }), ...(failures === undefined ? {} : { failures }) },
      }),
    };
  }

  private gather<T>(kind: string, read: () => T): T | undefined {
    try {
      return read();
    } catch (error) {
      this.log(`heartbeat: ${kind} not collected: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  /** Ticks every `everyMs` until stopped: by default as often as the quiet time asks. */
  start(everyMs?: number): () => void {
    if (this.timing === undefined) return () => {};
    this.tick();
    this.timer = setInterval(() => this.tick(), everyMs ?? tickMs(this.timing.quietMs));
    this.timer.unref();
    return () => clearInterval(this.timer);
  }
}

/** The quiet time in minutes, or in seconds when it is not whole minutes (the tests'). */
function quietText(ms: number): string {
  const [count, unit] = ms % 60_000 === 0 ? [ms / 60_000, "minute"] : [Math.round(ms / 1_000), "second"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

// One turn of a Pi session as the backend records it (docs/sandbox-api.md,
// "途中経過" and "ターンの結果ときっかけ"): `turn_start`, an activity for each
// block Pi closes, `turn_end` after all of them, then the call that ends the
// turn. Her day's turns, the night's and a sub-agent's runs are each one of
// these; how each runs Pi and how its run went stay with it. Her turns share
// one line of activities, so that a turn's start never passes an activity of
// the turn before; a sub-agent's run has a line of its own.

import type { AgentSession, AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { Activity, ConsoleAvailability, TurnEndRequest } from "@penelope/contract";
import type { Backend, Without } from "@penelope/sandbox-client";

import { TurnRecorder } from "./activities.ts";
import { errorMessage } from "./util.ts";

/** Activities sent to the backend one after another. One the backend does not take is logged, not sent again. */
export class Activities {
  private readonly backend: Backend;
  private readonly log: (line: string) => void;
  private sending: Promise<void> = Promise.resolve();

  readonly console: ConsoleAvailability;
  private posting = false;

  constructor(backend: Backend, log: (line: string) => void, availability: ConsoleAvailability) {
    this.console = availability;
    this.backend = backend;
    this.log = log;
  }

  send(activity: Activity): void {
    this.sending = this.sending
      .then(() => this.backend.activity([activity]))
      .catch((error: unknown) => this.log(`activity of ${this.backend.agent} not sent: ${errorMessage(error)}`));
  }

  stream(recorder: TurnRecorder): () => void {
    if (!this.console.enabled) return () => {};
    let started = false;
    void this.sent().then(() => { started = true; });
    const timer = setInterval(async () => {
      if (!started || this.posting) return;
      const parts = recorder.takeParts();
      if (!parts.length) return;
      this.posting = true;
      try {
        await this.backend.partials(parts);
      } catch (error) {
        this.log(`partials of ${this.backend.agent} not sent: ${errorMessage(error)}`);
      } finally {
        this.posting = false;
      }
    }, 250);
    return () => clearInterval(timer);
  }

  /** Resolves once the activities sent so far have gone. */
  sent(): Promise<void> {
    return this.sending;
  }
}

export class Turn {
  readonly id: string;
  private readonly backend: Backend;
  private readonly activities: Activities;
  private readonly log: (line: string) => void;
  private readonly recorder: TurnRecorder;
  private readonly unsubscribe: () => void;
  /** Set once `turn_end` and every activity before it are sent: nothing of this turn is sent after them. */
  private sent = false;

  /**
   * Starts the turn `id` of `session` as `backend`'s agent: `turn_start` is
   * sent on `activities`, and Pi's events are recorded from now on. `observe`
   * sees each event after the recorder.
   */
  constructor(
    id: string, session: AgentSession, backend: Backend, activities: Activities,
    log: (line: string) => void, pause: AbortSignal, observe?: (event: AgentSessionEvent) => void,
  ) {
    this.id = id;
    this.backend = backend;
    this.activities = activities;
    this.log = log;
    this.recorder = new TurnRecorder(id, () => new Date().toISOString(), (activity) => this.send(activity), activities.console.enabled);
    const abort = () => {
      session.clearQueue();
      void session.abort();
    };
    pause.addEventListener("abort", abort, { once: true });
    const unsubscribe = session.subscribe((event) => {
      // Pi can still be preparing a prompt or compaction when the pause arrives.
      if (pause.aborted && (event.type === "agent_start" || event.type === "compaction_start")) abort();
      this.recorder.handle(event, session.extensionRunner);
      observe?.(event);
    });
    this.recorder.start();
    const stopStreaming = activities.stream(this.recorder);
    this.unsubscribe = () => {
      stopStreaming();
      pause.removeEventListener("abort", abort);
      unsubscribe();
    };
  }

  /** Sends an activity of the turn after those before it on its line. */
  send(activity: Activity): void {
    if (!this.sent) this.activities.send(activity);
  }

  /** Stops recording Pi's events. A turn left so without `end` is not ended: the next runner ends it. */
  stopRecording(): void {
    this.unsubscribe();
  }

  /**
   * Ends the turn: recording stops, `turn_end` is sent after every activity before it, then
   * the backend is told how the turn went (it commits /memory), and
   * `afterCommit` runs. A call the backend does not take is logged.
   */
  async end(end: Omit<Without<TurnEndRequest>, "turn_id">, afterCommit?: (turnId: string) => Promise<void>): Promise<void> {
    this.stopRecording();
    this.recorder.end();
    await this.activities.sent();
    this.sent = true;
    try {
      await this.backend.turnEnd({ turn_id: this.id, ...end }, afterCommit && (() => afterCommit(this.id)));
    } catch (error) {
      this.log(`turn end of ${this.backend.agent} not sent: ${errorMessage(error)}`);
    }
  }
}

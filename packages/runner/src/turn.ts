// One turn of a Pi session as the backend records it (docs/sandbox-api.md,
// "途中経過" and "ターンの結果ときっかけ"): `turn_start`, an activity for each
// block Pi closes, `turn_end` after all of them, then the call that ends the
// turn. Her day's turns, the night's and a sub-agent's runs are each one of
// these; how each runs Pi and how its run went stay with it.

import type { AgentSession, AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { Activity, TurnEndRequest } from "@penelope/contract";
import type { Backend, Without } from "@penelope/sandbox-client";

import { TurnRecorder } from "./activities.ts";

const failure = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class Turn {
  readonly id: string;
  private readonly backend: Backend;
  private readonly log: (line: string) => void;
  private readonly recorder: TurnRecorder;
  private readonly unsubscribe: () => void;
  /** The activities handed to `send`, sent one after another. */
  private sending: Promise<void> = Promise.resolve();
  /** Set once `turn_end` and every activity before it are sent: nothing is sent after them. */
  private sent = false;

  /**
   * Starts the turn `id` of `session` as `backend`'s agent: `turn_start` is
   * sent, and Pi's events are recorded from now on. `observe` sees each event
   * after the recorder.
   */
  constructor(id: string, session: AgentSession, backend: Backend, log: (line: string) => void, observe?: (event: AgentSessionEvent) => void) {
    this.id = id;
    this.backend = backend;
    this.log = log;
    this.recorder = new TurnRecorder(id, () => new Date().toISOString(), (activity) => this.send(activity));
    this.unsubscribe = session.subscribe((event) => {
      this.recorder.handle(event);
      observe?.(event);
    });
    this.recorder.start();
  }

  /** Sends an activity of the turn after those before it. One the backend does not take is logged, not sent again. */
  send(activity: Activity): void {
    if (this.sent) return;
    this.sending = this.sending
      .then(() => this.backend.activity([activity]))
      .catch((error: unknown) => this.log(`activity of ${this.backend.agent} not sent: ${failure(error)}`));
  }

  /** Stops recording Pi's events. A turn left so is not ended: the next runner ends it. */
  stopRecording(): void {
    this.unsubscribe();
  }

  /**
   * Ends the turn: `turn_end` is sent after every activity before it, then
   * the backend is told how the turn went (it commits /memory), and
   * `afterCommit` runs. A call the backend does not take is logged.
   */
  async end(end: Omit<Without<TurnEndRequest>, "turn_id">, afterCommit?: (turnId: string) => Promise<void>): Promise<void> {
    this.stopRecording();
    this.recorder.end();
    await this.sending;
    this.sent = true;
    try {
      await this.backend.turnEnd({ turn_id: this.id, ...end }, afterCommit && (() => afterCommit(this.id)));
    } catch (error) {
      this.log(`turn end of ${this.backend.agent} not sent: ${failure(error)}`);
    }
  }
}

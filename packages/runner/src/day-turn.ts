import { AsyncLocalStorage } from "node:async_hooks";

import type { ImageContent, UserMessage } from "@earendil-works/pi-ai";
import type { AgentSession, AgentSessionEvent, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { DeliveredEvent } from "@penelope/contract";

import { AnswerReminder } from "./answer-reminder.ts";
import { RequestContexts } from "./request-context.ts";
import { ToolLoop } from "./tool-loop.ts";

type Input = DeliveredEvent[];
type Replay = { turn: DayTurn; state: "preflight" | "deferred" | "closed" };
type Submission = { turn: DayTurn; input: Input } | Replay;
const submitting = new AsyncLocalStorage<Submission>();

// Pi 1.10 runs inline input handlers after the owner's and memory's handlers.
// Keep all async input handlers in the runner's inline extensions before this one.
export const deferReplay: ExtensionFactory = (pi) => {
  pi.on("input", () => {
    const replay = submitting.getStore();
    if (replay && "state" in replay && replay.state === "preflight" && replay.turn.deferring) {
      replay.state = "deferred";
      return { action: "handled" };
    }
  });
};

export function trackDayInputs(session: AgentSession, day: () => DayTurn | undefined): void {
  const { agent } = session;
  // An input handler can submit a separate user message of its own.
  const sendUserMessage = session.sendUserMessage.bind(session);
  session.sendUserMessage = (...args) => submitting.exit(sendUserMessage, ...args);

  // Pi 1.10 awaits input extensions before calling these synchronous methods.
  // It passes the same user message to message_start, even after image resizing.
  for (const method of ["steer", "followUp"] as const) {
    const enqueue = agent[method].bind(agent);
    agent[method] = (message) => {
      const queued = submitting.getStore();
      if (queued && "input" in queued && message.role === "user") {
        if (queued.turn.deferring) return;
        queued.turn.waiting.set(message, queued.input);
      }
      enqueue(message);
    };
  }
  // Pi clones messages before dispatching context events. Attach the suffix
  // to a request-only copy while we still have the original message identity.
  const transform = agent.transformContext;
  agent.transformContext = async (messages, signal) => {
    const request = day()?.contexts.apply(messages) ?? messages;
    return transform ? transform(request, signal) : request;
  };
}

export class DayTurn {
  private readonly session: AgentSession;
  private readonly loop: ToolLoop;
  readonly seqs: number[] = [];
  readonly queued: Promise<void>[] = [];
  readonly answers = new AnswerReminder();
  readonly contexts = new RequestContexts();
  readonly waiting = new Map<UserMessage, Input>();
  private readonly pending = new Set<Input>();
  readonly additional: ToolLoop;
  private readonly initial: Input;
  private first: Input | undefined;
  private starting: Input[] = [];
  private inputsDeferred = false;

  constructor(session: AgentSession, events: Input, loop: ToolLoop, log: (line: string) => void) {
    this.session = session;
    this.loop = loop;
    this.additional = new ToolLoop(line => log(`additional ${line}`));
    this.additional.marked = true;
    this.initial = events;
    this.first = events;
    this.receive(events);
  }

  get interrupted(): boolean {
    if (this.inputsDeferred) return false;
    for (const input of this.pending) {
      if (input !== this.initial && input.some(event => event.delivery === "now")) return true;
    }
    return false;
  }

  get deferring(): boolean {
    return this.inputsDeferred || this.loop.reason !== undefined;
  }

  deferInputs(): void {
    this.inputsDeferred = true;
    this.session.clearQueue();
  }

  receive(events: Input): void {
    this.pending.add(events);
    this.seqs.push(...events.map((event) => event.seq));
  }

  async queue(input: Input, text: string, images?: ImageContent[]): Promise<void> {
    if (this.deferring) return;
    const result = await submitting.run({ turn: this, input }, () => input.some((event) => event.delivery === "now")
      ? this.session.steer(text, images)
      : this.session.followUp(text, images));
    if (result === "handled") this.pending.delete(input);
  }

  prompt(text: string, images?: ImageContent[]): Promise<void> {
    const first = this.first;
    this.first = undefined;
    const inputs = first ? [first] : [...this.waiting.values()];
    this.waiting.clear();
    const replay: Replay = { turn: this, state: "preflight" };
    const submit = () => this.session.prompt(text, {
      ...(images ? { images } : {}),
      preflightResult: (result) => {
        if (replay.state === "deferred") return;
        // Pi runs deferred agent_settled actions in this same async context.
        replay.state = "closed";
        if (result === "handled") {
          for (const input of inputs) this.pending.delete(input);
        } else if (result === "started") {
          // Pi starts the prompt's user message before draining either queue.
          this.starting = inputs;
        }
      },
    });
    return first ? submit() : submitting.run(replay, submit);
  }

  deferred(): Set<number> {
    return new Set([...this.pending].flatMap((events) => events.map(({ seq }) => seq)));
  }

  observe(event: AgentSessionEvent): void {
    if (event.type === "message_start" && event.message.role === "user") {
      const { message } = event;
      const queued = this.waiting.get(message);
      const inputs = queued ? [queued] : this.starting;
      this.waiting.delete(message);
      this.starting = [];
      if (inputs.length) this.loop.delivered();
      if (inputs.some(input => input !== this.initial)) this.additional.delivered();
      this.contexts.delivered(message, inputs);
      for (const input of inputs) {
        this.pending.delete(input);
        this.answers.delivered(input);
      }
    }
    this.answers.observe(event);
  }
}

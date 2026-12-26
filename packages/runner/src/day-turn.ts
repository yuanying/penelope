import { AsyncLocalStorage } from "node:async_hooks";

import type { ImageContent, UserMessage } from "@earendil-works/pi-ai";
import type { AgentSession, AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { DeliveredEvent } from "@penelope/contract";

import { AnswerReminder } from "./answer-reminder.ts";
import { RequestContexts } from "./request-context.ts";

type Input = DeliveredEvent[];
const queuing = new AsyncLocalStorage<Input>();

export function trackDayInputs(session: AgentSession, day: () => DayTurn | undefined): void {
  const { agent } = session;
  // An input handler can submit a separate user message of its own.
  const sendUserMessage = session.sendUserMessage.bind(session);
  session.sendUserMessage = (...args) => queuing.exit(sendUserMessage, ...args);

  // Pi 1.10 awaits input extensions before calling these synchronous methods.
  // It passes the same user message to message_start, even after image resizing.
  for (const method of ["steer", "followUp"] as const) {
    const enqueue = agent[method].bind(agent);
    agent[method] = (message) => {
      const turn = day();
      const input = queuing.getStore();
      if (turn && input && message.role === "user") {
        if (turn.sleepRequested) return;
        turn.waiting.set(message, input);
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
  readonly seqs: number[] = [];
  readonly queued: Promise<void>[] = [];
  readonly answers = new AnswerReminder();
  readonly contexts = new RequestContexts();
  readonly waiting = new Map<UserMessage, Input>();
  private readonly pending = new Set<Input>();
  private starting: Input[] = [];
  sleepRequested = false;

  constructor(session: AgentSession, events: Input) {
    this.session = session;
    this.receive(events);
  }

  requestSleep(): void {
    this.sleepRequested = true;
    this.session.clearQueue();
  }

  receive(events: Input): void {
    this.pending.add(events);
    this.seqs.push(...events.map((event) => event.seq));
  }

  async queue(input: Input, text: string, images?: ImageContent[]): Promise<void> {
    if (this.sleepRequested) return;
    const result = await queuing.run(input, () => input.some((event) => event.delivery === "now")
      ? this.session.steer(text, images)
      : this.session.followUp(text, images));
    if (result === "handled") this.pending.delete(input);
  }

  prompt(inputs: Input[], text: string, images?: ImageContent[]): Promise<void> {
    return this.session.prompt(text, {
      ...(images ? { images } : {}),
      preflightResult: (result) => {
        if (result === "handled") {
          for (const input of inputs) this.pending.delete(input);
        } else if (result === "started") {
          // Pi starts the prompt's user message before draining either queue.
          this.starting = inputs;
        }
      },
    });
  }

  takeWaiting(): Input[] {
    const inputs = [...this.waiting.values()];
    this.waiting.clear();
    return inputs;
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
      this.contexts.delivered(message, inputs);
      for (const input of inputs) {
        this.pending.delete(input);
        this.answers.delivered(input);
      }
    }
    this.answers.observe(event);
  }
}

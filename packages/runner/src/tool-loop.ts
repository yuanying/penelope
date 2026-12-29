import { isDeepStrictEqual } from "node:util";

import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { modelRef } from "@penelope/contract";

import { CLAUDE_BRIDGE_PROVIDER } from "./claude-bridge.ts";

const sends = new Set(["reply", "dm", "reply_to_agent"]);
const refuse = { sameSend: 3, sameTool: 5, sends: 21 };
const maxResponses = 200;

/** One runner turn, including any further prompts, retries and requests before folding (ADR-0153). */
export class ToolLoop {
  private readonly log: (line: string) => void;
  private responses = 0;
  private sent = 0;
  private last: { name: string; args: unknown; count: number } | undefined;
  marked: boolean | undefined;
  reason: string | undefined;

  constructor(log: (line: string) => void) {
    this.log = log;
  }

  delivered(): void {
    this.sent = 0;
    this.last = undefined;
  }

  get lastToolResponse(): boolean {
    return this.marked === true && this.responses === maxResponses - 1;
  }

  response(): void {
    // A virtual route can fail before we know which model will answer.
    this.responses++;
    if (this.marked && this.responses >= maxResponses && !this.reason) {
      this.reason = `Tool loop: ${this.responses} responses.`;
      this.log(`tool loop: ended at ${this.responses} responses`);
    }
  }

  check(name: string, args: unknown): string | undefined {
    if (this.reason) return this.reason;
    if (this.last?.name === name && isDeepStrictEqual(this.last.args, args)) {
      this.last.count++;
    } else {
      // Pi's tool_call handlers can change the validated arguments in place.
      this.last = { name, args: structuredClone(args), count: 1 };
    }
    const send = sends.has(name);
    const limit = send ? refuse.sameSend : refuse.sameTool;
    const count = this.last.count;
    if (send) this.sent++;
    if (count > limit || (send && this.sent > refuse.sends)) {
      const reached = count > limit
        ? `${count} identical ${send ? "sends" : "tool calls"} in a row`
        : `${this.sent} sends`;
      this.reason = `Tool loop: ${reached}.`;
      this.log(`tool loop: ended on ${name} at ${reached}`);
      return this.reason;
    }
    if (send && this.sent === refuse.sends) {
      this.log(`tool loop: refused ${name} at ${this.sent} sends`);
      return `${this.sent} sends. Another send will end this turn.`;
    }
    if (count === limit) {
      this.log(`tool loop: refused ${name} at ${count} identical calls`);
      return `${count} identical ${send ? "sends" : "tool calls"} in a row. Repeating this call will end this turn.`;
    }
    return undefined;
  }
}

/** Pi retains these agent hooks across session.reload(). Nested calls from codemode take a separate path. */
export function guardToolLoops(session: AgentSession, models: ReadonlySet<string>, current: () => ToolLoop | undefined): void {
  // Unlike sendUserMessage, a custom message from agent_settled bypasses input
  // and can start a fresh run inside the prompt that just stopped.
  const sendCustomMessage = session.sendCustomMessage.bind(session);
  session.sendCustomMessage = (message, options) => {
    if (options?.triggerTurn && options.deliverAs !== "nextTurn" && current()?.reason) return Promise.resolve();
    return sendCustomMessage(message, options);
  };
  const { agent } = session;
  const { prepareRequest, beforeToolCall, finishTurn } = agent;
  agent.prepareRequest = async (request, signal) => {
    const update = await prepareRequest?.(request, signal);
    const loop = current();
    if (loop && loop.marked === undefined) {
      const model = update?.model ?? request.model;
      loop.marked = model.provider !== CLAUDE_BRIDGE_PROVIDER && models.has(modelRef(model));
    }
    return update ?? undefined;
  };
  session.subscribe((event) => {
    const loop = current();
    if (!loop) return;
    if (event.type === "message_end" && event.message.role === "assistant") loop.response();
    // Pi emits turn_end after all results, even for request failures that bypass finishTurn.
    // Abort the session run too, or it can retry or drain its queue. abort waits for this run.
    if (event.type === "turn_end" && loop.reason) void session.abort();
  });
  agent.beforeToolCall = async (context, signal) => {
    const loop = current();
    const reason = loop?.marked && loop.check(context.toolCall.name, context.args);
    if (reason) return { block: true, reason: `Not executed: ${reason}` };
    return beforeToolCall?.(context, signal);
  };
  agent.finishTurn = async (turn, signal) => {
    const decision = await finishTurn?.(turn, signal);
    return current()?.reason ? { action: "end" } : decision ?? undefined;
  };
}

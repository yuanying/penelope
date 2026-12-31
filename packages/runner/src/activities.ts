// Pi's events of one turn as the activities the backend records (docs/sandbox-api.md,
// "途中経過"): one per closed block, never token by token.

import type { ToolCall } from "@earendil-works/pi-ai";
import type { AgentSession, AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { CONSOLE_PARTIAL_BLOCKS, type Activity, type PartialsRequest } from "@penelope/contract";

/** How much of a tool's output is sent. The rest is counted, not sent. */
export const OUTPUT_LIMIT = 16_000;

type Part = { type: string; text?: string; mimeType?: string };

/** The text of a tool's result. A part that is not text is named by its type; long output is cut. */
export function toolOutput(result: unknown): string {
  let text: string;
  if (typeof result === "string") {
    text = result;
  } else if (typeof result === "object" && result !== null && Array.isArray((result as { content?: unknown }).content)) {
    text = ((result as { content: Part[] }).content)
      .map((part) => (part.type === "text" ? (part.text ?? "") : `[${part.mimeType ?? part.type}]`))
      .join("\n");
  } else {
    text = "";
  }
  if (text.length <= OUTPUT_LIMIT) return text;
  return `${text.slice(0, OUTPUT_LIMIT)}\n[${text.length - OUTPUT_LIMIT} more characters]`;
}

type PartialBlock = PartialsRequest["parts"][number];
type PendingBlock = { kind: "tool_call"; at: string; call: ToolCall } | Extract<Activity, { kind: "thinking" | "message" }>;

export class TurnRecorder {
  private readonly open?: Map<number, PartialBlock>;
  private nextBlock = 0;
  // A message_end handler can replace calls. Keep their close times and the blocks that follow them in order.
  private pending?: PendingBlock[];
  readonly turnId: string;
  private readonly now: () => string;
  private readonly send: (activity: Activity) => void;

  constructor(turnId: string, now: () => string, send: (activity: Activity) => void, consoleEnabled = false) {
    if (consoleEnabled) this.open = new Map();
    this.turnId = turnId;
    this.now = now;
    this.send = send;
  }

  start(): void {
    this.send({ kind: "turn_start", at: this.now(), turn_id: this.turnId });
  }

  end(): void {
    this.send({ kind: "turn_end", at: this.now(), turn_id: this.turnId });
  }

  takeParts(): PartialBlock[] {
    const parts: PartialBlock[] = [];
    for (const part of this.open?.values() ?? []) {
      if (!part.text) continue;
      parts.push({ ...part });
      part.text = "";
      part.n++;
    }
    return parts;
  }

  private sendCall(call: ToolCall, at: string): void {
    this.send({ at, turn_id: this.turnId, kind: "tool_call", call_id: call.id, name: call.name, arguments: call.arguments });
  }

  handle(event: AgentSessionEvent, extensions?: Pick<AgentSession["extensionRunner"], "hasHandlers">): void {
    const base = { at: this.now(), turn_id: this.turnId };
    if (event.type === "message_start" && event.message.role === "assistant") {
      this.pending = extensions?.hasHandlers("message_end") ? [] : undefined;
    } else if (event.type === "message_update") {
      const block = event.assistantMessageEvent;
      if (block.type === "thinking_start" || block.type === "text_start" || block.type === "toolcall_start") {
        if (!this.open) return;
        const index = this.nextBlock++;
        if (index < CONSOLE_PARTIAL_BLOCKS && block.type !== "toolcall_start") this.open.set(block.contentIndex, {
          turn_id: this.turnId, block: index, n: 0, kind: block.type === "thinking_start" ? "thinking" : "message", text: "",
        });
      } else if (block.type === "thinking_delta" || block.type === "text_delta") {
        const part = this.open?.get(block.contentIndex);
        if (part) part.text += block.delta;
      } else if (block.type === "thinking_end" || block.type === "text_end") {
        const part = this.open?.get(block.contentIndex);
        this.open?.delete(block.contentIndex);
        if (!block.content.trim()) return;
        const activity = {
          ...base, kind: block.type === "thinking_end" ? "thinking" : "message", text: block.content,
          ...(part && { block: part.block }),
        } satisfies Activity;
        if (this.pending?.length) this.pending.push(activity);
        else this.send(activity);
      } else if (block.type === "toolcall_end") {
        if (this.pending) this.pending.push({ kind: "tool_call", at: base.at, call: block.toolCall });
        else this.sendCall(block.toolCall, base.at);
      }
    } else if (event.type === "message_end" && event.message.role === "assistant" && this.pending) {
      const { content, stopReason } = event.message;
      const failed = stopReason === "error" || stopReason === "aborted";
      const calls = new Map<string, ToolCall>();
      if (!failed) {
        for (const part of content) if (part.type === "toolCall") calls.set(part.id, part);
      }
      for (const block of this.pending) {
        if (block.kind === "tool_call") {
          const call = failed ? block.call : calls.get(block.call.id);
          if (call) this.sendCall(call, block.at);
          calls.delete(block.call.id);
        } else {
          this.send(block);
        }
      }
      for (const call of calls.values()) this.sendCall(call, base.at);
      this.pending = undefined;
    } else if (event.type === "tool_execution_end") {
      this.send({ ...base, kind: "tool_result", call_id: event.toolCallId, is_error: event.isError, output: toolOutput(event.result) });
    }
  }
}

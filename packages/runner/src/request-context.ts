import type { UserMessage } from "@earendil-works/pi-ai";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { type DeliveredEvent, jsonTimesIn } from "@penelope/contract";

function externalContext(events: readonly DeliveredEvent[]): string | undefined {
  let latest: DeliveredEvent | undefined;
  for (const event of events) {
    if (event.request_context !== undefined && (!latest || event.seq > latest.seq)) latest = event;
  }
  if (!latest) return undefined;
  const { seq, source, stream, request_context } = latest;
  const line = JSON.stringify({ seq, source, stream, request_context: jsonTimesIn()(request_context) })
    .replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
  return `\n\n<external_context>\n${line}\n</external_context>`;
}

function inputText({ content }: UserMessage): string | undefined {
  return typeof content === "string" ? content : content.find((part) => part.type === "text")?.text;
}

type PendingInput = { lastSeq: number; suffix: string | undefined };

export class RequestContexts {
  private readonly pending = new Map<string, PendingInput>();
  current: { text: string; suffix: string } | undefined;

  input(block: string, events: readonly DeliveredEvent[]): void {
    const lastSeq = events.reduce((max, event) => Math.max(max, event.seq), 0);
    this.pending.set(block, { lastSeq, suffix: externalContext(events) });
  }

  delivered(message: UserMessage): void {
    this.current = undefined;
    const text = inputText(message);
    if (!text) return;
    let latest: PendingInput | undefined;
    // Pi's two queues can put a newer steer before an older follow-up.
    for (const block of text.split("\n\n")) {
      const input = this.pending.get(block);
      if (!input) continue;
      this.pending.delete(block);
      if (!latest || input.lastSeq > latest.lastSeq) latest = input;
    }
    if (latest?.suffix) this.current = { text, suffix: latest.suffix };
  }
}

export function requestContextExtension(turn: () => RequestContexts | undefined): ExtensionFactory {
  return (pi) => {
    pi.on("message_start", ({ message }) => {
      if (message.role === "user") turn()?.delivered(message);
    });
    pi.on("context", ({ messages }) => {
      const current = turn()?.current;
      if (!current) return;
      const input = messages.findLast((message) => message.role === "user");
      if (!input || inputText(input) !== current.text) return;
      const content = typeof input.content === "string"
        ? input.content + current.suffix
        : [...input.content, { type: "text" as const, text: current.suffix }];
      return { messages: messages.map((message) => message === input ? { ...input, content } : message) };
    });
  };
}

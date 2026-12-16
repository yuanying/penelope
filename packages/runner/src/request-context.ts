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

/** One day turn. A queued steer can overtake a follow-up, so only Pi's message order counts. */
export class RequestContexts {
  private readonly pending = new Map<string, string | undefined>();
  current: { text: string; suffix: string } | undefined;

  input(block: string, events: readonly DeliveredEvent[]): void {
    this.pending.set(block, externalContext(events));
  }

  delivered(message: UserMessage): void {
    const text = inputText(message);
    if (!text) return;
    // Joined inputs, runner notes and image hints are separated by blank lines.
    for (const block of text.split("\n\n")) {
      const suffix = this.pending.get(block);
      if (this.pending.delete(block)) this.current = suffix ? { text, suffix } : undefined;
    }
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

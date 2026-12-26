import type { UserMessage } from "@earendil-works/pi-ai";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { type DeliveredEvent, jsonTimesIn } from "@penelope/contract";

function surroundings(events: readonly DeliveredEvent[]): string | undefined {
  let latest: DeliveredEvent | undefined;
  for (const event of events) {
    if (event.request_context !== undefined && (!latest || event.seq > latest.seq)) latest = event;
  }
  if (!latest) return undefined;
  const { source, stream, request_context } = latest;
  const line = JSON.stringify({ source, stream, now: jsonTimesIn()(request_context) })
    .replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
  return `\n\n<surroundings>\n${line}\n</surroundings>`;
}

export class RequestContexts {
  private current: { message: UserMessage; suffix: string } | undefined;

  delivered(message: UserMessage, inputs: readonly DeliveredEvent[][]): void {
    // Pi's two queues can put a newer steer before an older follow-up.
    let latest: DeliveredEvent[] = [];
    let lastSeq = 0;
    for (const input of inputs) {
      for (const event of input) {
        if (event.seq > lastSeq) {
          latest = input;
          lastSeq = event.seq;
        }
      }
    }
    const suffix = surroundings(latest);
    this.current = suffix ? { message, suffix } : undefined;
  }

  apply(messages: AgentSession["messages"]): AgentSession["messages"] {
    if (!this.current) return messages;
    const { message: input, suffix } = this.current;
    const content = typeof input.content === "string"
      ? input.content + suffix
      : [...input.content, { type: "text" as const, text: suffix }];
    return messages.map((message) => message === input ? { ...input, content } : message);
  }
}

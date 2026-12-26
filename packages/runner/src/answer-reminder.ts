// ADR-0060: an answer route is a hint. Observe attempts without executing the
// route, interpreting shell syntax, or checking the result or destination.
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { AnswerVia, DeliveredEvent } from "@penelope/contract";

export const ANSWER_REMINDER = "penelope.answer_reminder";

type Target = Pick<DeliveredEvent, "seq" | "source"> & { answer_via: AnswerVia };
type Attempt = { name: string; command?: string };

function matches(attempt: Attempt, route: AnswerVia): boolean {
  if (route.tool !== undefined) return attempt.name === route.tool;
  if (attempt.command === undefined) return false;
  // Match command words even after a pipe or another shell separator. Err
  // toward counting an attempt (e.g. in a comment), not prompting a resend.
  const prefix = route.command.trim().split(/\s+/)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^\\S\\n]+");
  return new RegExp(`(?:^|[\\s|&;()])${prefix}(?=$|[\\s|&;()<>])`).test(attempt.command);
}

export class AnswerReminder {
  private readonly targets: Target[] = [];
  private readonly attempts: Attempt[] = [];
  private finalText = false;

  delivered(events: readonly DeliveredEvent[]): void {
    for (const { seq, source, answer_via } of events) {
      if (answer_via) this.targets.push({ seq, source, answer_via });
    }
  }

  observe(event: AgentSessionEvent): void {
    if (event.type === "message_end" && event.message.role === "assistant") {
      this.finalText = event.message.content.some((part) => part.type === "text" && part.text.trim() !== "");
    } else if (event.type === "tool_execution_start") {
      const name = event.toolName;
      const args = event.args as { command?: unknown } | null;
      const command = (name === "bash" || name === "job_start") && typeof args?.command === "string" ? args.command : undefined;
      this.attempts.push({ name, ...(command === undefined ? {} : { command }) });
    }
  }

  notice(): string | undefined {
    if (this.targets.length === 0 || !this.finalText || this.attempted()) return undefined;
    return `Runner note: No send attempt was seen via the answer_via routes for these events: ${JSON.stringify(this.events())}. In this continuation, you can send a reply via the indicated route or finish without sending.`;
  }

  private events(): { seq: number; source: string }[] {
    return this.targets.map(({ seq, source }) => ({ seq, source }));
  }

  private attempted(attempts = this.attempts): boolean {
    return this.targets.some(({ answer_via }) => attempts.some((attempt) => matches(attempt, answer_via)));
  }

  get toolCalls(): number { return this.attempts.length; }

  result(since: number, result: "done" | "failed" | "stopped"): string {
    const attempts = this.attempts.slice(since);
    return `answer reminder: ${JSON.stringify({ events: this.events(), attempted: this.attempted(attempts), tool_calls: attempts.length, result })}`;
  }
}

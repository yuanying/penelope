import { randomUUID } from "node:crypto";

import type { HouseAgentStatus, HouseSleepAccepted, HouseSleepDelivery, HouseWakeAccepted, HouseWakeDelivery } from "@penelope/contract";

import type { Agent } from "./config.ts";

const REQUEST_TTL_MS = 30_000;
type Request = HouseSleepDelivery | HouseWakeDelivery;

// Sleep and wake require opposite states. A sync that changes state clears the old request only after commit.
export class SleepRequests {
  private readonly queued = new Map<string, Request>();

  request(kind: "wake", agent: Agent, wakeMs: number, now: number): HouseWakeAccepted;
  request(kind: "sleep", agent: Agent, wakeMs: number, now: number): HouseSleepAccepted | undefined;
  request(kind: Request["kind"], agent: Agent, wakeMs: number, now: number): HouseSleepAccepted | undefined {
    const wake_at = new Date(wakeMs).toISOString();
    const queued = this.queued.get(agent.subject);
    if (queued?.kind === kind && Date.parse(queued.expires_at) > now) {
      if (queued.wake_at === wake_at) return { expires_at: queued.expires_at };
      if (kind === "sleep") return;
    }
    const expires_at = new Date(Math.min(now + REQUEST_TTL_MS, wakeMs)).toISOString();
    this.queued.set(agent.subject, { kind, id: randomUUID(), wake_at, expires_at });
    return { expires_at };
  }

  pending(agent: Agent, { sleep }: HouseAgentStatus, ack: readonly string[], now: number): Request | undefined {
    const queued = this.queued.get(agent.subject);
    if (!queued || ack.includes(queued.id) || Date.parse(queued.expires_at) <= now) return;
    if (queued.kind === "sleep") return sleep.state === "awake" ? queued : undefined;
    if (sleep.state === "asleep" && Date.parse(sleep.wake_at) === Date.parse(queued.wake_at)) return queued;
  }

  /** With ack, only a request it names. */
  forget(agent: Agent, ack?: readonly string[]): void {
    const queued = this.queued.get(agent.subject);
    if (queued && (!ack || ack.includes(queued.id))) this.queued.delete(agent.subject);
  }
}

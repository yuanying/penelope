import { randomUUID } from "node:crypto";

import type { HouseAgentStatus, HouseWakeAccepted, HouseWakeDelivery } from "@penelope/contract";

import type { Agent } from "./config.ts";

const WAKE_TTL_MS = 30_000;

/**
 * The owners' wake requests. They live in memory, outside the database's transactions, so a sync decides on a wake
 * before it writes and forgets it only once the sync has succeeded.
 */
export class Wakes {
  private readonly queued = new Map<string, HouseWakeDelivery>();

  request(agent: Agent, wakeMs: number, now: number): HouseWakeAccepted {
    const wake_at = new Date(wakeMs).toISOString();
    const queued = this.queued.get(agent.subject);
    if (queued?.wake_at === wake_at && Date.parse(queued.expires_at) > now) return { expires_at: queued.expires_at };
    const expires_at = new Date(Math.min(now + WAKE_TTL_MS, wakeMs)).toISOString();
    this.queued.set(agent.subject, { kind: "wake", id: randomUUID(), wake_at, expires_at });
    return { expires_at };
  }

  pending(agent: Agent, { sleep }: HouseAgentStatus, ack: readonly string[], now: number): HouseWakeDelivery | undefined {
    const queued = this.queued.get(agent.subject);
    if (!queued || ack.includes(queued.id) || Date.parse(queued.expires_at) <= now) return;
    if (sleep.state === "asleep" && Date.parse(sleep.wake_at) === Date.parse(queued.wake_at)) return queued;
  }

  forget(agent: Agent): void {
    this.queued.delete(agent.subject);
  }
}

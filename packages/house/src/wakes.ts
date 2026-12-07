import { randomUUID } from "node:crypto";

import type { HouseAgentStatus, HouseWakeAccepted, HouseWakeDelivery } from "@penelope/contract";

import type { Agent } from "./config.ts";
import type { DeliveryQueue } from "./deliveries.ts";

const WAKE_TTL_MS = 30_000;

/** The owners' wake requests, kept in memory: a request is gone once it is acknowledged, expires or stops matching the agent's sleep. */
export class Wakes implements DeliveryQueue<HouseWakeDelivery> {
  private readonly queued = new Map<string, HouseWakeDelivery>();

  request(agent: Agent, wakeMs: number, now: number): HouseWakeAccepted {
    const wake_at = new Date(wakeMs).toISOString();
    const queued = this.queued.get(agent.subject);
    if (queued?.wake_at === wake_at && Date.parse(queued.expires_at) > now) return { expires_at: queued.expires_at };
    const expires_at = new Date(Math.min(now + WAKE_TTL_MS, wakeMs)).toISOString();
    this.queued.set(agent.subject, { id: randomUUID(), wake_at, expires_at });
    return { expires_at };
  }

  acknowledge(agent: Agent, ids: readonly string[]): [] {
    const queued = this.queued.get(agent.subject);
    if (queued && ids.includes(queued.id)) this.queued.delete(agent.subject);
    return [];
  }

  pending(agent: Agent, { sleep }: HouseAgentStatus, now: number, limit: number): HouseWakeDelivery[] {
    const queued = this.queued.get(agent.subject);
    if (!queued || Date.parse(queued.expires_at) <= now || sleep.state !== "asleep" || Date.parse(sleep.wake_at) !== Date.parse(queued.wake_at)) {
      this.queued.delete(agent.subject);
      return [];
    }
    return limit > 0 ? [queued] : [];
  }
}

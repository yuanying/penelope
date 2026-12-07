import type { HouseAgentStatus, HousePersonDirectEvent } from "@penelope/contract";

import type { Agent } from "./config.ts";

/** One kind of delivery the house keeps for an agent until the agent acknowledges it. */
export interface DeliveryQueue<T> {
  /** Removes the agent's deliveries named in ids. Returns the owner's direct messages that this made delivered. */
  acknowledge(agent: Agent, ids: readonly string[], now: number): HousePersonDirectEvent[];
  /** At most limit of the agent's deliveries, in the order they are to be handled. */
  pending(agent: Agent, status: HouseAgentStatus, now: number, limit: number): T[];
}

type Queues<T extends unknown[]> = { readonly [K in keyof T]: DeliveryQueue<T[K]> };

/**
 * Applies a sync's acknowledgements to every queue, then shares the sync's window among the queues in order: each gets
 * what the ones before it left.
 */
export function syncDeliveries<T extends unknown[]>(queues: Queues<T>, agent: Agent, status: HouseAgentStatus,
  ack: readonly string[], now: number, limit: number): { delivered: HousePersonDirectEvent[]; pending: { [K in keyof T]: T[K][] } } {
  const delivered = queues.flatMap((queue) => queue.acknowledge(agent, ack, now));
  let left = limit;
  const pending = queues.map((queue) => {
    const items = queue.pending(agent, status, now, left);
    left -= items.length;
    return items;
  }) as { [K in keyof T]: T[K][] };
  return { delivered, pending };
}

import type { HouseAgentStatus, HouseDelivery } from "@penelope/contract";

import type { ApprovalNotice } from "./approvals.ts";
import type { Agent } from "./config.ts";
import type { RecordedDirectEvent } from "./house.ts";

export type DeliveryUpdate = RecordedDirectEvent | ApprovalNotice;

/** One kind of delivery the house keeps for an agent until the agent acknowledges it. */
export interface DeliveryQueue<T extends HouseDelivery> {
  /** Removes the agent's deliveries named in ids. Returns changes for the owner. */
  acknowledge?(agent: Agent, ids: readonly string[], now: number): DeliveryUpdate[];
  /** At most limit of the agent's deliveries, in the order they are to be handled. */
  pending(agent: Agent, status: HouseAgentStatus, now: number, limit: number): T[];
}

/**
 * Applies a sync's acknowledgements to every queue, then fills the sync's window from the queues in order: each gets
 * what the ones before it left.
 */
export function syncDeliveries(queues: readonly DeliveryQueue<HouseDelivery>[], agent: Agent, status: HouseAgentStatus,
  ack: readonly string[], now: number, limit: number): { delivered: DeliveryUpdate[]; pending: HouseDelivery[] } {
  const delivered = queues.flatMap((queue) => queue.acknowledge?.(agent, ack, now) ?? []);
  const pending: HouseDelivery[] = [];
  for (const queue of queues) pending.push(...queue.pending(agent, status, now, limit - pending.length));
  return { delivered, pending };
}

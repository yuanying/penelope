import { isDeepStrictEqual } from "node:util";

import type { HouseAccessDetail, HouseApprovals } from "@penelope/contract";
import type { AccessApproval } from "@penelope/contract/access";

import type { ApprovalIdentity, ApprovalNotice, NewApproval } from "./approvals.ts";
import type { Agent, Person } from "./config.ts";

type Copy = ApprovalIdentity & {
  items: AccessApproval[];
  staleAt: number;
  nextChange: number;
  notified: Set<string>;
};

function nextChange(items: AccessApproval[], staleAt: number, now: number): number {
  if (now >= staleAt) return Infinity;
  let next = staleAt;
  for (const item of items) {
    if (item.status !== "pending") continue;
    const deadline = Date.parse(item.expires_at);
    if (deadline > now && deadline < next) next = deadline;
  }
  return next;
}

function visible(item: AccessApproval, now: number): boolean {
  return item.status !== "pending" || Date.parse(item.expires_at) > now;
}

function detail(agent_id: string, item: AccessApproval): HouseAccessDetail {
  return { ...item, agent_id, request_id: item.id, id: `access.${agent_id}.${item.id}` };
}

export class AccessCopies {
  private readonly copies = new Map<string, Copy>();
  private readonly current: (identity: ApprovalIdentity) => boolean;

  constructor(current: (identity: ApprovalIdentity) => boolean) {
    this.current = current;
  }

  replace(agent: Agent, items: AccessApproval[] | null, now: number) {
    const arrivals: NewApproval[] = [];
    const owner = agent.owner;
    const agent_id = agent.actor.id;
    if (!owner) return { changed: false, arrivals };
    const identity = { agent: agent.subject, agent_id, owner: owner.subject };
    if (!this.current(identity)) return { changed: false, arrivals };
    const previous = this.copies.get(agent.subject);
    if (items === null) return { changed: this.copies.delete(agent.subject), arrivals };

    const notified = new Set<string>();
    for (const item of items) {
      if (previous?.notified.has(item.id)) notified.add(item.id);
      else if (item.status === "pending" && visible(item, now)) {
        notified.add(item.id);
        arrivals.push({ owner, id: item.id, agent: agent.actor.name, source: "期限付きの許可", expires_at: item.expires_at });
      }
    }
    const staleAt = now + 30_000;
    const changed = !previous || previous.staleAt <= now || previous.nextChange <= now || !isDeepStrictEqual(previous.items, items);
    this.copies.set(agent.subject, {
      ...identity, items, notified, staleAt, nextChange: nextChange(items, staleAt, now),
    });
    return { changed, arrivals };
  }

  expire(now: number): ApprovalNotice[] {
    const notices: ApprovalNotice[] = [];
    for (const copy of this.copies.values()) {
      if (now < copy.nextChange) continue;
      copy.nextChange = nextChange(copy.items, copy.staleAt, now);
      if (this.current(copy)) notices.push({ kind: "approvals", owner: copy.owner });
    }
    return notices;
  }

  private *owned(person: Person) {
    for (const copy of this.copies.values()) {
      if (copy.owner === person.subject && this.current(copy)) yield copy;
    }
  }

  list(person: Person, now: number): HouseApprovals["access"] {
    const result: HouseApprovals["access"] = { pending: [], history: [], unavailable: [] };
    for (const copy of this.owned(person)) {
      if (now >= copy.staleAt) {
        result.unavailable.push(copy.agent_id);
        continue;
      }
      for (const item of copy.items) {
        if (!visible(item, now)) continue;
        const { fields, ...row } = detail(copy.agent_id, item);
        (item.status === "pending" ? result.pending : result.history).push(row);
      }
    }
    return result;
  }

  get(person: Person, id: string, now: number): HouseAccessDetail | undefined {
    for (const copy of this.owned(person)) {
      if (now >= copy.staleAt) continue;
      for (const item of copy.items) {
        const row = detail(copy.agent_id, item);
        if (row.id === id && visible(item, now)) return row;
      }
    }
  }
}

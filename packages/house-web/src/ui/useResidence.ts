import { useEffect, useState } from "react";
import type { HousePersonView } from "@penelope/contract";

import type { ResidenceAction } from "../model/dm.ts";
import { directWith, type Session } from "../model/session.ts";

// The return hold covers clock skew as well as the pause request (docs/house/agents.md, 停止要求).
const CLOCK_SKEW_MS = 5_000;

type Request = {
  sending?: ResidenceAction;
  accepted?: { paused: boolean; until: number };
  returnAfter?: number;
};

// A 202 only acknowledges the request. Follow the house's status even while
// another conversation is open. Resuming does not shorten the stop deadline.
export function useResidence(session: Session, house: HousePersonView) {
  const [requests, setRequests] = useState<ReadonlyMap<string, Request>>(new Map());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const reconcile = () => {
      const now = Date.now();
      let deadline = Infinity;
      const next = new Map(requests);
      let changed = false;
      for (const [id, request] of requests) {
        if (request.sending) continue;
        const { accepted, returnAfter } = request;
        const contact = directWith(house, id);
        const waiting = accepted && accepted.until > now && contact && contact.paused !== accepted.paused;
        const guarded = returnAfter && returnAfter > now;
        if (waiting) deadline = Math.min(deadline, accepted.until);
        if (guarded) deadline = Math.min(deadline, returnAfter);
        if ((accepted && !waiting) || (returnAfter && !guarded)) {
          changed = true;
          if (waiting) next.set(id, { accepted });
          else if (guarded) next.set(id, { returnAfter });
          else next.delete(id);
        }
      }
      if (changed) setRequests(next);
      else if (Number.isFinite(deadline)) timer = setTimeout(reconcile, deadline - now);
    };
    reconcile();
    return () => clearTimeout(timer);
  }, [requests, house]);

  const change = async (id: string, action: ResidenceAction) => {
    const current = requests.get(id);
    if (current?.sending || current?.accepted) return;
    setRequests((all) => new Map(all).set(id, { ...current, sending: action }));
    let next = current;
    try {
      const result = await session.changeResidence(id, action);
      if (result) {
        const until = Date.parse(result.expires_at);
        next = { ...current, accepted: { paused: action === "stop", until } };
        if (action === "stop") next.returnAfter = Math.max(current?.returnAfter ?? 0, until + CLOCK_SKEW_MS);
      }
    } finally {
      setRequests((all) => {
        const updated = new Map(all);
        if (next) updated.set(id, next);
        else updated.delete(id);
        return updated;
      });
    }
  };
  return { change, requests };
}

export type Residence = ReturnType<typeof useResidence>;

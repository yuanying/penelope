import { useEffect, useRef, useState } from "react";
import type { HousePersonView } from "@penelope/contract";

import type { ResidenceAction } from "../model/dm.ts";
import { directWith, type Session } from "../model/session.ts";

// The return hold covers clock skew as well as the pause request (docs/house/agents.md, 停止要求).
const CLOCK_SKEW_MS = 5_000;

type Request = {
  sending?: ResidenceAction;
  accepted?: { paused: boolean; until: number };
  returnAfter?: number;
  unconfirmed?: "stop" | "resume";
};

// A 202 only acknowledges the request. Follow the house's status even while
// another conversation is open. Resuming does not shorten the stop deadline.
export function useResidence(session: Session, house: HousePersonView) {
  const sending = useRef(new Set<string>());
  const [requests, setRequests] = useState<ReadonlyMap<string, Request>>(new Map());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const reconcile = () => {
      const now = Date.now();
      let deadline = Infinity;
      const next = new Map(requests);
      let changed = false;
      for (const [id, request] of requests) {
        const contact = directWith(house, id);
        const entry = { ...request };
        if (entry.returnAfter) {
          if (entry.returnAfter > now) deadline = Math.min(deadline, entry.returnAfter);
          else delete entry.returnAfter;
        }
        if (entry.accepted) {
          const { paused, until } = entry.accepted;
          if (!contact || contact.paused === paused) delete entry.accepted;
          else if (until > now) deadline = Math.min(deadline, until);
          else {
            entry.unconfirmed = paused ? "stop" : "resume";
            delete entry.accepted;
          }
        }
        if (entry.unconfirmed && (!contact || contact.resident || contact.paused === (entry.unconfirmed === "stop"))) {
          delete entry.unconfirmed;
        }
        if (entry.accepted === request.accepted && entry.returnAfter === request.returnAfter && entry.unconfirmed === request.unconfirmed) continue;
        changed = true;
        if (entry.sending || entry.accepted || entry.returnAfter || entry.unconfirmed) next.set(id, entry);
        else next.delete(id);
      }
      // A request started during a timer tick is reconciled on the next render.
      if (changed) setRequests((latest) => latest === requests ? next : latest);
      else if (Number.isFinite(deadline)) timer = setTimeout(reconcile, deadline - now);
    };
    reconcile();
    return () => clearTimeout(timer);
  }, [requests, house]);

  const change = async (id: string, action: ResidenceAction) => {
    const current = requests.get(id);
    if (sending.current.has(id) || current?.sending || current?.accepted) return;
    sending.current.add(id);
    setRequests((all) => {
      const entry = { ...all.get(id), sending: action };
      delete entry.unconfirmed;
      return new Map(all).set(id, entry);
    });
    try {
      const result = await session.changeResidence(id, action);
      if (result) {
        const until = Date.parse(result.expires_at);
        setRequests((all) => {
          const entry = { ...all.get(id), accepted: { paused: action === "stop", until } };
          if (action === "stop") entry.returnAfter = Math.max(entry.returnAfter ?? 0, until + CLOCK_SKEW_MS);
          return new Map(all).set(id, entry);
        });
      }
    } finally {
      sending.current.delete(id);
      setRequests((all) => {
        const updated = new Map(all);
        const entry = { ...all.get(id) };
        delete entry.sending;
        if (entry.accepted || entry.returnAfter || entry.unconfirmed) updated.set(id, entry);
        else updated.delete(id);
        return updated;
      });
    }
  };
  return { change, requests };
}

export type Residence = ReturnType<typeof useResidence>;

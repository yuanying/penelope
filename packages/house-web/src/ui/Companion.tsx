import { Button } from "@astryxdesign/core/Button";
import { useId, useState } from "react";

import type { HouseDirectAvailability, HousePersonView } from "@penelope/contract";

import type { CompanionChange, Session } from "../model/session.ts";
import { TogetherIcon } from "./icons.tsx";
import { PlaceLine } from "./Location.tsx";
import { words } from "./words.ts";

type Action = "pending" | { house: HousePersonView | undefined; failure: Exclude<CompanionChange, "done"> };

export function useCompanionActions(session: Session) {
  const [changes, setChanges] = useState<ReadonlyMap<string, Action>>(new Map());
  return {
    changes,
    change: async (id: string, together: boolean) => {
      if (changes.get(id) === "pending") return;
      setChanges((current) => new Map(current).set(id, "pending"));
      const result = await session.setCompanion(id, together);
      const house = session.getSnapshot().house;
      setChanges((current) => {
        const next = new Map(current);
        if (result === "done") next.delete(id);
        else next.set(id, { house, failure: result });
        return next;
      });
    },
  };
}

export function Companion({ house, availability, name, actions, direct = false }: {
  house: HousePersonView;
  availability: HouseDirectAvailability;
  name: string;
  actions: ReturnType<typeof useCompanionActions>;
  direct?: boolean;
}) {
  const reason = useId();
  const together = availability.outing === true;
  const { agent_id } = availability;
  if (direct && !together && (
    !house.away.some(({ kind, id }) => kind === "person" && id === house.you.id) ||
    !house.away.some(({ kind, id }) => kind === "agent" && id === agent_id)
  )) return null;
  const findRoom = (kind: "person" | "agent", id: string) => house.rooms.find(({ occupants }) => occupants.some((one) => one.kind === kind && one.id === id))?.name;
  const yourRoom = findRoom("person", house.you.id);
  const agentRoom = findRoom("agent", agent_id);
  const blocked = together ? undefined
    : yourRoom !== undefined ? words.youInRoom(yourRoom)
    : agentRoom !== undefined ? words.agentInRoom(name, agentRoom)
    : availability.send === "deployment-unsupported" ? words.togetherUnsupported
    : availability.send === "in-room" ? words.togetherNotAway
    : undefined;
  const change = actions.changes.get(agent_id);
  const refused = change !== "pending" && change?.house === house ? change.failure : undefined;
  const failure = refused === "deployment-unsupported" && !together ? words.togetherUnsupported
    : refused === "not-away" && !together ? words.togetherNotAway
    : refused === "failed" ? words.togetherFailed
    : undefined;
  const location = house.location_sharing?.outing?.location;
  return (
    <div className={`${direct ? "direct-together" : "together"}${together ? " together-on" : ""}`}>
      {together ? (
        <div className="together-context">
          <p className="together-title"><TogetherIcon width={16} height={16} />{words.togetherWith(house.you.name)}</p>
          {location ? <PlaceLine location={location} /> : null}
        </div>
      ) : null}
      <Button
        label={together ? words.untogether : words.goTogether}
        aria-label={together ? words.untogetherOf(name) : undefined}
        icon={together ? undefined : <TogetherIcon width={16} height={16} />}
        variant="secondary"
        size={direct ? "sm" : "md"}
        isDisabled={blocked !== undefined}
        isLoading={change === "pending"}
        aria-describedby={!together ? reason : undefined}
        onClick={() => void actions.change(agent_id, !together)}
      />
      {together ? (
        <div className="together-feedback" role="status">{failure ? <p className="together-sub">{failure}</p> : null}</div>
      ) : <p id={reason} className="together-sub" role="status">{blocked ?? failure ?? words.goTogetherNote(name)}</p>}
    </div>
  );
}

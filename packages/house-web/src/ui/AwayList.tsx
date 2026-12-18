import { type ComponentProps, useId } from "react";
import type { HouseAwayResident, HousePersonView } from "@penelope/contract";

import { directWith } from "../model/session.ts";
import { TogetherIcon } from "./icons.tsx";
import { PlaceLine } from "./Location.tsx";
import { AwayResident, keyOf, type ProfileOpener } from "./residents.tsx";
import { words } from "./words.ts";

export function AwayList({ house, compact = false, faceSize = 40, onProfile, onDirect }: {
  house: HousePersonView;
  compact?: boolean;
  faceSize?: 32 | 40;
  onProfile: ProfileOpener;
  onDirect?: ComponentProps<typeof AwayResident>["onDirect"];
}) {
  const label = useId();
  const outing = house.location_sharing?.outing;
  const own = outing ? house.away.find((resident) => keyOf(resident) === keyOf(house.you)) : undefined;
  const companions = own && outing ? house.away.filter(({ kind, id }) => kind === "agent" && outing.companions.includes(id)) : [];
  const row = (resident: HouseAwayResident) => (
    <AwayResident
      key={keyOf(resident)}
      resident={resident}
      compact={compact}
      faceSize={faceSize}
      onProfile={onProfile}
      self={keyOf(resident) === keyOf(house.you)}
      detail={resident === own && outing ? <PlaceLine location={outing.location} /> : undefined}
      directUnread={house.unread.dms[resident.id]}
      onDirect={resident.kind === "agent" && directWith(house, resident.id) ? onDirect : undefined}
    />
  );
  if (house.away.length === 0) return <p className={compact ? undefined : "tile-about"}>{words.allHome}</p>;
  return (
    <ul className="residents" role="list">
      {own && (companions.length > 0 ? (
        <li className="away-party">
          <ul className="residents" role="list">{row(own)}</ul>
          <div className="away-companions">
            <p className="away-party-label" id={label}><TogetherIcon width={14} height={14} />{words.togetherWith(house.you.name)}</p>
            <ul className="residents" role="list" aria-labelledby={label}>{companions.map(row)}</ul>
          </div>
        </li>
      ) : row(own))}
      {house.away.filter((resident) => resident !== own && !companions.includes(resident)).map(row)}
    </ul>
  );
}

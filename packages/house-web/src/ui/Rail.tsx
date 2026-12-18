import type { HousePersonView } from "@penelope/contract";

import { AwayList } from "./AwayList.tsx";
import { EyeIcon } from "./icons.tsx";
import { CompactResident, keyOf, ProfileFace, type ProfileOpener, residentNameWithSleep } from "./residents.tsx";
import type { OutingPlace } from "./Room.tsx";
import { UnreadBadge } from "./UnreadBadge.tsx";
import { railRoomDescription, withUnread, words } from "./words.ts";

type RailProps = {
  house: HousePersonView;
  mine: string | undefined;
  peek: string | undefined;
  onPeek: (room: string) => void;
  onEnterPeeked: (() => void) | undefined;
  onOpenTalk: () => void;
  outing: OutingPlace | undefined;
  onOpenOuting: () => void;
  onProfile: ProfileOpener;
};

const MAX_FACES = 2;

export function Rail({ house, mine, peek, onPeek, onEnterPeeked, onOpenTalk, onProfile, outing, onOpenOuting }: RailProps) {
  const outingUnread = house.unread.outing ?? 0;
  return (
    <nav className="rail" aria-labelledby="rail-heading">
      <ul className="rail-rooms" role="list">
        {house.rooms.map((room) => {
          const here = room.id === mine;
          const peeking = !here && room.id === peek;
          const label = (here ? words.openTalkOf : peeking ? words.enterRoom : words.peekRoom)(room.name);
          const count = house.unread.rooms[room.id] ?? 0;
          const people = room.occupants.filter((resident) => resident.kind === "person" &&
            (resident.person_status.sleep?.state === "asleep" || resident.person_status.note));
          const faces = room.occupants.filter((resident) => !people.includes(resident));
          const extra = faces.length - MAX_FACES;
          return (
            <li key={room.id} className="rail-row" data-here={here ? "" : undefined}>
              <button
                type="button"
                className="rail-room"
                aria-label={withUnread(label, count)}
                aria-description={railRoomDescription(room.occupants.map(residentNameWithSleep), peeking)}
                aria-current={here ? "location" : undefined}
                data-peeking={peeking ? "" : undefined}
                disabled={peeking && onEnterPeeked === undefined}
                title={peeking ? label : undefined}
                onClick={here ? onOpenTalk : peeking ? onEnterPeeked : () => onPeek(room.id)}
              >
                <span className="rail-name" title={peeking ? undefined : room.name}>{room.name}</span>
                {peeking ? <EyeIcon className="rail-eye" width={14} height={14} /> : null}
                <UnreadBadge count={count} />
              </button>
              {faces.length > 0 && (
                <span className="rail-faces">
                  {faces.slice(0, MAX_FACES).map((resident) => (
                    <ProfileFace showApproval key={keyOf(resident)} resident={resident} size={24} plain onProfile={onProfile} />
                  ))}
                  {extra > 0 ? <small className="rail-extra" aria-hidden>+{extra}</small> : null}
                </span>
              )}
              {people.length > 0 && (
                <ul className="residents rail-people" role="list">
                  {people.map((resident) => <CompactResident key={keyOf(resident)} resident={resident} onProfile={onProfile} />)}
                </ul>
              )}
            </li>
          );
        })}
        {outing ? (
          <li className="rail-row" data-here={outing.open ? "" : undefined}>
            <button
              type="button"
              className="rail-room"
              aria-label={withUnread(words.openTalkOf(outing.name), outingUnread)}
              aria-description={railRoomDescription(outing.occupants.map(residentNameWithSleep), false)}
              aria-current={outing.open ? "location" : undefined}
              onClick={onOpenOuting}
            >
              <span className="rail-name" title={outing.name}>{outing.name}</span>
              <UnreadBadge count={outingUnread} />
            </button>
          </li>
        ) : null}
      </ul>
      <div className="rail-away">
        <h3>{words.away}</h3>
        <AwayList house={house} compact onProfile={onProfile} />
      </div>
    </nav>
  );
}

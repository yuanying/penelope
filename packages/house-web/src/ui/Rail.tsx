import type { HousePersonView } from "@penelope/contract";

import { EyeIcon } from "./icons.tsx";
import { keyOf, ProfileFace, type ProfileOpener } from "./residents.tsx";
import { UnreadBadge } from "./UnreadBadge.tsx";
import { railRoomDescription, withUnread, words } from "./words.ts";

type RailProps = {
  house: HousePersonView;
  mine: string | undefined;
  peek: string | undefined;
  onPeek: (room: string) => void;
  onEnterPeeked: (() => void) | undefined;
  onOpenTalk: () => void;
  onProfile: ProfileOpener;
};

const MAX_FACES = 2;

export function Rail({ house, mine, peek, onPeek, onEnterPeeked, onOpenTalk, onProfile }: RailProps) {
  return (
    <nav className="rail" aria-labelledby="rail-heading">
      <ul className="rail-rooms" role="list">
        {house.rooms.map((room) => {
          const here = room.id === mine;
          const peeking = !here && room.id === peek;
          const label = (here ? words.openTalkOf : peeking ? words.enterRoom : words.peekRoom)(room.name);
          const count = house.unread.rooms[room.id] ?? 0;
          const extra = room.occupants.length - MAX_FACES;
          return (
            <li key={room.id} className="rail-row" data-here={here ? "" : undefined}>
              <button
                type="button"
                className="rail-room"
                aria-label={withUnread(label, count)}
                aria-description={railRoomDescription(room.occupants, peeking)}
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
              {room.occupants.length > 0 && (
                <span className="rail-faces">
                  {room.occupants.slice(0, MAX_FACES).map((resident) => (
                    <ProfileFace key={keyOf(resident)} resident={resident} size={24} plain onProfile={onProfile} />
                  ))}
                  {extra > 0 ? <small className="rail-extra" aria-hidden>+{extra}</small> : null}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <div className="rail-away">
        <h3>{words.away}</h3>
        {house.away.length > 0 ? (
          <ul role="list">
            {house.away.map((resident) => (
              <li key={keyOf(resident)}>
                <ProfileFace resident={resident} size={24} plain onProfile={onProfile} />
                <span className="rail-name" title={resident.name} translate="no">{resident.name}</span>
              </li>
            ))}
          </ul>
        ) : <p>{words.allHome}</p>}
      </div>
    </nav>
  );
}

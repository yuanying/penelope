import type { HousePersonView } from "@penelope/contract";

import { EyeIcon } from "./icons.tsx";
import { keyOf, ResidentAvatar } from "./residents.tsx";
import { UnreadBadge } from "./UnreadBadge.tsx";
import { withUnread, words } from "./words.ts";

type RailProps = {
  house: HousePersonView;
  mine: string | undefined;
  peek: string | undefined;
  onPeek: (room: string) => void;
  onOpenTalk: () => void;
};

const MAX_FACES = 2;

export function Rail({ house, mine, peek, onPeek, onOpenTalk }: RailProps) {
  return (
    <nav className="rail" aria-labelledby="rail-heading">
      <ul className="rail-rooms" role="list">
        {house.rooms.map((room) => {
          const here = room.id === mine;
          const peeking = room.id === peek;
          const count = house.unread.rooms[room.id] ?? 0;
          const extra = room.occupants.length - MAX_FACES;
          return (
            <li key={room.id}>
              <button
                type="button"
                className="rail-room"
                aria-label={withUnread((here ? words.openTalkOf : words.peekRoom)(room.name), count)}
                aria-description={words.railOccupants(room.occupants)}
                aria-current={here ? "location" : undefined}
                aria-pressed={here ? undefined : peeking}
                onClick={here ? onOpenTalk : () => onPeek(room.id)}
              >
                <span className="rail-name" title={room.name}>{room.name}</span>
                {peeking ? <EyeIcon className="rail-eye" width={14} height={14} /> : null}
                {room.occupants.length > 0 && (
                  <span className="resident-stack" aria-hidden>
                    {room.occupants.slice(0, MAX_FACES).map((resident) => (
                      <ResidentAvatar key={keyOf(resident)} resident={resident} size={24} plain />
                    ))}
                    {extra > 0 ? <small className="rail-extra">+{extra}</small> : null}
                  </span>
                )}
                <UnreadBadge count={count} />
              </button>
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
                <span aria-hidden><ResidentAvatar resident={resident} size={24} plain /></span>
                <span className="rail-name" title={resident.name} translate="no">{resident.name}</span>
              </li>
            ))}
          </ul>
        ) : <p>{words.allHome}</p>}
      </div>
    </nav>
  );
}

import { type MouseEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { HousePersonView } from "@penelope/contract";

import { type DirectContact, whereabouts } from "../model/dm.ts";
import { hashOf } from "../model/route.ts";
import { useDeskEntry } from "./DeskPanel.tsx";
import { LockIcon } from "./DmIcons.tsx";
import { ForwardIcon } from "./icons.tsx";
import { keyOf, ResidentAvatar, type Shown } from "./residents.tsx";
import { UnreadBadge } from "./UnreadBadge.tsx";
import { spaced, withUnread, words } from "./words.ts";

type Directory = {
  house: HousePersonView;
  residents: ReadonlyMap<string, Shown>;
};

export function DmEntry({ count, visible, onOpen }: {
  count: number; visible: boolean; onOpen: (from: HTMLElement) => void;
}) {
  const trigger = useDeskEntry(onOpen);
  return <button type="button" className="dm-entry" {...trigger} aria-expanded={visible}
    aria-label={withUnread("DM", count)} title="DM">
    <LockIcon /><b>DM</b><UnreadBadge count={count} />
  </button>;
}

export function DmList({ house, residents, onDirect, close }: Directory & {
  onDirect: (event: MouseEvent<HTMLAnchorElement>, agent: string) => void;
  close: () => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { title.current?.focus(); }, []);
  return <>
    <header className="desk-head">
      <h2 ref={title} tabIndex={-1}><LockIcon />DM</h2>
      <button type="button" onClick={close}>DM を閉じる</button>
    </header>
    <div className="desk-body">
      {[true, false].map((home) => {
        const rows = house.direct.flatMap((contact: DirectContact) => {
          if (home !== (contact.resident !== false)) return [];
          const id = contact.agent_id;
          const person = residents.get(keyOf({ kind: "agent", id }));
          if (!person) return [];
          const stopped = contact.paused;
          const sleeping = contact.sleeping && !stopped;
          const count = house.unread.dms[id] ?? 0;
          return <a key={id} className="desk-row dm-row" aria-label={withUnread(words.directWith(person.name), count)}
            href={hashOf({ at: "dm", agent: id })} onClick={(event) => onDirect(event, id)}>
            <ResidentAvatar resident={person} size={40} plain expression={sleeping ? "sleepy" : "neutral"} />
            <span className="resident-body">
              <span className="resident-name"><span className="resident-name-text" translate="no">{person.name}</span></span>
              <span className="resident-state">{sleeping ? "寝ています" : home || stopped || contact.send !== "ready" ? whereabouts(house, contact) : "DM できます"}</span>
            </span>
            <UnreadBadge count={count} />
            <ForwardIcon width={18} height={18} />
          </a>;
        });
        return rows.length ? <section key={String(home)} className="dm-group">
          <h3>{home ? "家に住んでいる" : "家を離れている"}</h3>
          {rows}
        </section> : null;
      })}
      {!house.direct.length && <p className="room-reading">DM を開ける相手がいません。</p>}
    </div>
  </>;
}

// Only a change in the house's count, never a message preview. Dismissing
// the notice has no effect on the read cursor.
export function useDmArrival(house: HousePersonView, residents: Directory["residents"], selected: string | undefined,
  open: (id: string, from: HTMLElement) => void) {
  const counts = house.unread.dms;
  const [arrival, setArrival] = useState<string>();
  const previous = useRef(counts);
  const trigger = useDeskEntry((from) => { if (arrival) open(arrival, from); });
  useEffect(() => {
    const next = house.direct.find(({ agent_id: id }) => id !== selected && (counts[id] ?? 0) > (previous.current[id] ?? 0));
    previous.current = counts;
    if (next) setArrival(next.agent_id);
    else if (arrival && (arrival === selected || !counts[arrival])) setArrival(undefined);
  }, [house.direct, selected, counts, arrival]);
  const dm = house.direct.find(({ agent_id }) => agent_id === arrival);
  if (!dm || !arrival || selected === arrival || !counts[arrival]) return null;
  const person = residents.get(keyOf({ kind: "agent", id: arrival }));
  return person && <div className="approval-arrival dm-arrival" role="status" aria-label="DM の新着">
    <span>{spaced(person.name)}から DM が届きました</span>
    <button type="button" {...trigger}>DM を開く</button>
    <button type="button" onClick={() => setArrival(undefined)}>あとで</button>
  </div>;
}

// A room is looked into with one button and entered with another: to enter
// starts the turns of the awake residents (ADR-0115, 3), so it is never what
// a slip of the finger does.
import { Button } from "@astryxdesign/core/Button";
import { DropdownMenu } from "@astryxdesign/core/DropdownMenu";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { type MouseEvent, type ReactNode, type RefObject, useState } from "react";

import type { HousePersonView } from "@penelope/contract";

import type { layoutOf } from "../model/layout.ts";
import { directWith } from "../model/session.ts";
import { AwayList } from "./AwayList.tsx";
import { Devices, type DeviceApi } from "./Devices.tsx";
import { CollapsePlanIcon, ExpandPlanIcon, EyeIcon, ForwardIcon, PinIcon } from "./icons.tsx";
import { Rail } from "./Rail.tsx";
import { keyOf, type ProfileOpener, ResidentAvatar, ResidentCard, ResidentStack } from "./residents.tsx";
import type { OutingPlace } from "./Room.tsx";
import { UnreadBadge } from "./UnreadBadge.tsx";
import { timeOf, withUnread, words } from "./words.ts";

type Room = HousePersonView["rooms"][number];

export type PlanProps = {
  house: HousePersonView;
  mine: string | undefined;
  peek: string | undefined;
  online: boolean;
  /** On a phone the conversation is a screen of its own, opened from the person's room or from the strip below. */
  phone: boolean;
  wideFloor: ReturnType<typeof layoutOf>["wideFloor"];
  foldControl?: { folded: boolean; onToggle: () => void } | undefined;
  openTalkFromTile: boolean;
  unread: number;
  outing: OutingPlace | undefined;
  onOpenOuting: () => void;
  lineNotice?: ReactNode;
  heading: RefObject<HTMLHeadingElement | null>;
  /** The way to the conversation on a phone. */
  dock: RefObject<HTMLButtonElement | null>;
  onPeek: (room: string) => void;
  onEnter: (room: string) => void;
  onOpenTalk: () => void;
  onProfile: ProfileOpener;
  onDirect: (event: MouseEvent<HTMLAnchorElement>, agent: string) => void;
  deviceApi: DeviceApi;
  onLogout: () => void;
};

const isFull = (room: Room) => room.capacity !== null && room.occupants.length >= room.capacity;

function Capacity({ room, showZero = false, id }: { room: Room; showZero?: boolean; id?: string }) {
  const count = room.occupants.length;
  const full = isFull(room);
  const label = room.capacity === null ? (count > 0 || showZero ? words.people(count) : words.nobody)
    : full ? words.full(count, room.capacity) : words.seats(count, room.capacity);
  return <span id={id} className={full ? "plan-count plan-count-full" : "plan-count"}>{label}</span>;
}

function FloorName({ name, here, id }: { name: string; here: boolean; id?: string }) {
  return <>
    {here && <PinIcon className="floor-pin" width={16} height={16} />}
    <span className="floor-name" id={id} title={name}>{name}</span>
    {here && <span className="floor-here">{words.hereShort}</span>}
  </>;
}

function RoomResidents({ room, house, onProfile, onDirect, compact = false }: Pick<PlanProps, "house" | "onProfile" | "onDirect"> & { room: Room; compact?: boolean }) {
  if (!room.occupants.length) return null;
  return (
    <ul className="residents" role="list">
      {room.occupants.map((resident) => (
        <ResidentCard showApproval key={keyOf(resident)} resident={resident} compact={compact} onProfile={onProfile}
          self={resident.kind === "person" && resident.id === house.you.id}
          directUnread={house.unread.dms[resident.id]}
          onDirect={resident.kind === "agent" && directWith(house, resident.id) ? onDirect : undefined} />
      ))}
    </ul>
  );
}

export function Plan({ house, mine, peek, online, phone, wideFloor, foldControl, openTalkFromTile, unread, outing, onOpenOuting, lineNotice, heading, dock, onPeek, onEnter, onOpenTalk, onProfile, onDirect, deviceApi, onLogout }: PlanProps) {
  const [devicesOpen, setDevicesOpen] = useState(false);
  const myRoom = house.rooms.find(({ id }) => id === mine);
  const dockPlace = myRoom ?? (outing?.open ? outing : undefined);
  const outingUnread = house.unread.outing ?? 0;
  const peekedRoom = house.rooms.find(({ id }) => id === peek);
  const enterPeeked = online && peekedRoom && !isFull(peekedRoom) ? () => onEnter(peekedRoom.id) : undefined;
  const list = wideFloor !== undefined || foldControl?.folded;
  const canManageDevices = house.direct.length > 0;
  return (
    <div className="plan">
      <div className="plan-scroll">
        <header className="plan-head">
          <div className="plan-heading">
            <div className="plan-title">
              <h1 ref={heading} tabIndex={-1} title={list ? house.name : undefined} translate="no">
                {house.name}
              </h1>
              {foldControl && (
                <IconButton
                  icon={<Icon icon={foldControl.folded ? ExpandPlanIcon : CollapsePlanIcon} size="sm" />}
                  label={foldControl.folded ? words.expandPlan : words.collapsePlan}
                  size="sm"
                  variant="ghost"
                  onClick={(event) => {
                    event.currentTarget.focus();
                    foldControl.onToggle();
                  }}
                />
              )}
            </div>
            {list ? <h2 id="rail-heading" className="plan-sub">{words.plan}</h2> : <p className="plan-sub">{words.plan}</p>}
          </div>
          <DropdownMenu
            renderTrigger={(trigger) => (
              <button {...trigger} type="button" className="plan-me" aria-label={words.account(house.you.name)}>
                <ResidentAvatar resident={house.you} size={32} />
              </button>
            )}
            alignment="end"
            items={[
              ...(canManageDevices ? [{ id: "devices", label: words.devices, onClick: () => setDevicesOpen(true) }] : []),
              { id: "logout", label: words.logout, onClick: onLogout },
            ]}
          />
          {canManageDevices && devicesOpen && <Devices api={deviceApi} onClose={() => setDevicesOpen(false)} />}
        </header>
        {wideFloor ? (
          <nav className="floor" aria-labelledby="rail-heading">
            {house.rooms.map((room) => {
              const here = room.id === mine;
              const peeking = room.id === peek;
              const shown = wideFloor.shownRooms.includes(room.id);
              const count = house.unread.rooms[room.id] ?? 0;
              return (
                <article key={room.id} className="floor-room" aria-labelledby={`room-${room.id}`} data-room={room.id}
                  data-here={here || undefined} data-peek={peeking || undefined} data-shown={shown || undefined}>
                  <header className="floor-header">
                    <button type="button" className="floor-open"
                      aria-label={withUnread(here ? words.openTalkOf(room.name) : words.peekRoom(room.name), count)}
                      aria-describedby={`capacity-${room.id}`}
                      aria-current={here ? "location" : undefined}
                      aria-pressed={here ? undefined : peeking}
                      onClick={here ? onOpenTalk : () => onPeek(room.id)}>
                      <FloorName name={room.name} here={here} id={`room-${room.id}`} />
                      {peeking && <span className="floor-peek">{words.peekingShort}</span>}
                      <Capacity room={room} id={`capacity-${room.id}`} showZero />
                      <UnreadBadge count={count} />
                    </button>
                    {!here && !isFull(room) && (
                      <div className="floor-entry">
                        {(peeking || shown) && (
                          <Button label={words.enter} aria-label={words.enterRoom(room.name)} variant="secondary" size="sm"
                            isDisabled={!online} onClick={() => onEnter(room.id)} />
                        )}
                      </div>
                    )}
                  </header>
                  <RoomResidents room={room} house={house} onProfile={onProfile} onDirect={onDirect} compact />
                </article>
              );
            })}
            {outing && (
              <div className="floor-room" data-here={outing.open || undefined} data-shown={wideFloor.outingShown || undefined}>
                <button type="button" className="floor-open" aria-current={outing.open ? "location" : undefined}
                  aria-label={withUnread(words.openTalkOf(outing.name), outingUnread)} onClick={onOpenOuting}>
                  <FloorName name={outing.name} here={outing.open} />
                  <UnreadBadge count={outingUnread} />
                </button>
              </div>
            )}
            <article className="floor-away" aria-labelledby="room-away">
              <h3 id="room-away">{words.away}</h3>
              <AwayList house={house} faceSize={32} onProfile={onProfile} onDirect={onDirect} />
            </article>
          </nav>
        ) : foldControl?.folded ? (
          <Rail house={house} mine={mine} peek={peek} onPeek={onPeek} onEnterPeeked={enterPeeked} onOpenTalk={onOpenTalk} onProfile={onProfile} outing={outing} onOpenOuting={onOpenOuting} />
        ) : <div className="plan-tiles">
          {house.rooms.map((room) => {
            const here = room.id === mine;
            const peeked = room.id === peek;
            return (
              <article key={room.id} className={here ? "tile tile-here" : peeked ? "tile tile-peeked" : "tile"} aria-labelledby={`room-${room.id}`} data-room={room.id}>
                <header className="tile-head">
                  <h2 id={`room-${room.id}`}>{room.name}</h2>
                  <Capacity room={room} />
                </header>
                <p className="tile-about">{room.description}</p>
                <RoomResidents room={room} house={house} onProfile={onProfile} onDirect={onDirect} />
                {room.last_speech ? (
                  <p className="tile-last">
                    <b translate="no">{room.last_speech.actor.name}</b> {room.last_speech.text}{" "}
                    <time dateTime={room.last_speech.occurred_at}>{timeOf(room.last_speech.occurred_at)}</time>
                  </p>
                ) : null}
                <footer className="tile-foot">
                  {here ? (
                    <>
                      <span className="tile-tag tile-tag-here">{words.here}</span>
                      {openTalkFromTile ? (
                        <Button
                          label={words.openTalk}
                          aria-label={withUnread(words.openTalk, phone ? 0 : unread)}
                          endContent={phone || unread === 0 ? undefined : <UnreadBadge count={unread} />}
                          variant="secondary"
                          size={phone ? "lg" : "sm"}
                          onClick={onOpenTalk}
                        />
                      ) : null}
                    </>
                  ) : (
                    <>
                      <Button
                        label={words.peek}
                        aria-label={words.peekRoom(room.name)}
                        aria-pressed={peeked}
                        icon={<Icon icon={EyeIcon} size="sm" color="inherit" />}
                        variant="secondary"
                        size={phone ? "lg" : "sm"}
                        onClick={() => onPeek(room.id)}
                      />
                      {isFull(room) ? (
                        <span className="tile-tag">{words.fullNoEntry}</span>
                      ) : (
                        <Button
                          label={words.enter}
                          aria-label={words.enterRoom(room.name)}
                          variant="secondary"
                          size={phone ? "lg" : "sm"}
                          isDisabled={!online}
                          onClick={() => onEnter(room.id)}
                        />
                      )}
                      {peeked ? <span className="tile-tag">{words.peeking}</span> : null}
                    </>
                  )}
                </footer>
              </article>
            );
          })}
          <article className="tile tile-away" aria-labelledby="room-away">
            <header className="tile-head">
              <h2 id="room-away">{words.away}</h2>
            </header>
            <AwayList house={house} onProfile={onProfile} onDirect={onDirect} />
            {outing && !(phone && outing.open) ? (
              <footer className="tile-foot">
                <Button
                  label={words.openOuting}
                  aria-label={withUnread(words.openOuting, outingUnread)}
                  endContent={outingUnread > 0 ? <UnreadBadge count={outingUnread} /> : undefined}
                  variant="secondary"
                  size={phone ? "lg" : "sm"}
                  onClick={onOpenOuting}
                />
              </footer>
            ) : null}
          </article>
        </div>}
      </div>
      {phone ? (
        <div className="plan-dock-stack">
          {lineNotice}
          {dockPlace === undefined ? (
            <p className="plan-dock plan-dock-off">{words.nowhereDock}</p>
          ) : (
            <button ref={dock} type="button" className="plan-dock" aria-label={withUnread(words.openTalkOf(dockPlace.name), myRoom ? unread : outingUnread)} onClick={myRoom ? onOpenTalk : onOpenOuting}>
              <ResidentStack residents={dockPlace.occupants} size={32} max={3} />
              <span className="plan-dock-words">
                <b>{myRoom ? words.inRoom(myRoom.name) : dockPlace.name}</b>
                <span className="plan-dock-last">
                  {myRoom?.last_speech ? (
                    <>
                      <span translate="no">{myRoom.last_speech.actor.name}</span> {myRoom.last_speech.text}
                    </>
                  ) : (
                    myRoom ? words.silent : words.outingLog
                  )}
                </span>
              </span>
              <UnreadBadge count={myRoom ? unread : outingUnread} />
              <ForwardIcon width={18} height={18} />
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}

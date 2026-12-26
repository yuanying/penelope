import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { BottomSheet } from "@astryxdesign/core/BottomSheet";
import { Button } from "@astryxdesign/core/Button";
import { ChatLayout, ChatLayoutScrollButton } from "@astryxdesign/core/Chat";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { type MouseEvent, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { HouseActor, HousePersonView, HouseSpeech } from "@penelope/contract";

import type { ConversationLog } from "../model/log.ts";
import { isFull, type Line, type Said, type Session } from "../model/session.ts";
import { BackIcon, EnterIcon, EyeIcon, PeopleIcon, ReconnectIcon } from "./icons.tsx";
import { RoomActivity } from "./Presence.tsx";
import { keyOf, ProfileFace, type ProfileOpener, ResidentCard, residentNameWithSleep, ResidentStack, type Shown } from "./residents.tsx";
import { RoomDescription, RoomDetails } from "./RoomDescription.tsx";
import { Speak, type Writing } from "./Speak.tsx";
import type { ReactionActions } from "./SpeechReactions.tsx";
import { Timeline } from "./Timeline.tsx";
import { UnreadBadge } from "./UnreadBadge.tsx";
import { timeOf, withUnread, words } from "./words.ts";

type Room = HousePersonView["rooms"][number];

export function LineNotice({ line, onRetry }: { line: Line; onRetry: () => void }) {
  if (line.kind === "down") return <Banner status="warning" title={words.down} description={words.downBody} icon={<Icon icon={ReconnectIcon} />} />;
  if (line.kind === "refused") {
    return (
      <Banner
        status="error"
        title={words.refused}
        description={words.downBody}
        endContent={<Button label={words.retry} variant="secondary" size="sm" onClick={onRetry} />}
      />
    );
  }
  return null;
}

export type ConversationPane = {
  you: HousePersonView["you"];
  residents: ReadonlyMap<string, Shown>;
  undelivered: ReadonlyMap<string, readonly HouseActor[]>;
  phone: boolean;
  narrow: boolean;
  line: Line;
  onRetry: () => void;
  heading: RefObject<HTMLHeadingElement | null>;
  log: ConversationLog | undefined;
  onOlder: () => Promise<void>;
  onRead: Session["markRead"];
  onProfile: ProfileOpener;
  readable: boolean;
  reactions: ReactionActions;
};

const FOLLOW_DISTANCE = 32;

export function ConversationRecord({ log, label, empty, bottom, onRead, onOlder, readable, ...timeline }: { label: string; empty: string; bottom: (jumpToEnd: () => void) => ReactNode } & Pick<ConversationPane, "log" | "you" | "residents" | "undelivered" | "narrow" | "onOlder" | "onRead" | "readable" | "reactions"> & { onProfile: ProfileOpener | undefined }) {
  const connection = log?.sync?.phase === "caught-up" ? log.sync.connection : undefined;
  const through = log?.events.at(-1);
  useEffect(() => {
    if (!readable || connection === undefined || through === undefined) return;
    const markRead = () => {
      if (document.visibilityState === "visible" && document.hasFocus()) void onRead(through, connection);
    };
    window.addEventListener("focus", markRead);
    document.addEventListener("visibilitychange", markRead);
    markRead();
    return () => {
      window.removeEventListener("focus", markRead);
      document.removeEventListener("visibilitychange", markRead);
    };
  }, [connection, through, onRead, readable]);

  const scroller = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const [timelineSlot, setTimelineSlot] = useState<HTMLDivElement | null>(null);
  const [scrolledUp, setScrolledUp] = useState(false);
  const [newMessages, setNewMessages] = useState(false);
  const following = useRef(true);
  const latestSpeech = log?.events.findLast((event) => event.kind === "speech")?.seq ?? 0;
  const lastSpeech = useRef(0);
  useLayoutEffect(() => {
    if (!following.current && latestSpeech > lastSpeech.current) setNewMessages(true);
    lastSpeech.current = latestSpeech;
  }, [latestSpeech]);

  const jumpToEnd = () => {
    const element = scroller.current;
    if (!element) return;
    following.current = true;
    setNewMessages(false);
    element.scrollTop = element.scrollHeight;
  };
  const readOlder = () => {
    following.current = false;
    return onOlder();
  };
  useLayoutEffect(() => {
    const element = scroller.current;
    const messageArea = element?.firstElementChild;
    const composer = dock.current;
    if (!element || !messageArea || !composer) return;

    let lastEnd = 0;
    let lastDockHeight = composer.offsetHeight;
    const endBeforeGrowth = (end: number, dockHeight: number) => Math.min(end, lastEnd - Math.max(0, lastDockHeight - dockHeight));
    const distanceFrom = (end: number) => end - element.scrollTop;
    const updateButton = (end: number) => {
      setScrolledUp(distanceFrom(end) > 100);
      if (following.current) setNewMessages(false);
    };
    const trackReader = () => {
      if (element.clientHeight === 0) return;
      const end = element.scrollHeight - element.clientHeight;
      const dockHeight = composer.offsetHeight;
      if (end === lastEnd && dockHeight === lastDockHeight) following.current = distanceFrom(end) <= FOLLOW_DISTANCE;
      else if (following.current) following.current = distanceFrom(endBeforeGrowth(end, dockHeight)) <= FOLLOW_DISTANCE;
      else if (distanceFrom(end) < 1) following.current = true;
      updateButton(end);
    };
    const observer = new ResizeObserver(() => {
      if (element.clientHeight === 0) return;
      const end = element.scrollHeight - element.clientHeight;
      const dockHeight = composer.offsetHeight;
      if ((end !== lastEnd || dockHeight !== lastDockHeight) && following.current) {
        following.current = distanceFrom(endBeforeGrowth(end, dockHeight)) <= FOLLOW_DISTANCE;
        if (following.current) element.scrollTop = end;
      }
      lastEnd = end;
      lastDockHeight = dockHeight;
      updateButton(end);
    });
    observer.observe(element);
    observer.observe(messageArea, { box: "border-box" });
    observer.observe(composer, { box: "border-box" });
    element.addEventListener("scroll", trackReader, { passive: true });
    return () => {
      element.removeEventListener("scroll", trackReader);
      observer.disconnect();
    };
  }, []);

  const hasMessages = log !== undefined && log.events.length > 0;
  return (
    <div className="room-talk">
      <ChatLayout
        ref={scroller}
        density="spacious"
        aria-label={label}
        scrollButton={<ChatLayoutScrollButton isVisible={scrolledUp || newMessages} label={newMessages ? words.newMessages : undefined} onClick={jumpToEnd} />}
        composer={<div className="room-bottom" ref={dock}>{bottom(jumpToEnd)}</div>}
        emptyState={log?.whole !== undefined ? <EmptyState title={empty} headingLevel={3} /> : <p className="room-reading">{words.reading}</p>}
      >
        {hasMessages ? <div className="room-timeline-slot" ref={setTimelineSlot} /> : null}
      </ChatLayout>
      {/* Standalone ChatMessageList does not start Astryx's scroll animation when it resizes. */}
      {hasMessages && timelineSlot ? createPortal(<Timeline log={log} scroller={scroller} onOlder={readOlder} {...timeline} />, timelineSlot) : null}
    </div>
  );
}

export type OutingPlace = { owner: string; name: string; occupants: readonly Shown[]; open: boolean };

type RoomPane = ConversationPane & {
  onReset: Session["resetDescription"];
};

export type MyPlaceProps = RoomPane & {
  widgetEntry: ReactNode;
  place: { kind: "room"; room: Room } | { kind: "outing"; outing: OutingPlace } | undefined;
  access: "member" | "entering" | "read-only";
  entryNotice?: ReactNode;
  direct: HousePersonView["direct"];
  directUnread: HousePersonView["unread"]["dms"];
  onDirect: (event: MouseEvent<HTMLAnchorElement>, agent: string) => void;
  touch: boolean;
  /** What is written for this room, and a way to change it that still means this room after the person left it. */
  writing: Writing;
  onWriting: (change: (writing: Writing) => Writing) => void;
  onSay: (speech: HouseSpeech) => Promise<Said>;
  onLeave: () => void;
  onBack: () => void;
};

export function MyPlace({ onReset, widgetEntry, place, access, entryNotice, direct, directUnread, onDirect, log, touch, writing, onWriting, onSay, onOlder, onLeave, onBack, heading, phone, line, onRetry, ...shared }: MyPlaceProps) {
  const [sheet, setSheet] = useState(false);
  const back = phone ? <IconButton icon={<Icon icon={BackIcon} />} label={words.backToPlan} variant="ghost" size="lg" onClick={onBack} /> : null;
  if (place === undefined) {
    return (
      <section className="room" id="conversation" aria-label={words.myRoom}>
        <header className="room-head">
          {back}
          <div className="room-title">
            <h2 ref={heading} tabIndex={-1}>
              {words.nowhereTitle}
            </h2>
          </div>
        </header>
        <div className="room-nowhere">
          <p>{words.nowhereBody}</p>
          {phone ? <Button label={words.openPlan} variant="primary" size="lg" onClick={onBack} /> : null}
          <LineNotice line={line} onRetry={onRetry} />
        </div>
      </section>
    );
  }
  const member = access === "member";
  const outing = place.kind === "outing";
  const { name, occupants } = outing ? place.outing : place.room;
  const occupantsLabel = occupants.map(residentNameWithSleep).join("・");
  const others = occupants.filter((resident) => !(resident.kind === "person" && resident.id === shared.you.id));
  return (
    <section className={outing ? "room room-outing" : "room"} id="conversation" aria-label={outing ? words.outingLog : member ? words.myRoom : words.readOnlyRoom}>
      <header className="room-head">
        {back}
        <div className="room-title">
          <h2 ref={heading} tabIndex={-1} title={outing ? name : undefined}>{name}</h2>
          {(phone || outing) && <p>{occupantsLabel}</p>}
        </div>
        {!member ? (outing && !phone ? <IconButton icon={<Icon icon="close" />} label={words.backToPlan} variant="ghost" onClick={onBack} /> : null) : phone ? (
          <div className="room-people">
            <ResidentStack residents={occupants} size={32} max={4} onProfile={shared.onProfile} />
            <IconButton icon={<Icon icon={PeopleIcon} />} label={outing ? words.showCompanions : words.showResidents} variant="ghost" size="lg" onClick={() => setSheet(true)} />
          </div>
        ) : (
          <>
            <ResidentStack residents={occupants} size={32} max={6} onProfile={shared.onProfile} />
            {outing ? null : <Button label={words.leave} variant="secondary" isDisabled={line.kind !== "open"} onClick={onLeave} />}
          </>
        )}
      </header>
      {!outing && <RoomDetails key={`${place.room.id}:${place.room.description_edit?.written_at}`} room={place.room} onReset={onReset} />}
      {widgetEntry}
      <ConversationRecord
        key={outing ? `outing.${place.outing.owner}` : place.room.id}
        log={log}
        label={outing ? words.outingLog : words.roomLog(name)}
        empty={outing ? words.emptyOuting : words.emptyRoom}
        onOlder={onOlder}
        {...shared}
        bottom={(jumpToEnd) =>
          <>
            <LineNotice line={line} onRetry={onRetry} />
            <div className="room-entry-status" role="status">
              {entryNotice ?? (member ? null : <p className="room-reading">{outing ? words.outingClosed : access === "entering" ? words.entering : words.readOnlyBody}</p>)}
            </div>
            <RoomActivity occupants={occupants} />
            {member && <div className="shared-address">
              <PeopleIcon width={16} height={16} />{name}での発言
              {writing.draft.to.length > 0 && " · 宛先以外にも見えます"}
            </div>}
            {member ? (
              <Speak target={{ kind: place.kind, name, others }} online={line.kind === "open"} touch={touch} writing={writing} onWriting={onWriting} onSay={onSay} onSent={jumpToEnd} />
            ) : null}
          </>
        }
      />
      {phone && member ? (
        <BottomSheet isOpen={sheet} onOpenChange={setSheet} label={words.residentsOf(name)}>
          <div className="room-sheet">
            <div className="room-sheet-head">
              <h3>{name}</h3>
              {!outing && <RoomDescription room={place.room} />}
            </div>
            <ul className="residents" role="list">
              {occupants.map((resident) => (
                <ResidentCard key={keyOf(resident)} resident={resident} onProfile={shared.onProfile}
                  self={resident.kind === "person" && resident.id === shared.you.id}
                  directUnread={directUnread[resident.id]}
                  onDirect={resident.kind === "agent" && direct.some(({ agent_id }) => agent_id === resident.id) ? (event, agent) => {
                    onDirect(event, agent);
                    if (event.defaultPrevented) setSheet(false);
                  } : undefined} />
              ))}
            </ul>
            {outing ? null : <Button
              label={words.leave}
              variant="secondary"
              size="lg"
              width="100%"
              isDisabled={line.kind !== "open"}
              onClick={() => {
                setSheet(false);
                onLeave();
              }}
            />}
          </div>
        </BottomSheet>
      ) : null}
    </section>
  );
}

export type PeekRoomProps = RoomPane & {
  widgetEntry: ReactNode;
  room: Room;
  mine: Room | undefined;
  /** The person's own room is hidden while this one is looked into. */
  swapped: boolean;
  unread: number;
  hidden: boolean;
  onEnter: () => void;
  onClose: () => void;
  onBackToMine: () => void;
};

export function PeekRoom({ onReset, widgetEntry, room, log, mine, swapped, unread, hidden, onOlder, onEnter, onClose, onBackToMine, heading, phone, line, onRetry, ...shared }: PeekRoomProps) {
  const alreadyIn = mine?.id === room.id;
  const full = isFull(room);
  const backLabel = mine === undefined ? "" : (alreadyIn ? words.openTalkOf(mine.name) : words.backTo(mine.name));
  return (
    <section className="room room-peek" aria-label={words.peekedRoom} hidden={hidden}>
      <header className="room-head">
        {phone ? <IconButton icon={<Icon icon={BackIcon} />} label={words.stopPeeking} variant="ghost" size="lg" onClick={onClose} /> : null}
        <div className="room-title">
          <h2 ref={heading} tabIndex={-1}>
            <span className="room-title-name">{room.name}</span>
            <Badge variant="info" label={words.peeking} icon={<Icon icon={EyeIcon} size="xsm" color="inherit" />} />
          </h2>
        </div>
        {phone ? null : <IconButton icon={<Icon icon="close" />} label={words.stopPeeking} variant="ghost" onClick={onClose} />}
      </header>
      <RoomDetails key={`${room.id}:${room.description_edit?.written_at}`} room={room} onReset={onReset} />
      <ul className="room-strip" role="list">
        {room.occupants.length === 0 ? <li>{words.nobody}</li> : null}
        {room.occupants.map((resident) => {
          const status = resident.kind === "agent" ? resident.status : null;
          return (
            <li key={keyOf(resident)}>
              <ProfileFace showApproval resident={resident} size={24} onProfile={shared.onProfile} />
              <b translate="no">{resident.name}</b>
              {resident.kind === "person" && resident.person_status.sleep?.state === "asleep" && <span>{words.asleep}</span>}
              {!resident.connected ? (
                <span>{words.disconnected}</span>
              ) : status && status.sleep.state !== "awake" ? (
                <span>{words.asleepUntil(timeOf(status.sleep.wake_at))}</span>
              ) : null}
            </li>
          );
        })}
      </ul>
      {widgetEntry}
      <ConversationRecord
        key={room.id}
        log={log}
        label={words.roomLog(room.name)}
        empty={words.emptyRoom}
        onOlder={onOlder}
        {...shared}
        bottom={() =>
          <>
            <LineNotice line={line} onRetry={onRetry} />
            <RoomActivity occupants={room.occupants} />
            <div className="peek-bar">
              <p className="peek-note">
                <Icon icon={EyeIcon} size="sm" color="inherit" />
                <span>{words.peekNote}</span>
              </p>
              <div className="peek-actions">
                {alreadyIn ? null : full ? (
                  <span className="peek-full">{words.fullNoEntryOf(room.capacity ?? 0)}</span>
                ) : (
                  <Button
                    label={words.enterHere}
                    variant="primary"
                    size={phone ? "lg" : "md"}
                    icon={<Icon icon={EnterIcon} size="sm" color="inherit" />}
                    isDisabled={line.kind !== "open"}
                    onClick={onEnter}
                  />
                )}
                {swapped && mine !== undefined ? (
                  <Button
                    label={backLabel}
                    variant="secondary"
                    size={phone ? "lg" : "md"}
                    aria-label={withUnread(backLabel, unread)}
                    onClick={onBackToMine}
                    {...(unread > 0
                      ? {
                          endContent: <UnreadBadge count={unread} />,
                        }
                      : {})}
                  />
                ) : null}
              </div>
            </div>
          </>
        }
      />
    </section>
  );
}

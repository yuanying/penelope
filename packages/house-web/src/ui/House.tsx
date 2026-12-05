import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { type MouseEvent, useEffect, useReducer, useRef, useState, useSyncExternalStore } from "react";

import type { HousePersonView } from "@penelope/contract";

import { logKey, type Conversation } from "../model/log.ts";
import { directWith, myOuting, myRoom, type Session, type Snapshot } from "../model/session.ts";
import { Companion, useCompanionActions } from "./Companion.tsx";
import { Direct } from "./Direct.tsx";
import { OwnWhereabouts } from "./Location.tsx";
import { Plan } from "./Plan.tsx";
import { PersonProfileStatus } from "./PersonProfileStatus.tsx";
import { Profile } from "./Profile.tsx";
import { keyOf, type ProfileOpener, residentsOf } from "./residents.tsx";
import { LineNotice, MyPlace, PeekRoom } from "./Room.tsx";
import { hashOf, type Route, useRoute } from "./route.ts";
import { NOTHING_WRITTEN, type Writing } from "./Speak.tsx";
import { Stock } from "./Stock.tsx";
import { WakeControl } from "./WakeControl.tsx";
import { words } from "./words.ts";

const PHONE = "(max-width: 767px)";
/** From this width a room looked into stands beside the person's own. Below it, it takes its place. */
const WIDE = "(min-width: 1200px)";
/** No keyboard to hold Shift on: Enter is a new line and the button sends. */
const TOUCH = "(pointer: coarse)";
const FOREGROUND_IDLE_MS = 2 * 60_000;
const INPUT_EVENTS = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
const FOLDED_PLAN_KEY = "house-plan-folded";

type FocusTarget = "plan" | "room" | "peek" | "field" | "opener" | "profile-opener" | { agent: string };

export function House({ session, snapshot, house }: { session: Session; snapshot: Snapshot; house: HousePersonView }) {
  const companionActions = useCompanionActions(session);
  const phone = useMediaQuery(PHONE);
  const wide = useMediaQuery(WIDE);
  const touch = useMediaQuery(TOUCH) || phone;
  const [preferFolded, setPreferFolded] = useState(() => {
    try {
      return window.localStorage.getItem(FOLDED_PLAN_KEY) === "1";
    } catch {
      return false;
    }
  });
  const folded = !phone && preferFolded;
  const togglePlan = () => {
    const next = !folded;
    setPreferFolded(next);
    try {
      window.localStorage.setItem(FOLDED_PLAN_KEY, next ? "1" : "0");
    } catch {
      return;
    }
  };
  const [route, navigate] = useRoute();
  const [openings, countOpening] = useReducer(
    (counts, at: Exclude<Route["at"], "plan">) => ({ ...counts, [at]: counts[at] + 1 }),
    { talk: 0, outing: 0, peek: 0, dm: 0 },
  );
  const routeKey = hashOf(route);
  const [profile, setProfile] = useState<{ key: string; route: string; stock?: true }>();
  const residents = residentsOf(house);
  const profiled = profile?.route === routeKey ? residents.get(profile.key) : undefined;
  const profileDirect = profiled?.kind === "agent" ? directWith(house, profiled.id) : undefined;
  const stocked = profile?.stock && profileDirect ? profiled : undefined;
  const lostProfile = profile?.route === routeKey && profiled === undefined;
  if (profile && profile.route !== routeKey) setProfile(undefined);
  const go = (next: Route, replace?: boolean) => {
    setProfile(undefined);
    navigate(next, replace);
  };
  const showConversation = (next: Exclude<Route, { at: "plan" }>, replace?: boolean) => {
    countOpening(next.at);
    go(next, replace);
  };
  const [entryRoom, setEntryRoom] = useState<string>();
  const [writings, setWritings] = useState<ReadonlyMap<string, Writing>>(new Map());
  const writers = useRef(new Map<string, (change: (writing: Writing) => Writing) => void>());
  /** The way to change what is written for one room: the same function for the same room, whoever calls it later. */
  const writerOf = (room: string) => {
    const held = writers.current.get(room);
    if (held) return held;
    const writer = (change: (writing: Writing) => Writing) => setWritings((now) => new Map(now).set(room, change(now.get(room) ?? NOTHING_WRITTEN)));
    writers.current.set(room, writer);
    return writer;
  };

  const mine = house.rooms.find(({ id }) => id === myRoom(snapshot));
  const peeked = route.at === "peek" ? house.rooms.find(({ id }) => id === route.room) : undefined;
  const hidePeek = wide && profiled !== undefined && !stocked;
  const visiblePeek = hidePeek ? undefined : peeked;
  const swapped = visiblePeek !== undefined && (phone || !wide || stocked !== undefined || visiblePeek.id === mine?.id);
  const selected = route.at === "talk" ? house.rooms.find(({ id }) => id === route.room) : undefined;
  const directAgent = route.at === "dm" ? route.agent : undefined;
  const conversation = selected ?? mine;
  const sharing = house.location_sharing?.outing;
  const chat = myOuting(house);
  const outingOpen = chat?.open === true && mine === undefined && (sharing?.companions.length ?? 0) > 0;
  const outing = chat === undefined ? undefined : {
    owner: chat.owner_id,
    name: words.outingTitle(outingOpen ? sharing?.location?.place : undefined),
    occupants: outingOpen ? [
      residents.get(keyOf(house.you)) ?? { ...house.you, connected: true },
      ...house.away.filter(({ kind, id }) => kind === "agent" && sharing?.companions.includes(id)),
    ] : [],
    open: outingOpen,
  };
  const showPlaceOnPhone = route.at === "talk" || (route.at === "outing" && outing !== undefined);
  const roomKey = conversation === undefined ? undefined : { kind: "room", id: conversation.id } as const;
  const automaticOuting = !phone && !swapped && directAgent === undefined && route.at !== "outing" && conversation === undefined;
  const [lastOutingRoute, setLastOutingRoute] = useState<string>();
  const keepClosedOuting = automaticOuting && chat?.open === false && lastOutingRoute === routeKey;
  useEffect(() => {
    if (keepClosedOuting) navigate({ at: "outing" }, true);
    setLastOutingRoute(automaticOuting && outingOpen ? routeKey : undefined);
  }, [automaticOuting, keepClosedOuting, navigate, outingOpen, routeKey]);
  const outingKey = outing && (route.at === "outing" || (conversation === undefined && outing.open) || keepClosedOuting)
    ? { kind: "outing", id: outing.owner } as const : undefined;
  const directKey = directAgent === undefined ? undefined : { kind: "dm", id: directAgent } as const;
  const talkKey = outingKey ?? roomKey;
  const talkId = talkKey === undefined ? "" : logKey(talkKey);
  const notice = snapshot.notice;
  const entryFailed = notice?.kind === "full" || notice?.kind === "enter-failed";
  if (entryRoom !== undefined && (entryRoom === mine?.id || (entryFailed && notice.room === entryRoom))) {
    setEntryRoom(undefined);
  }
  const access =
    outingKey ? (outingOpen ? "member" : "read-only")
    : conversation !== undefined && conversation.id === mine?.id ? "member"
    : entryRoom !== undefined && entryRoom === conversation?.id ? "entering"
    : "read-only";
  const count = mine === undefined ? 0 : house.unread.rooms[mine.id] ?? 0;
  const online = snapshot.line.kind === "open";

  useEffect(() => {
    document.title = house.name;
  }, [house.name]);
  const viewedRoom = peeked?.id ?? selected?.id;
  const viewedOuting = directAgent === undefined && !swapped && (!phone || showPlaceOnPhone) ? outingKey?.id : undefined;
  useEffect(() => {
    if (directAgent !== undefined) session.show({ kind: "dm", id: directAgent });
    else session.show(
      viewedRoom === undefined ? undefined : { kind: "room", id: viewedRoom },
      viewedOuting === undefined ? undefined : { kind: "outing", id: viewedOuting },
    );
  }, [session, directAgent, viewedRoom, viewedOuting]);
  const readable = wide || profiled === undefined;
  const foregroundAgent = readable && directAgent !== undefined && directWith(house, directAgent) ? directAgent : undefined;
  const foregroundRoom = readable && directAgent === undefined && (!phone || route.at === "talk" || visiblePeek !== undefined)
    ? visiblePeek?.id ?? (outingKey ? undefined : conversation?.id) : undefined;
  const foregroundOuting = readable && foregroundRoom === undefined ? viewedOuting : undefined;
  const connection = snapshot.line.kind === "open" ? snapshot.line.connection : undefined;
  const lastInput = useRef<number>(undefined);
  useEffect(() => {
    const shown: Conversation | undefined = foregroundAgent !== undefined ? { kind: "dm", id: foregroundAgent } :
      foregroundRoom !== undefined ? { kind: "room", id: foregroundRoom } :
      foregroundOuting !== undefined ? { kind: "outing", id: foregroundOuting } : undefined;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const report = (renew = false) => {
      if (connection === undefined) return;
      const remaining = lastInput.current === undefined ? 0 : lastInput.current + FOREGROUND_IDLE_MS - Date.now();
      const frontmost = document.visibilityState === "visible" && document.hasFocus() && remaining > 0;
      session.reportForeground(frontmost ? shown : undefined, renew);
      clearTimeout(idle);
      idle = frontmost && shown !== undefined ? setTimeout(() => report(), remaining) : undefined;
    };
    const changed = () => report();
    const blurred = () => {
      clearTimeout(idle);
      session.reportForeground(undefined);
    };
    const input = () => {
      lastInput.current = Date.now();
      report();
    };
    report();
    for (const event of INPUT_EVENTS) window.addEventListener(event, input, { capture: true, passive: true });
    window.addEventListener("focus", changed);
    window.addEventListener("blur", blurred);
    document.addEventListener("visibilitychange", changed);
    const interval = connection === undefined || shown === undefined ? undefined : setInterval(() => report(true), 15_000);
    return () => {
      clearTimeout(idle);
      clearInterval(interval);
      for (const event of INPUT_EVENTS) window.removeEventListener(event, input, true);
      window.removeEventListener("focus", changed);
      window.removeEventListener("blur", blurred);
      document.removeEventListener("visibilitychange", changed);
    };
  }, [session, connection, foregroundAgent, foregroundRoom, foregroundOuting]);
  const root = useRef<HTMLElement>(null);
  const planHeading = useRef<HTMLHeadingElement>(null);
  const dock = useRef<HTMLButtonElement>(null);
  const roomHeading = useRef<HTMLHeadingElement>(null);
  const peekHeading = useRef<HTMLHeadingElement>(null);
  const directHeading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<Element | null>(null);
  const profileFace = useRef<HTMLButtonElement>(null);
  const wanted = useRef<FocusTarget | undefined>(undefined);
  useEffect(() => {
    const target = wanted.current ?? (lostProfile ? "profile-opener" : undefined);
    if (lostProfile) setProfile(undefined);
    if (target === undefined) return;
    const floorHeading = planHeading.current?.closest("[inert]") ? null : planHeading.current;
    const from = target === "profile-opener" ? profileFace.current : opener.current;
    const element =
      typeof target === "object" ? (target.agent === directAgent ? directHeading.current : null)
      : target === "plan" ? planHeading.current
      : target === "room" ? roomHeading.current
      : target === "peek" ? peekHeading.current
      : target === "field" ? (root.current?.querySelector<HTMLElement>('#conversation [contenteditable="true"]') ?? roomHeading.current)
      : from instanceof HTMLElement && from.isConnected && from.closest("[inert], [hidden]") === null ? from
      : target === "profile-opener" ? (floorHeading ?? directHeading.current ?? peekHeading.current ?? roomHeading.current)
      : planHeading.current;
    if (!element) return;
    wanted.current = undefined;
    element.focus();
  });
  // The focus is given after a render. Asking for it has to bring one about: what was asked for may be on the
  // screen already, and then nothing else would.
  const [, rendered] = useReducer((count: number) => count + 1, 0);
  const want = (target: FocusTarget) => {
    wanted.current = target;
    rendered();
  };
  const open = (target: FocusTarget) => {
    opener.current = document.activeElement;
    want(target);
  };

  const onProfile: ProfileOpener = (resident, face) => {
    profileFace.current = face;
    setProfile({ key: keyOf(resident), route: routeKey });
  };
  const closeProfile = () => {
    setProfile(undefined);
    want("profile-opener");
  };
  const peek = (room: string) => {
    if (visiblePeek === undefined) open("peek");
    else want("peek");
    showConversation({ at: "peek", room });
  };
  const openDirect = (event: MouseEvent<HTMLAnchorElement>, agent: string, from: HTMLElement | null = event.currentTarget) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    opener.current = from;
    showConversation({ at: "dm", agent });
    want({ agent });
  };
  const toPlan = () => {
    want("opener");
    go({ at: "plan" });
  };
  const openTalk = () => {
    if (phone) open("room");
    else want("field");
    showConversation({ at: "talk" });
  };
  const openOuting = () => {
    open("room");
    showConversation({ at: "outing" });
  };
  const followOuting = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    openOuting();
  };
  const backFromNotice = () => {
    session.dismiss();
    want("plan");
    go({ at: "plan" });
  };
  const enter = (room: string) => {
    setEntryRoom(room);
    want("room");
    showConversation({ at: "talk", room }, route.at === "peek");
    void session.enter(room);
  };
  const leave = () => {
    want(phone ? "plan" : "room");
    if (phone) go({ at: "plan" });
    else if (route.at === "talk" && route.room !== undefined) go({ at: "talk" }, true);
    void session.leave();
  };
  const reactions = { touch, online, readOnly: false, edits: snapshot.reactionEdits, react: session.react, dismiss: session.dismissReaction };
  const shared = { you: house.you, residents, undelivered: snapshot.undelivered, phone, line: snapshot.line, onRetry: () => session.retry(), onRead: session.markRead, onProfile, readable, reactions };
  const nameOf = (room: string) => house.rooms.find(({ id }) => id === room)?.name ?? room;
  const noticeInRoom = entryFailed && notice.room === selected?.id;
  const noticeTitle =
    notice === undefined ? undefined
    : notice.kind === "full" ? words.enterFull(nameOf(notice.room))
    : notice.kind === "enter-failed" ? words.enterFailed(nameOf(notice.room))
    : notice.kind === "companions-left-out" ? words.companionsLeftOut(notice.agents, nameOf(notice.room))
    : notice.kind === "failed" ? words.failed
    : words.logoutUnconfirmed;
  const noticeBanner = notice ? (
    <Banner
      status={notice.kind === "failed" || notice.kind === "logout-unconfirmed" || notice.kind === "enter-failed" ? "error" : "warning"}
      title={noticeTitle}
      elevation="med"
      isDismissable
      dismissLabel={words.dismiss}
      onDismiss={() => session.dismiss()}
      {...(notice.kind === "logout-unconfirmed"
        ? { endContent: <Button label={words.logoutAgain} variant="secondary" size="sm" onClick={() => void session.logout()} /> }
        : entryFailed
          ? { endContent: <Button label={words.backToPlan} variant="secondary" size="sm" onClick={backFromNotice} /> }
          : {})}
    />
  ) : undefined;
  const notices = <div className="house-notices" role="status" aria-live="polite">{noticeInRoom ? undefined : noticeBanner}</div>;
  // Past what stands before the conversation on the screen now. On a phone's floor that is the way into it.
  const skip = (
    <a
      className="skip-link"
      href="#conversation"
      onClick={(event) => {
        event.preventDefault();
        const target = directAgent !== undefined ? directHeading.current : visiblePeek !== undefined && swapped ? peekHeading.current : phone && !showPlaceOnPhone ? (dock.current ?? planHeading.current) : roomHeading.current;
        target?.focus();
      }}
    >
      {words.skip}
    </a>
  );
  const plan = (
    <Plan
      house={house}
      mine={mine?.id}
      peek={visiblePeek?.id}
      online={online}
      phone={phone}
      foldControl={phone ? undefined : { folded, onToggle: togglePlan }}
      openTalkFromTile={phone || directAgent !== undefined || (selected !== undefined && selected.id !== mine?.id)}
      unread={count}
      lineNotice={<LineNotice line={snapshot.line} onRetry={() => session.retry()} />}
      heading={planHeading}
      dock={dock}
      onPeek={peek}
      onEnter={enter}
      onOpenTalk={openTalk}
      outing={outing}
      onOpenOuting={openOuting}
      onProfile={onProfile}
      onDirect={openDirect}
      deviceApi={session}
      onLogout={() => void session.logout()}
    />
  );
  const myPlacePane = (
    <MyPlace
      key={`talk:${openings.talk}:${openings.outing}`}
      {...shared}
      narrow={phone || (wide && stocked !== undefined) || (!folded && peeked !== undefined)}
      place={outingKey && outing ? { kind: "outing", outing } : conversation && { kind: "room", room: conversation }}
      access={access}
      reactions={{ ...reactions, readOnly: talkKey?.kind === "room" && access !== "member" }}
      entryNotice={noticeInRoom ? noticeBanner : undefined}
      log={snapshot.logs.get(talkId)}
      touch={touch}
      writing={writings.get(talkId) ?? NOTHING_WRITTEN}
      onWriting={writerOf(talkId)}
      onSay={(speech) => talkKey === undefined ? Promise.resolve("refused") : session.say(talkKey, speech)}
      onOlder={() => talkKey === undefined ? Promise.resolve() : session.older(talkKey)}
      onLeave={leave}
      onBack={toPlan}
      heading={roomHeading}
    />
  );
  const peekPane =
    peeked === undefined ? null : (
      <PeekRoom
        key={`peek:${openings.peek}`}
        {...shared}
        reactions={{ ...reactions, readOnly: true }}
        narrow
        room={peeked}
        hidden={hidePeek}
        readable={profiled === undefined || (wide && stocked !== undefined)}
        log={snapshot.logs.get(peeked.id)}
        mine={mine}
        swapped={swapped}
        unread={count}
        onOlder={() => session.older({ kind: "room", id: peeked.id })}
        onEnter={() => enter(peeked.id)}
        onClose={toPlan}
        onBackToMine={openTalk}
        heading={peekHeading}
      />
    );

  const directResident = directKey && residents.get(keyOf({ kind: "agent", id: directKey.id }));
  const directAvailability = directKey && directWith(house, directKey.id);
  const directPane = directKey === undefined ? null : (
    <Direct
      key={`${logKey(directKey)}:${openings.dm}`}
      {...shared}
      narrow={phone}
      resident={directResident}
      availability={directAvailability}
      onOuting={outingOpen ? followOuting : undefined}
      companion={house.location_sharing && directAvailability && directResident ? (
        <Companion house={house} availability={directAvailability} name={directResident.name} actions={companionActions} direct />
      ) : undefined}
      log={snapshot.logs.get(logKey(directKey))}
      touch={touch}
      writing={writings.get(logKey(directKey)) ?? NOTHING_WRITTEN}
      onWriting={writerOf(logKey(directKey))}
      onSay={(speech) => session.say(directKey, speech)}
      onOlder={() => session.older(directKey)}
      onBack={toPlan}
      heading={directHeading}
    />
  );

  const profileRoom = profiled && house.rooms.find(({ occupants }) => occupants.some((resident) => keyOf(resident) === keyOf(profiled)));
  const ownProfile = profiled !== undefined && keyOf(profiled) === keyOf(house.you);
  const personStatus = ownProfile ? house.you.person_status : profiled?.kind === "person" ? profiled.person_status : undefined;
  const profilePane = stocked && profile ? (
    <Stock key={stocked.id} agent={stocked.id} name={stocked.name} api={session} wide={wide} phone={phone}
      onBack={() => setProfile({ key: profile.key, route: routeKey })} onClose={closeProfile} />
  ) : profiled === undefined ? null : (
    <Profile
      key={keyOf(profiled)}
      resident={profiled}
      room={profileRoom?.name}
      wide={wide}
      phone={phone}
      awayConnected={profileRoom === undefined ? profileDirect?.connected : undefined}
      self={ownProfile}
      location={house.location_sharing === undefined ? undefined : ownProfile ? (
        <OwnWhereabouts sharing={house.location_sharing} direct={house.direct} residents={residents} load={session.locationReads} />
      ) : profileDirect ? (
        <Companion house={house} availability={profileDirect} name={profiled.name} actions={companionActions} />
      ) : undefined}
      personStatus={personStatus && <PersonProfileStatus status={personStatus} change={ownProfile ? session.changePersonStatus : undefined} online={online} />}
      wake={profileDirect && profiled.kind === "agent" && profiled.status && profiled.status.sleep.state !== "awake" ? (
        <WakeControl
          key={`${profiled.status.sleep.state}:${profiled.status.sleep.wake_at}`}
          name={profiled.name}
          sleep={profiled.status.sleep}
          online={online}
          request={(wake_at) => session.wake(profiled.id, { wake_at })}
        />
      ) : undefined}
      directUnread={house.unread.dms[profiled.id]}
      onDirect={profileDirect ? (event, agent) => openDirect(event, agent, profileFace.current) : undefined}
      onStock={profileDirect && profile ? () => setProfile({ ...profile, stock: true }) : undefined}
      onClose={closeProfile}
    />
  );

  if (phone) {
    const conversationPane = directPane ?? peekPane ?? (showPlaceOnPhone ? myPlacePane : null);
    const covered = conversationPane !== null;
    return (
      <main ref={root} className="house house-phone">
        {skip}
        {notices}
        <div className="house-plan" inert={covered}>
          {plan}
        </div>
        {conversationPane === null ? null : <div className="house-layer">{conversationPane}</div>}
        {profilePane}
      </main>
    );
  }
  const docked = stocked ? " house-stock" : profiled ? " house-profile" : "";
  return (
    <main ref={root} className={`house house-pc${visiblePeek !== undefined && !swapped ? " house-side" : ""}${folded ? " house-folded" : ""}${wide ? docked : ""}`}>
      {skip}
      {notices}
      <div className="house-plan">{plan}</div>
      {directPane ?? (swapped ? null : myPlacePane)}
      {peekPane}
      {profilePane}
    </main>
  );
}

function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
  );
}

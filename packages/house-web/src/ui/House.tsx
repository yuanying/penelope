import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { type MouseEvent, useEffect, useReducer, useRef, useState } from "react";

import { houseConversationKey, type HousePersonView } from "@penelope/contract";

import { layoutOf } from "../model/layout.ts";
import { hashOf, type Route } from "../model/route.ts";
import { directWith, type Session, type Snapshot } from "../model/session.ts";
import { ApprovalDesk, ApprovalEntry } from "./Approvals.tsx";
import { Companion, useCompanionActions } from "./Companion.tsx";
import { Direct } from "./Direct.tsx";
import { OwnWhereabouts } from "./Location.tsx";
import { Plan } from "./Plan.tsx";
import { Profile } from "./Profile.tsx";
import { ApprovalCounts, keyOf, type ProfileOpener, residentsOf } from "./residents.tsx";
import { LineNotice, MyPlace, PeekRoom } from "./Room.tsx";
import { useRoute } from "./route.ts";
import { NOTHING_WRITTEN, type Writing } from "./Speak.tsx";
import { Stock } from "./Stock.tsx";
import { useApprovals } from "./useApprovals.ts";
import { useFocusRequest } from "./useFocusRequest.ts";
import { useForegroundReport } from "./useForegroundReport.ts";
import { useMediaQuery } from "./useMediaQuery.ts";
import { WakeControl } from "./WakeControl.tsx";
import { words } from "./words.ts";

const PHONE = "(max-width: 767px)";
/** From this width a room looked into stands beside the person's own. Below it, it takes its place. */
const WIDE = "(min-width: 1200px)";
/** No keyboard to hold Shift on: Enter is a new line and the button sends. */
const TOUCH = "(pointer: coarse)";
const FOLDED_PLAN_KEY = "house-plan-folded";

export function House({ session, snapshot, house }: { session: Session; snapshot: Snapshot; house: HousePersonView }) {
  const companionActions = useCompanionActions(session);
  const desk = useApprovals(session, snapshot);
  const counts = desk.counts;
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
    desk.leave();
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

  const [lastOutingRoute, setLastOutingRoute] = useState<string>();
  const layout = layoutOf({
    house, route, width: phone ? "phone" : wide ? "wide" : "desktop", preferFolded,
    panel: desk.visible ? "approvals" : stocked ? "stock" : profiled ? "profile" : undefined,
    entryRoom, wasShowingOuting: lastOutingRoute === routeKey,
  });
  const { primary, mine, selected, peeked, visiblePeek, folded, directKey, talkKey, access, readable } = layout;
  const { automaticOuting, keepClosedOuting, outingOpen } = layout;
  const directAgent = directKey?.agent_id;
  useEffect(() => {
    if (keepClosedOuting) navigate({ at: "outing" }, true);
    setLastOutingRoute(automaticOuting && outingOpen ? routeKey : undefined);
  }, [automaticOuting, keepClosedOuting, navigate, outingOpen, routeKey]);

  const togglePlan = () => {
    const next = !folded;
    setPreferFolded(next);
    try {
      window.localStorage.setItem(FOLDED_PLAN_KEY, next ? "1" : "0");
    } catch {
      return;
    }
  };
  const talkId = talkKey === undefined ? "" : houseConversationKey(talkKey, house.you.id);
  const notice = snapshot.notice;
  const entryFailed = notice?.kind === "full" || notice?.kind === "enter-failed";
  if (entryRoom !== undefined && (entryRoom === mine?.id || (entryFailed && notice.room === entryRoom))) {
    setEntryRoom(undefined);
  }
  const count = mine === undefined ? 0 : house.unread.rooms[mine.id] ?? 0;
  const online = snapshot.line.kind === "open";

  const waiting = desk.list?.pending.length ?? 0;
  useEffect(() => {
    document.title = waiting ? `(${waiting}) 承認待ち · ${house.name}` : house.name;
    return () => { document.title = house.name; };
  }, [house.name, waiting]);
  const { viewedRoom, viewedOuting } = layout;
  useEffect(() => {
    if (directAgent !== undefined) session.show({ kind: "dm", agent_id: directAgent });
    else session.show(
      viewedRoom === undefined ? undefined : { kind: "room", room_id: viewedRoom },
      viewedOuting ? { kind: "outing" } : undefined,
    );
  }, [session, directAgent, viewedRoom, viewedOuting]);
  useForegroundReport(session, snapshot.line, layout.foreground);
  const focus = useFocusRequest(directAgent, lostProfile ? () => setProfile(undefined) : undefined);
  const onProfile: ProfileOpener = (resident, face) => {
    desk.leave();
    focus.profileFace.current = face;
    setProfile({ key: keyOf(resident), route: routeKey });
  };
  const closeProfile = () => {
    setProfile(undefined);
    focus.want("profile-opener");
  };
  const peek = (room: string) => {
    if (visiblePeek === undefined) focus.open("peek");
    else focus.want("peek");
    showConversation({ at: "peek", room });
  };
  const openDirect = (event: MouseEvent<HTMLAnchorElement>, agent: string, from: HTMLElement | null = event.currentTarget) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    focus.rememberOpener(from);
    showConversation({ at: "dm", agent });
    focus.want({ agent });
  };
  const toPlan = () => {
    focus.want("opener");
    go({ at: "plan" });
  };
  const openTalk = () => {
    if (phone) focus.open("room");
    else focus.want("field");
    showConversation({ at: "talk" });
  };
  const openOuting = () => {
    focus.open("room");
    showConversation({ at: "outing" });
  };
  const followOuting = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    openOuting();
  };
  const backFromNotice = () => {
    session.dismiss();
    focus.want("plan");
    go({ at: "plan" });
  };
  const enter = (room: string) => {
    setEntryRoom(room);
    focus.want("room");
    showConversation({ at: "talk", room }, route.at === "peek");
    void session.enter(room);
  };
  const leave = () => {
    focus.want(phone ? "plan" : "room");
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
  const skip = (
    <a
      className="skip-link"
      href="#conversation"
      onClick={(event) => {
        event.preventDefault();
        focus.skipTo(primary);
      }}
    >
      {words.skip}
    </a>
  );
  const sharing = house.location_sharing?.outing;
  const outing = layout.outing === undefined ? undefined : {
    owner: layout.outing.owner_id,
    name: words.outingTitle(outingOpen ? sharing?.location?.place : undefined),
    occupants: outingOpen ? [
      residents.get(keyOf(house.you)) ?? { ...house.you, connected: true },
      ...house.away.filter(({ kind, id }) => kind === "agent" && sharing?.companions.includes(id)),
    ] : [],
    open: outingOpen,
  };
  const plan = (
    <Plan
      house={house}
      mine={mine?.id}
      peek={peeked?.id}
      wideFloor={layout.wideFloor}
      online={online}
      phone={phone}
      foldControl={phone || wide ? undefined : { folded, onToggle: togglePlan }}
      openTalkFromTile={layout.openTalkFromTile}
      unread={count}
      lineNotice={<LineNotice line={snapshot.line} onRetry={() => session.retry()} />}
      heading={focus.planHeading}
      dock={focus.dock}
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
      narrow={layout.placeNarrow}
      place={talkKey?.kind === "outing" && outing ? { kind: "outing", outing } : layout.conversation && { kind: "room", room: layout.conversation }}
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
      heading={focus.roomHeading}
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
        hidden={layout.hidePeek}
        readable={layout.peekReadable}
        log={snapshot.logs.get(peeked.id)}
        mine={mine}
        swapped={layout.swapped}
        unread={count}
        onOlder={() => session.older({ kind: "room", room_id: peeked.id })}
        onEnter={() => enter(peeked.id)}
        onClose={toPlan}
        onBackToMine={openTalk}
        heading={focus.peekHeading}
      />
    );

  const directResident = directKey && residents.get(keyOf({ kind: "agent", id: directKey.agent_id }));
  const { directAvailability } = layout;
  const directId = directKey === undefined ? "" : houseConversationKey(directKey, house.you.id);
  const directPane = directKey === undefined ? null : (
    <Direct
      key={`${directId}:${openings.dm}`}
      {...shared}
      narrow={phone}
      resident={directResident}
      availability={directAvailability}
      onOuting={outingOpen ? followOuting : undefined}
      companion={house.location_sharing && directAvailability && directResident ? (
        <Companion house={house} availability={directAvailability} name={directResident.name} actions={companionActions} direct />
      ) : undefined}
      log={snapshot.logs.get(directId)}
      touch={touch}
      writing={writings.get(directId) ?? NOTHING_WRITTEN}
      onWriting={writerOf(directId)}
      onSay={(speech) => session.say(directKey, speech)}
      onOlder={() => session.older(directKey)}
      onBack={toPlan}
      heading={focus.directHeading}
    />
  );

  const profileRoom = profiled && house.rooms.find(({ occupants }) => occupants.some((resident) => keyOf(resident) === keyOf(profiled)));
  const ownProfile = profiled !== undefined && keyOf(profiled) === keyOf(house.you);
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
      personStatus={profiled.kind === "person" ? {
        status: ownProfile ? house.you.person_status : profiled.person_status,
        change: ownProfile ? session.changePersonStatus : undefined,
        online,
      } : undefined}
      approvals={profiled.kind === "agent" && counts.has(profiled.id) && (
        <button type="button" className="approval-link" onClick={(event) => desk.show(event.currentTarget)}>
          承認待ち {counts.get(profiled.id)} 件　窓口で見る
        </button>
      )}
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
      onDirect={profileDirect ? (event, agent) => openDirect(event, agent, focus.profileFace.current) : undefined}
      onStock={profileDirect && profile ? () => setProfile({ ...profile, stock: true }) : undefined}
      onClose={closeProfile}
    />
  );

  const conversationPane = primary === "direct" ? directPane
    : primary === "peek" ? peekPane
    : primary === "place" ? myPlacePane
    : null;
  const entry = <ApprovalEntry desk={desk} residents={residents} onOpen={(from) => {
    if (desk.visible) return;
    setProfile(undefined);
    desk.show(from);
  }} />;
  const docked = desk.visible ? " house-desk" : stocked ? " house-stock" : profiled ? " house-profile" : "";
  const pc = `house-pc${layout.sidePeek ? " house-side" : ""}${folded ? " house-folded" : ""}${wide ? " house-wide" + docked : ""}`;
  return (
    <main ref={focus.root} className={`house ${phone ? "house-phone" : pc}`}>
      {skip}
      {notices}
      <ApprovalCounts value={counts}>
        <div className="house-plan" inert={phone && primary !== "plan"}>
          {(!phone || primary === "plan") && entry}
          {plan}
        </div>
        {phone ? conversationPane && <div className="house-layer">{entry}{conversationPane}</div> : <>
          {primary === "peek" ? null : conversationPane}
          {peekPane}
        </>}
        {!desk.visible && profilePane}
      </ApprovalCounts>
      {desk.visible && <ApprovalDesk desk={desk} wide={wide} phone={phone} residents={residents} />}
    </main>
  );
}

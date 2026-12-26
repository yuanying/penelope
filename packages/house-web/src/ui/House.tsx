import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { type MouseEvent, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";

import { houseConversationKey, type HousePersonView } from "@penelope/contract";

import { whereabouts } from "../model/dm.ts";
import { layoutOf } from "../model/layout.ts";
import { hashOf, type Route } from "../model/route.ts";
import { directWith, type Session, type Snapshot } from "../model/session.ts";
import { AccountBar } from "./AccountBar.tsx";
import { ApprovalDesk, ApprovalEntry, ApprovalNotice } from "./Approvals.tsx";
import { Companion, useCompanionActions } from "./Companion.tsx";
import { Direct } from "./Direct.tsx";
import { DeskPanel } from "./DeskPanel.tsx";
import { DmEntry, DmList, useDmArrival } from "./DmList.tsx";
import { OwnWhereabouts } from "./Location.tsx";
import { Plan } from "./Plan.tsx";
import { Profile } from "./Profile.tsx";
import { ApprovalCounts, identitiesOf, keyOf, type ProfileOpener, residentsOf } from "./residents.tsx";
import { LineNotice, MyPlace, PeekRoom } from "./Room.tsx";
import { useRoute } from "./route.ts";
import { NOTHING_WRITTEN, type Writing } from "./Speak.tsx";
import { Stock } from "./Stock.tsx";
import { useApprovals } from "./useApprovals.ts";
import { useFocusRequest } from "./useFocusRequest.ts";
import { useForegroundReport } from "./useForegroundReport.ts";
import { useMediaQuery } from "./useMediaQuery.ts";
import { useResidence } from "./useResidence.ts";
import { MoveControl } from "./MoveControl.tsx";
import { SleepControl } from "./SleepControl.tsx";
import { useWidgetPresses } from "./useRoomWidgets.ts";
import { useWidgetColumn, useWidgetPanel } from "./WidgetPanel.tsx";
import { words } from "./words.ts";

const PHONE = "(max-width: 767px)";
/** 320px floor + at least 420px for the conversation + the widest (460px) desk. */
const WIDE = "(min-width: 1200px)";
/** No keyboard to hold Shift on: Enter is a new line and the button sends. */
const TOUCH = "(pointer: coarse)";

export function House({ session, snapshot, house }: { session: Session; snapshot: Snapshot; house: HousePersonView }) {
  const residence = useResidence(session, house);
  const companionActions = useCompanionActions(session);
  const phone = useMediaQuery(PHONE);
  const wide = useMediaQuery(WIDE);
  const touch = useMediaQuery(TOUCH) || phone;
  const [route, navigate, dm, closeDm] = useRoute();
  const wasInDm = useRef(false);
  const [confirming, setConfirming] = useState(false);
  const [openings, countOpening] = useReducer(
    (counts, at: Exclude<Route["at"], "plan">) => ({ ...counts, [at]: counts[at] + 1 }),
    { talk: 0, outing: 0, peek: 0, dm: 0 },
  );
  const routeKey = hashOf(route);
  const [profile, setProfile] = useState<{ key: string; route: string; overDm: boolean; stock?: true }>();
  const residents = residentsOf(house);
  const identities = identitiesOf(residents, house.direct);
  const self = { ...house.you, connected: true };
  const activeProfile = profile?.route !== routeKey ? undefined : profile.key === keyOf(self) ? self : identities.get(profile.key);
  const inDm = !!dm && !(activeProfile && profile?.overDm);
  const desk = useApprovals(session, snapshot, inDm);
  const counts = desk.counts;
  const profiled = inDm ? undefined : activeProfile;
  const profileDirect = profiled?.kind === "agent" ? directWith(house, profiled.id) : undefined;
  const stocked = profile?.stock && profileDirect ? profiled : undefined;
  const lostProfile = profile?.route === routeKey && activeProfile === undefined;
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
    house, route, width: phone ? "phone" : wide ? "wide" : "desktop",
    agent: dm?.agent,
    panel: inDm ? "dm" : desk.visible ? "approvals" : stocked ? "stock" : profiled ? "profile" : undefined,
    entryRoom, wasShowingOuting: lastOutingRoute === routeKey,
  });
  const { primary, mine, selected, peeked, visiblePeek, directKey, talkKey, access, readable } = layout;
  const { automaticOuting, keepClosedOuting, outingOpen } = layout;
  const directAgent = directKey?.agent_id;
  useEffect(() => {
    if (keepClosedOuting && !inDm) navigate({ at: "outing" }, true);
    setLastOutingRoute(automaticOuting && outingOpen ? routeKey : undefined);
  }, [automaticOuting, keepClosedOuting, navigate, outingOpen, routeKey, inDm]);

  const talkId = talkKey === undefined ? "" : houseConversationKey(talkKey, house.you.id);
  const notice = snapshot.notice;
  const entryFailed = notice?.kind === "full" || notice?.kind === "enter-failed";
  if (entryRoom !== undefined && (entryRoom === mine?.id || (entryFailed && notice.room === entryRoom))) {
    setEntryRoom(undefined);
  }
  const count = mine === undefined ? 0 : house.unread.rooms[mine.id] ?? 0;
  const online = snapshot.line.kind === "open";

  const waiting = desk.list?.pending.length ?? 0;
  const unread = house.direct.reduce((sum, { agent_id }) => sum + (house.unread.dms[agent_id] ?? 0), 0);
  useEffect(() => {
    document.title = [waiting && `(${waiting}) 承認待ち`, unread && `(${unread}) DM`, house.name].filter(Boolean).join(" · ");
    return () => { document.title = house.name; };
  }, [house.name, waiting, unread]);
  const { viewedRoom, viewedOuting } = layout;
  useEffect(() => {
    session.show(
      viewedRoom === undefined ? undefined : { kind: "room", room_id: viewedRoom },
      viewedOuting ? { kind: "outing" } : undefined,
      directAgent === undefined ? undefined : { kind: "dm", agent_id: directAgent },
    );
  }, [session, directAgent, viewedRoom, viewedOuting]);
  const docked = inDm || desk.visible ? " house-desk" : stocked ? " house-stock" : profiled ? " house-profile" : "";
  const focus = useFocusRequest(directAgent, lostProfile ? () => setProfile(undefined) : undefined);
  const column = useWidgetColumn();
  const presses = useWidgetPresses(session);
  const widgets = useWidgetPanel(session, snapshot, {
    column, presses,
    room: primary === "place" && talkKey?.kind === "room" ? layout.conversation : undefined,
    phone, dock: wide && !docked && !visiblePeek, peek: false, roomHeading: focus.roomHeading,
  });
  const ownPeek = visiblePeek !== undefined && visiblePeek.id === mine?.id;
  const peekWidgets = useWidgetPanel(session, snapshot, {
    column, presses,
    room: visiblePeek, phone, dock: wide && !docked && ownPeek, peek: !ownPeek, roomHeading: focus.peekHeading,
  });
  const covered = confirming || widgets.covered || peekWidgets.covered;
  useForegroundReport(session, snapshot.line, covered ? undefined : layout.foreground);
  useLayoutEffect(() => {
    const closed = wasInDm.current && !dm;
    wasInDm.current = !!dm;
    if (!closed || desk.visible) return;
    // A private draft must never hand the caret back to a public editor.
    // A restored modal keeps focus inside it instead of on the floor behind it.
    const entry = document.querySelector<HTMLElement>("dialog[open] .dm-link") ??
      document.querySelector<HTMLElement>(".desk-entries .dm-entry");
    entry?.focus({ preventScroll: true });
  }, [dm, desk.visible]);
  const onProfile: ProfileOpener = (resident, face) => {
    desk.leave();
    focus.profileFace.current = face;
    setProfile({ key: keyOf(resident), route: routeKey, overDm: inDm });
  };
  const closeProfile = () => {
    setProfile(undefined);
    if (profile?.overDm && dm?.agent) focus.want({ agent: dm.agent });
    else focus.want("profile-opener");
  };
  const peek = (room: string) => {
    if (visiblePeek === undefined) focus.open("peek");
    else focus.want("peek");
    showConversation({ at: "peek", room });
  };
  const showDm = (agent?: string) => {
    if (profile?.overDm || !agent) setProfile(undefined);
    desk.leave();
    countOpening("dm");
    navigate(agent ? { at: "dm", agent } : { at: "dm" });
    if (agent) focus.want({ agent });
  };
  const openDirect = (event: MouseEvent<HTMLAnchorElement>, agent: string) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    showDm(agent);
  };
  const toList = () => navigate({ at: "dm" }, true);
  const arrival = useDmArrival(house, identities, directAgent, showDm);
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
  const shared = { you: house.you, residents: identities, undelivered: snapshot.undelivered, phone, line: snapshot.line, onRetry: () => session.retry(), onRead: session.markRead, onProfile, readable: readable && !covered, reactions };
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
      sidebar={layout.sidebar}
      online={online}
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
    />
  );
  const myPlacePane = (
    <MyPlace
      key={`talk:${openings.talk}:${openings.outing}`}
      {...shared}
      direct={house.direct}
      directUnread={house.unread.dms}
      onDirect={openDirect}
      onReset={session.resetDescription}
      widgetEntry={widgets.entry}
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
        onReset={session.resetDescription}
        widgetEntry={peekWidgets.entry}
        readable={layout.peekReadable && !covered}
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

  const { directAvailability } = layout;
  const directResident = directKey && identities.get(keyOf({ kind: "agent", id: directKey.agent_id }));
  const directId = directKey === undefined ? "" : houseConversationKey(directKey, house.you.id);
  const directPane = directKey === undefined ? null : (
    <Direct
      key={`${directId}:${openings.dm}`}
      {...shared}
      narrow
      room={house.rooms.find(({ occupants }) => occupants.some(({ kind, id }) => kind === "agent" && id === directAgent))?.name}
      sameRoom={mine?.occupants.some(({ kind, id }) => kind === "agent" && id === directAgent) ?? false}
      residence={residence}
      readable={!covered}
      place={directAvailability ? whereabouts(house, directAvailability) : ""}
      onList={toList}
      onCover={setConfirming}
      resident={directResident}
      availability={directAvailability}
      companion={house.location_sharing && directAvailability && directResident ? (
        <Companion house={house} availability={directAvailability} name={directResident.name} actions={companionActions} direct />
      ) : undefined}
      log={snapshot.logs.get(directId)}
      touch={touch}
      writing={writings.get(directId) ?? NOTHING_WRITTEN}
      onWriting={writerOf(directId)}
      onSay={(speech) => session.say(directKey, speech)}
      onOlder={() => session.older(directKey)}
      onBack={closeDm}
      heading={focus.directHeading}
    />
  );

  const profileRoom = profiled && house.rooms.find(({ occupants }) => occupants.some((resident) => keyOf(resident) === keyOf(profiled)));
  const ownProfile = profiled !== undefined && keyOf(profiled) === keyOf(house.you);
  const openApprovals = (from: HTMLElement) => {
    if (desk.visible) {
      if (desk.submission?.status !== "sending") desk.close();
      return;
    }
    if (dm) closeDm();
    setProfile(undefined);
    desk.show(from);
  };
  const arrivals = <>
    <ApprovalNotice desk={desk} residents={identities} onOpen={openApprovals} />
    {arrival}
  </>;
  const bar = (
    <AccountBar you={house.you} open={ownProfile && !desk.visible}
      onProfile={(face) => ownProfile && !desk.visible ? closeProfile() : onProfile(self, face)}>
      <ApprovalEntry desk={desk} onOpen={openApprovals} />
      {house.direct.length > 0 && <DmEntry count={unread} visible={inDm}
        onOpen={() => inDm ? closeDm() : showDm()} />}
    </AccountBar>
  );
  // Phone sheets are modal: keep the single active bar inside the top sheet,
  // not behind its backdrop. It takes its own row below the editor.
  const phoneBar = phone ? bar : null;
  const profilePane = stocked && profile ? (
    <Stock key={stocked.id} agent={stocked.id} name={stocked.name} api={session} wide={wide} phone={phone}
      onBack={() => setProfile({ key: profile.key, route: routeKey, overDm: profile.overDm })} onClose={closeProfile} />
  ) : profiled === undefined ? null : (
    <Profile
      key={keyOf(profiled)}
      resident={profiled}
      room={profileRoom?.name}
      wide={wide}
      phone={phone}
      direct={profileDirect}
      self={ownProfile}
      account={ownProfile ? { devices: house.direct.length ? session : undefined, logout: () => void session.logout() } : undefined}
      footer={ownProfile ? phoneBar : null}
      location={house.location_sharing === undefined ? undefined : ownProfile ? (
        <OwnWhereabouts sharing={house.location_sharing} direct={house.direct} residents={residents} load={session.locationReads} />
      ) : profileDirect?.resident ? (
        <Companion house={house} availability={profileDirect} name={profiled.name} actions={companionActions} />
      ) : undefined}
      personStatus={profiled.kind === "person" ? {
        status: ownProfile ? house.you.person_status : profiled.person_status,
        change: ownProfile ? session.changePersonStatus : undefined,
        online,
      } : undefined}
      approvals={profiled.kind === "agent" && counts.has(profiled.id) && (
        <button type="button" className="approval-link" onClick={(event) => { if (dm) closeDm(); desk.show(event.currentTarget); }}>
          承認待ち {counts.get(profiled.id)} 件　窓口で見る
        </button>
      )}
      move={profileDirect?.resident && (
        <MoveControl
          name={profiled.name}
          rooms={house.rooms}
          currentRoom={profileRoom?.id}
          online={online}
          request={(room) => session.move(profiled.id, room)}
        />
      )}
      sleepControl={profileDirect && profiled.kind === "agent" && (
        <SleepControl
          name={profiled.name}
          sleep={profileDirect.sleep}
          online={online && profileDirect.connected && !profileDirect.paused}
          request={(wake_at) => session.sleep(profiled.id, { wake_at })}
          wake={(wake_at) => session.wake(profiled.id, { wake_at })}
        />
      )}
      directUnread={house.unread.dms[profiled.id]}
      onDirect={profileDirect ? openDirect : undefined}
      onStock={profileDirect?.resident && profile ? () => setProfile({ ...profile, stock: true }) : undefined}
      onClose={closeProfile}
    />
  );

  const conversationPane = primary === "peek" ? peekPane
    : primary === "place" ? myPlacePane
    : null;
  const pc = `house-pc${layout.sidePeek ? " house-side" : ""}${wide ? " house-wide" + docked : ""}`;
  return (
    <main ref={focus.root} className={`house ${phone ? "house-phone" : pc}`}>
      {skip}
      {notices}
      <ApprovalCounts value={counts}>
        <div className="house-plan" inert={phone && primary !== "plan"}>
          {(!phone || primary === "plan") && arrivals}
          {plan}
          {!phone && bar}
        </div>
        {phone ? conversationPane && <div className="house-layer">{arrivals}{conversationPane}</div> : <>
          {primary === "peek" ? null : conversationPane}
          {layout.drawerPeek ? (
            <DeskPanel className="peek-drawer" label={words.peekedRoom} close={toPlan} wide={false} phone={false}>
              {peekPane}
            </DeskPanel>
          ) : peekPane}
        </>}
        {!inDm && !desk.visible && !ownProfile && phoneBar}
        {!desk.visible && profilePane}
        {inDm && <DeskPanel className={directPane ? "dm-panel" : "desk dm-list"} label="DM" close={closeDm} wide={wide} phone={phone}>
          {directPane ?? <DmList house={house} residents={identities} onDirect={openDirect} close={closeDm} />}
          {phoneBar}
        </DeskPanel>}
        {widgets.panel}
        {peekWidgets.panel}
      </ApprovalCounts>
      {desk.mounted && <ApprovalDesk desk={desk} wide={wide} phone={phone} residents={identities} footer={phoneBar} />}
    </main>
  );
}

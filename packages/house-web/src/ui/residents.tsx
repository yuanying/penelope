import { Avatar } from "@astryxdesign/core/Avatar";
import { Icon } from "@astryxdesign/core/Icon";
import { createContext, type MouseEvent, type ReactNode, useContext } from "react";

import type { AgentActivity, Expression, HouseActor, HouseAwayResident, HousePersonOccupant, HousePersonView, HousePersonIdentity } from "@penelope/contract";

import { hashOf } from "../model/route.ts";
import { ExternalIcon, MoonIcon, WarningIcon } from "./icons.tsx";
import { PersonNoteLine, PersonSleepLine } from "./PersonStatus.tsx";
import { UnreadBadge } from "./UnreadBadge.tsx";
import { activityLabel, timeOf, withUnread, words } from "./words.ts";

export const ApprovalCounts = createContext<ReadonlyMap<string, number>>(new Map());

export type Shown = HousePersonOccupant | HouseAwayResident;
type AvatarResident = Shown | HousePersonIdentity;
export type ProfileOpener = (resident: Shown, face: HTMLButtonElement) => void;

type ProfileTrigger = { onProfile?: ProfileOpener | undefined };

export function residentsOf(house: HousePersonView): ReadonlyMap<string, Shown> {
  const all: Shown[] = [...house.rooms.flatMap(({ occupants }) => occupants), ...house.away];
  return new Map(all.map((resident) => [keyOf(resident), resident]));
}

/** One who spoke may no longer be a resident: the record still gives the name. */
export function speakerOf(residents: ReadonlyMap<string, Shown>, actor: HouseActor): Shown {
  return residents.get(keyOf(actor)) ?? (actor.kind === "agent" ? { ...actor, kind: "agent" }
    : { ...actor, kind: "person", connected: false, person_status: { sleep: null, note: null } });
}

export const keyOf = ({ kind, id }: Pick<HouseActor, "kind" | "id">) => `${kind}:${id}`;

function statusOf(resident: AvatarResident) {
  return resident.kind === "agent" ? resident.status : undefined;
}

/** Falling asleep and asleep are one to the screen: what is said reaches neither (ADR-0115, 4). */
export function isAsleep(resident: AvatarResident): boolean {
  const status = statusOf(resident);
  return status != null && status.sleep.state !== "awake";
}

function isResidentAsleep(resident: AvatarResident): boolean {
  return resident.kind === "person" ? resident.person_status.sleep?.state === "asleep" : isAsleep(resident);
}

export function residentNameWithSleep(resident: Shown): string {
  return isResidentAsleep(resident) ? resident.name + words.asleepMark : resident.name;
}

export type BusyActivity = Exclude<AgentActivity, "idle">;

export function busyActivity(resident: AvatarResident): BusyActivity | undefined {
  const status = statusOf(resident);
  const activity = !isDown(resident) && status?.sleep.state === "awake" ? status.activity : undefined;
  return activity === "idle" ? undefined : activity;
}

export function BusyDots() {
  return <span className="busy-dots" aria-hidden><i /><i /><i /></span>;
}

function isDown(resident: AvatarResident): boolean {
  return resident.kind === "agent" && "connected" in resident && !resident.connected;
}

export type AvatarSize = 24 | 32 | 36 | 40 | 96;

/**
 * `plain` draws the picture as it is, for the conversation. Elsewhere a
 * sleeper has a moon over the same picture and one the house does not hear
 * from is faded. `named` is for where no name stands beside the picture.
 */
export function avatarOf(resident: AvatarResident, expression: Expression = "neutral"): string | undefined {
  return (resident.kind === "agent" ? resident.avatar_urls?.[expression] ?? resident.avatar_urls?.neutral : undefined) ?? resident.avatar_url;
}

type AvatarProps = { resident: AvatarResident; size: AvatarSize; expression?: Expression | undefined; plain?: boolean; named?: boolean };

export function ResidentAvatar({ resident, size, expression, plain = false, named = false, approval = false }: AvatarProps & { approval?: boolean }) {
  const asleep = !plain && isResidentAsleep(resident);
  const src = avatarOf(resident, expression);
  return (
    <span className={!plain && isDown(resident) ? "resident-avatar resident-avatar-down" : "resident-avatar"}>
      <Avatar
        {...(src === undefined ? {} : { src })}
        name={resident.name}
        alt={named ? `${resident.name}${asleep ? words.asleepMark : ""}` : ""}
        size={size}
        shape="rounded"
        tooltip={false}
      />
      {approval && <span className="approval-mark" aria-hidden>承</span>}
      {asleep ? (
        <span className="resident-moon" aria-hidden>
          <MoonIcon width={Math.max(10, Math.round(size * 0.3))} height={Math.max(10, Math.round(size * 0.3))} />
        </span>
      ) : !plain && busyActivity(resident) ? (
        <span className="resident-busy"><BusyDots /></span>
      ) : null}
    </span>
  );
}

export function ProfileFace({ onProfile, showApproval = false, ...avatar }: AvatarProps & { resident: Shown; showApproval?: boolean } & ProfileTrigger) {
  const counts = useContext(ApprovalCounts);
  if (!onProfile) return <ResidentAvatar {...avatar} />;
  const { resident } = avatar;
  const approval = showApproval && resident.kind === "agent" && counts.has(resident.id);
  return (
    <button type="button" className="profile-face" aria-label={words.openProfile(resident.name)}
      aria-description={approval ? "承認待ち" :
        !avatar.plain && resident.kind === "person" && isResidentAsleep(resident) ? words.asleep : undefined}
      onClick={(event) => onProfile(resident, event.currentTarget)}>
      <span aria-hidden><ResidentAvatar {...avatar} named={false} approval={approval} /></span>
    </button>
  );
}

function personalPage(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.href.includes("#") ? url.href : undefined;
  } catch {
    return undefined;
  }
}

type DirectOpener = (event: MouseEvent<HTMLAnchorElement>, agent: string) => void;

type DirectLinkProps = { onDirect?: DirectOpener | undefined; directUnread?: number | undefined };

export function ResidentLinks({ resident, onDirect, directUnread = 0, profile = false }: { resident: Shown; profile?: boolean } & DirectLinkProps) {
  if (resident.kind !== "agent") return null;
  const personal = personalPage(resident.personal_url);
  if (!personal && !onDirect) return null;
  return (
    <div className="resident-links">
      {onDirect ? (
        <a className="resident-link" href={hashOf({ at: "dm", agent: resident.id })} aria-label={withUnread(profile ? words.direct : words.directWith(resident.name), directUnread)} onClick={(event) => onDirect(event, resident.id)}>
          {words.direct}
          <UnreadBadge count={directUnread} />
        </a>
      ) : null}
      {personal ? (
        <>
          <a className="resident-link" href={personal} target="_blank" rel="noreferrer" aria-label={words.personalOf(resident.name)}>
            {words.personal}
            <ExternalIcon width={12} height={12} aria-hidden />
          </a>
          {profile ? null : (
            <a className="resident-link" href={`${personal}#/record`} target="_blank" rel="noreferrer" aria-label={words.activityRecordOf(resident.name)}>
              {words.activityRecord}
              <ExternalIcon width={12} height={12} aria-hidden />
            </a>
          )}
        </>
      ) : null}
    </div>
  );
}

export function StateLine({ resident, self, separateActivity = false, disconnectedLabel = words.disconnected }: { resident: Shown; self: boolean; separateActivity?: boolean; disconnectedLabel?: string | undefined }) {
  const status = statusOf(resident);
  const connected = "connected" in resident ? resident.connected : status != null;
  if (!connected) {
    return (
      <div className="resident-state resident-state-down">
        <Icon icon={WarningIcon} size="xsm" color="inherit" />
        {disconnectedLabel}
      </div>
    );
  }
  if (status != null && status.sleep.state !== "awake") {
    return (
      <div className="resident-state resident-state-asleep">
        <Icon icon={MoonIcon} size="xsm" color="inherit" />
        {words.asleepUntil(timeOf(status.sleep.wake_at))}
      </div>
    );
  }
  return (
    <div className="resident-state">
      <span className="resident-dot" aria-hidden />
      {resident.kind === "agent" ? (!separateActivity ? activityLabel(status?.activity) : undefined) ?? words.awake : self ? words.thisScreen : words.screenOpen}
    </div>
  );
}

export function ResidentDetails({ resident, showMoodFace = false }: { resident: Shown; showMoodFace?: boolean }) {
  const status = statusOf(resident);
  if (!status) return null;
  const sleepiness = Math.round(status.sleepiness);
  return (
    <>
      {status.mood ? (
        <div className="resident-mood">
          {showMoodFace && status.mood_face ? <span className="profile-mood-face" aria-hidden><ResidentAvatar resident={resident} size={24} expression={status.mood_face} plain /></span> : null}
          「{status.mood}」
        </div>
      ) : null}
      <div className="resident-sleepiness" role="img" aria-label={words.sleepinessOf(sleepiness)}>
        <span>{words.sleepiness}</span>
        <span className="resident-bar"><span style={{ width: `${Math.min(100, Math.max(0, status.sleepiness))}%` }} /></span>
        <span className="resident-number">{sleepiness}</span>
      </div>
    </>
  );
}

export function ResidentCard({ resident, self, onProfile, compact = false, showApproval = false, ...direct }: { resident: Shown; self: boolean; compact?: boolean; showApproval?: boolean } & DirectLinkProps & ProfileTrigger) {
  return (
    <li className="resident">
      <ProfileFace showApproval={showApproval} resident={resident} size={compact ? 32 : 40} onProfile={onProfile} />
      <div className="resident-body">
        <div className="resident-name">
          <span className="resident-name-text" translate="no">
            {resident.name}
          </span>
          {self ? <span className="resident-self">{words.self}</span> : null}
        </div>
        <PersonStatusLines resident={resident} showMoon={!compact} />
        {!compact || isAsleep(resident) || busyActivity(resident) || isDown(resident) ? <StateLine resident={resident} self={self} /> : null}
        {!compact && <ResidentDetails resident={resident} />}
        <ResidentLinks resident={resident} {...direct} />
      </div>
    </li>
  );
}

function PersonStatusLines({ resident, showMoon = true }: { resident: Shown; showMoon?: boolean }) {
  if (resident.kind !== "person") return null;
  return <>
    <PersonNoteLine note={resident.person_status.note} />
    <PersonSleepLine sleep={resident.person_status.sleep} showMoon={showMoon} />
  </>;
}

export function CompactResident({ resident, detail, onProfile }: { resident: Shown; detail?: ReactNode } & ProfileTrigger) {
  return (
    <li className={resident.kind === "person" ? "rail-resident rail-resident-person" : "rail-resident"}>
      <ProfileFace showApproval resident={resident} size={24} plain={resident.kind === "agent"} onProfile={onProfile} />
      <div className="resident-body">
        <div className="rail-name" title={resident.name} translate="no">{resident.name}</div>
        <PersonStatusLines resident={resident} showMoon={false} />
        {detail}
      </div>
    </li>
  );
}

export function AwayResident({ resident, self, detail, compact, faceSize, onProfile, ...direct }: { resident: HouseAwayResident; self: boolean; detail?: ReactNode; compact: boolean; faceSize: 32 | 40 } & DirectLinkProps & ProfileTrigger) {
  if (compact) return <CompactResident resident={resident} detail={detail} onProfile={onProfile} />;
  return (
    <li className="resident resident-away">
      <ProfileFace showApproval resident={resident} size={faceSize} plain={resident.kind === "agent"} onProfile={onProfile} />
      <div className="resident-body">
        <div className="resident-name">
          <span className="resident-name-text" translate="no">
            {resident.name}
          </span>
          {self ? <span className="resident-self">{words.self}</span> : null}
        </div>
        <PersonStatusLines resident={resident} />
        {detail}
        <ResidentLinks resident={resident} {...direct} />
      </div>
    </li>
  );
}

export function ResidentStack({ residents, size, max, onProfile }: { residents: readonly Shown[]; size: AvatarSize; max?: number } & ProfileTrigger) {
  return (
    <span className={`resident-stack${onProfile ? " resident-stack-actions" : ""}`}>
      {residents.slice(0, max).map((resident) => (
        <ProfileFace key={keyOf(resident)} resident={resident} size={size} named onProfile={onProfile} />
      ))}
    </span>
  );
}

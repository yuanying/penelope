import { Icon } from "@astryxdesign/core/Icon";

import type { HousePersonSleep, HousePersonStatusNote } from "@penelope/contract";

import { MoonIcon } from "./icons.tsx";
import { useOverdue } from "./useOverdue.ts";
import { dayOf, timeOf, words } from "./words.ts";

export function PersonSleepLine({ sleep, profile = false, showMoon = true }: { sleep: HousePersonSleep | null | undefined; profile?: boolean; showMoon?: boolean }) {
  const asleep = sleep?.state === "asleep";
  const wakeAt = asleep ? sleep.wake_at : undefined;
  const deadline = wakeAt === undefined ? NaN : Date.parse(wakeAt);
  const overdue = useOverdue(deadline);
  if (!asleep) {
    return profile ? <p className="resident-state">{sleep?.state === "awake" ? words.awake : words.sleepNotSet}</p> : null;
  }
  return (
    <div className="resident-state resident-state-asleep">
      {showMoon && <Icon icon={MoonIcon} size="xsm" color="inherit" />}
      {wakeAt === undefined || !Number.isFinite(deadline) ? words.asleep :
        overdue ? words.personWakeOverdue(timeOf(wakeAt)) : words.personAsleepUntil(timeOf(wakeAt))}
    </div>
  );
}

export function PersonNoteLine({ note, profile = false }: { note: HousePersonStatusNote | null | undefined; profile?: boolean }) {
  if (!note) return null;
  return (
    <>
      <p className="resident-note" dir="auto">{note.text}</p>
      {profile && <time className="profile-note-time" dateTime={note.written_at}>{words.statusNoteWritten(dayOf(note.written_at), timeOf(note.written_at))}</time>}
    </>
  );
}

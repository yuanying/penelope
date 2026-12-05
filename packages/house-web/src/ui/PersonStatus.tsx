import { Icon } from "@astryxdesign/core/Icon";
import { useEffect, useState } from "react";

import type { HousePersonSleep, HousePersonStatusNote } from "@penelope/contract";

import { MoonIcon } from "./icons.tsx";
import { dayOf, timeOf, words } from "./words.ts";

export function PersonSleepLine({ sleep, profile = false }: { sleep: HousePersonSleep | null | undefined; profile?: boolean }) {
  const asleep = sleep?.state === "asleep";
  const wakeAt = asleep ? sleep.wake_at : undefined;
  const overdue = useOverdue(wakeAt);
  if (!asleep) {
    return profile ? <p className="resident-state">{sleep?.state === "awake" ? words.awake : words.sleepNotSet}</p> : null;
  }
  return (
    <div className="resident-state resident-state-asleep">
      <Icon icon={MoonIcon} size="xsm" color="inherit" />
      {wakeAt === undefined ? words.asleep : overdue ? words.personWakeOverdue(timeOf(wakeAt)) : words.personAsleepUntil(timeOf(wakeAt))}
    </div>
  );
}

function useOverdue(wakeAt: string | undefined) {
  const deadline = wakeAt === undefined ? undefined : Date.parse(wakeAt);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (deadline === undefined) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      clearTimeout(timer);
      const now = Date.now();
      setNow(now);
      if (now < deadline) timer = setTimeout(check, Math.min(deadline - now, 60_000));
    };
    check();
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [deadline]);
  return deadline !== undefined && deadline <= now;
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

import { Icon } from "@astryxdesign/core/Icon";
import { useEffect, useState } from "react";

import type { HousePersonSleep, HousePersonStatusNote } from "@penelope/contract";

import { MoonIcon } from "./icons.tsx";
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

function useOverdue(deadline: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      const now = Date.now();
      setNow(now);
      if (now >= deadline) stop();
      else timer = setTimeout(check, Math.min(deadline - now, 60_000));
    };
    const stop = () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    check();
    return stop;
  }, [deadline]);
  return deadline <= now;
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

import { VisuallyHidden } from "@astryxdesign/core/VisuallyHidden";

import type { HousePersonView } from "@penelope/contract";

import { type BusyActivity, busyActivity, BusyDots, currentExpression, keyOf, ProfileFace, type ProfileOpener, ResidentAvatar, type Shown } from "./residents.tsx";
import { activityLabel, words } from "./words.ts";

type Busy = { resident: Shown; activity: BusyActivity };

export function ActivityBubbles({ busy }: { busy: readonly Busy[] }) {
  return (
    <>
      <VisuallyHidden><span role="status">{busy.length > 0 ? words.thinkingNow(busy.map(({ resident }) => resident)) : null}</span></VisuallyHidden>
      {busy.length > 0 ? (
        <div className="presence-activity" aria-hidden>
          {busy.map(({ resident, activity }) => (
            <div key={keyOf(resident)} className="presence-busy">
              <ResidentAvatar resident={resident} size={32} expression="thinking" plain />
              <span className="presence-bubble">
                <b translate="no">{resident.name}</b>
                <span>{activityLabel(activity, "")}</span>
                <BusyDots />
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}

export function RoomPresence({ room, you, onProfile }: { room: HousePersonView["rooms"][number]; you: HousePersonView["you"]; onProfile?: ProfileOpener | undefined }) {
  const busy = room.occupants.flatMap((resident) => {
    const activity = busyActivity(resident);
    return activity === undefined ? [] : [{ resident, activity }];
  });
  const listeners = room.occupants.map((resident) => {
    const sleep = resident.kind === "agent" ? resident.status?.sleep : undefined;
    const reason = !resident.connected ? words.disconnected : sleep && sleep.state !== "awake" ? words.sleepLabel(sleep) : undefined;
    return { resident, reason };
  });
  const nobodyListening = listeners.every(({ resident, reason }) => keyOf(resident) === keyOf(you) || reason !== undefined);
  return (
    <>
      <ActivityBubbles busy={busy} />
      <div className="presence-listeners">
        {listeners.length > 0 ? (
          <ul role="list" aria-label={words.residentsOf(room.name)}>
            {listeners.map(({ resident, reason }) => (
              <li key={keyOf(resident)}>
                <ProfileFace resident={resident} size={24} expression={currentExpression(resident)} onProfile={onProfile} />
                <b className={reason ? "listener-unavailable" : undefined} translate="no">{resident.name}</b>
                {reason ? <span>{reason}</span> : null}
              </li>
            ))}
          </ul>
        ) : null}
        {nobodyListening ? <p>{words.nobodyListening}</p> : null}
      </div>
    </>
  );
}

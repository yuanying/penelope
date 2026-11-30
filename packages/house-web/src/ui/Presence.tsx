import { VisuallyHidden } from "@astryxdesign/core/VisuallyHidden";

import type { HousePersonOccupant } from "@penelope/contract";

import { type BusyActivity, busyActivity, BusyDots, keyOf, ResidentAvatar, type Shown } from "./residents.tsx";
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

export function RoomActivity({ occupants }: { occupants: readonly HousePersonOccupant[] }) {
  const busy = occupants.flatMap((resident) => {
    const activity = busyActivity(resident);
    return activity === undefined ? [] : [{ resident, activity }];
  });
  return <ActivityBubbles busy={busy} />;
}

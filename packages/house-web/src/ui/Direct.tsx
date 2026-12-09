import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import type { MouseEvent, ReactNode } from "react";

import type { HouseDirectAvailability } from "@penelope/contract";

import { hashOf } from "../model/route.ts";
import { BackIcon } from "./icons.tsx";
import { ActivityBubbles } from "./Presence.tsx";
import { ProfileFace, type Shown } from "./residents.tsx";
import { type ConversationPane, ConversationRecord, LineNotice } from "./Room.tsx";
import { Speak, type SpeakProps } from "./Speak.tsx";
import { words } from "./words.ts";

type DirectProps = ConversationPane & Pick<SpeakProps, "touch" | "writing" | "onWriting" | "onSay"> & {
  onBack: () => void;
  onOuting: ((event: MouseEvent<HTMLAnchorElement>) => void) | undefined;
  resident: Shown | undefined;
  availability: HouseDirectAvailability | undefined;
  companion?: ReactNode;
};

export function Direct({ resident, availability, companion, log, heading, phone, line, onRetry, touch, writing, onWriting, onSay, onBack, onOuting, ...timeline }: DirectProps) {
  const available = resident !== undefined && availability !== undefined && log?.sync?.phase !== "unavailable";
  const label = available ? words.directLog(resident.name) : words.direct;
  const note = availability?.outing ? (onOuting ? <a href={hashOf({ at: "outing" })} onClick={onOuting}>{words.directInOuting}</a> : words.directInOuting)
    : availability?.send === "in-room" ? words.directInRoom
    : availability?.send === "deployment-unsupported" ? words.directUnsupported
    : availability?.sleeping ? words.directSleep
    : availability?.connected === false ? words.directWaiting : undefined;
  const activity = availability?.outing ? undefined : availability?.activity;
  const busy = resident && activity && activity !== "idle" ? [{ resident, activity }] : [];

  return (
    <section className="room" id="conversation" aria-labelledby="direct-heading">
      <header className="room-head">
        {phone ? <IconButton icon={<Icon icon={BackIcon} />} label={words.backToPlan} variant="ghost" size="lg" onClick={onBack} /> : null}
        {available ? <ProfileFace resident={resident} size={36} plain onProfile={timeline.onProfile} /> : null}
        <div className="room-title">
          <h2 id="direct-heading" ref={heading} tabIndex={-1}>{label}</h2>
        </div>
        {phone ? null : <IconButton icon={<Icon icon="close" />} label={words.backToPlan} variant="ghost" onClick={onBack} />}
      </header>
      {available ? companion : null}
      {available ? (
        <ConversationRecord
          {...timeline}
          label={label}
          empty={words.directEmpty}
          log={log}
          bottom={(jumpToEnd) =>
            <>
              <LineNotice line={line} onRetry={onRetry} />
              <div className="room-entry-status" role="status">{note ? <p className="direct-note">{note}</p> : null}</div>
              <ActivityBubbles busy={busy} />
              <Speak target={{ kind: "dm", name: resident.name }} online={line.kind === "open" && availability.send === "ready" && !availability.outing} touch={touch} writing={writing} onWriting={onWriting} onSay={onSay} onSent={jumpToEnd} />
            </>
          }
        />
      ) : <p className="room-nowhere" role="status">{words.directUnavailable}</p>}
    </section>
  );
}

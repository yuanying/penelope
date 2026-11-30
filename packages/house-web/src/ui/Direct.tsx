import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";

import type { HouseDirectAvailability } from "@penelope/contract";

import { BackIcon } from "./icons.tsx";
import { ActivityBubbles } from "./Presence.tsx";
import { currentExpression, ProfileFace, type Shown } from "./residents.tsx";
import { type ConversationPane, ConversationRecord, LineNotice } from "./Room.tsx";
import { Speak, type SpeakProps } from "./Speak.tsx";
import { words } from "./words.ts";

type DirectProps = ConversationPane & Pick<SpeakProps, "touch" | "writing" | "onWriting" | "onSay"> & {
  onBack: () => void;
  resident: Shown | undefined;
  availability: HouseDirectAvailability | undefined;
};

export function Direct({ resident, availability, log, heading, phone, line, onRetry, touch, writing, onWriting, onSay, onBack, ...timeline }: DirectProps) {
  const available = resident !== undefined && availability !== undefined && log?.sync?.phase !== "unavailable";
  const label = available ? words.directLog(resident.name) : words.direct;
  const note = availability?.send === "in-room" ? words.directInRoom
    : availability?.send === "deployment-unsupported" ? words.directUnsupported
    : availability?.sleeping ? words.directSleep
    : availability?.connected === false ? words.directWaiting : undefined;
  const ready = availability?.send === "ready";
  const sleep = resident?.kind === "agent" ? resident.status?.sleep : undefined;
  const state = !ready ? undefined
    : !availability.connected ? words.syncLost
    : availability.sleeping ? (sleep && sleep.state !== "awake" ? words.sleepLabel(sleep) : words.asleep)
    : words.awake;
  const activity = ready && availability.connected && !availability.sleeping ? availability.activity : undefined;
  const busy = resident && activity && activity !== "idle" ? [{ resident, activity }] : [];

  return (
    <section className="room" id="conversation" aria-labelledby="direct-heading">
      <header className="room-head">
        {phone ? <IconButton icon={<Icon icon={BackIcon} />} label={words.backToPlan} variant="ghost" size="lg" onClick={onBack} /> : null}
        {available ? <ProfileFace resident={resident} size={36} plain={!ready} expression={ready ? currentExpression(resident) : undefined} onProfile={timeline.onProfile} /> : null}
        <div className="room-title">
          <h2 id="direct-heading" ref={heading} tabIndex={-1}>{label}</h2>
          {available && state ? <p>{state}</p> : null}
        </div>
        {phone ? null : <IconButton icon={<Icon icon="close" />} label={words.backToPlan} variant="ghost" onClick={onBack} />}
      </header>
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
              <Speak target={{ kind: "dm", name: resident.name }} online={line.kind === "open" && availability.send === "ready"} touch={touch} writing={writing} onWriting={onWriting} onSay={onSay} onSent={jumpToEnd} />
            </>
          }
        />
      ) : <p className="room-nowhere" role="status">{words.directUnavailable}</p>}
    </section>
  );
}

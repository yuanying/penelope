import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import type { ReactNode } from "react";

import type { HouseDirectAvailability } from "@penelope/contract";

import { DmActions } from "./DmAction.tsx";
import { LockIcon } from "./DmIcons.tsx";
import { BackIcon, MoonIcon } from "./icons.tsx";
import { ActivityBubbles } from "./Presence.tsx";
import { PersonalLink, ProfileFace, type Shown } from "./residents.tsx";
import { type ConversationPane, ConversationRecord, LineNotice } from "./Room.tsx";
import { Speak, type SpeakProps } from "./Speak.tsx";
import type { Residence } from "./useResidence.ts";
import { spaced, timeOf, words } from "./words.ts";

type DirectProps = ConversationPane & Pick<SpeakProps, "touch" | "writing" | "onWriting" | "onSay"> & {
  onBack: () => void;
  onList: () => void;
  onCover: (open: boolean) => void;
  residence: Residence;
  resident: Shown | undefined;
  availability: HouseDirectAvailability | undefined;
  place: string;
  room: string | undefined;
  sameRoom: boolean;
  companion?: ReactNode;
};

export function Direct({ resident, availability, place, room, sameRoom, residence, companion, log, heading, phone: _phone, line, onRetry, touch, writing, onWriting, onSay, onBack, onList, onCover, ...timeline }: DirectProps) {
  const available = resident !== undefined && availability !== undefined && log?.sync?.phase !== "unavailable";
  const label = available ? words.directLog(resident.name) : words.direct;
  const stopped = availability?.paused ?? false;
  const home = availability?.resident;
  const note = availability?.send === "deployment-unsupported" ? words.directUnsupported
    : availability?.sleeping ? <><MoonIcon width={16} height={16} />{words.directSleep}</>
    : availability?.connected === false ? words.directWaiting : undefined;
  const activity = availability?.activity;
  const busy = resident && activity && activity !== "idle" ? [{ resident, activity }] : [];
  const sleep = resident?.kind === "agent" ? resident.status?.sleep : undefined;
  const request = availability && residence.requests.get(availability.agent_id);
  const stopping = request?.sending === "stop" || request?.accepted?.paused;
  const status = stopped ? "家を離れています · 停止中"
    : availability?.sleeping ? place + " · " + (sleep && sleep.state !== "awake" ? words.asleepUntil(timeOf(sleep.wake_at)) : "就寝中")
    : place;
  const scope = sameRoom && room ? room + "には出ません" : availability?.outing ? "外出先の会話には出ません" : null;
  const actions = available && (
    <DmActions key={String(home)} contact={availability} name={resident.name} room={room}
      online={line.kind === "open"} onCover={onCover} residence={residence} />
  );
  const tools = available && <div className="dm-actions">
    <PersonalLink resident={resident} />
    {!stopped && actions}
  </div>;
  return (
    <section className="room dm-thread" id="direct-conversation" aria-labelledby="direct-heading">
      <header className="room-head">
        <IconButton label="DM 一覧に戻る" icon={<Icon icon={BackIcon} />} variant="ghost" size="lg" onClick={onList} />
        {available && <ProfileFace resident={resident} size={36} plain expression={availability.sleeping && !stopped ? "sleepy" : "neutral"}
          onProfile={home ? timeline.onProfile : undefined} />}
        <div className="room-title">
          <h2 id="direct-heading" ref={heading} tabIndex={-1}><LockIcon /><span className="room-title-name">{label}</span></h2>
          {available && <p role="status" title={status}>{status}</p>}
        </div>
        <IconButton label="DM を閉じる" icon={<Icon icon="close" />} variant="ghost" size="lg" onClick={onBack} />
      </header>
      {tools}
      {available && home && companion}
      {available ? (
        <ConversationRecord
          {...timeline}
          onProfile={home ? timeline.onProfile : undefined}
          reactions={stopped ? { ...timeline.reactions, readOnly: true } : timeline.reactions}
          label={label}
          empty={words.directEmpty}
          log={log}
          bottom={(jumpToEnd) =>
            <>
              <LineNotice line={line} onRetry={onRetry} />
              {stopped ? <div className="direct-note dm-stopped">
                <div role="status"><strong>止まっています</strong>
                  <p>再開すると、家を離れたまま DM を送れます。</p></div>
                {actions}
              </div> : <>
                <ActivityBubbles busy={busy} />
                <div className="shared-address">
                  <span><LockIcon />DM · {spaced(resident.name)}だけに送信</span>
                  {scope && <span>{scope}</span>}
                  {note && <span role="status">{note}</span>}
                </div>
              </>}
              <Speak target={{ kind: "dm", name: resident.name }} stopped={stopped}
                online={line.kind === "open" && !stopped && !stopping && availability.send === "ready"}
                touch={touch} writing={writing} onWriting={onWriting} onSay={onSay} onSent={jumpToEnd} />
            </>
          }
        />
      ) : <p className="room-nowhere" role="status">{words.directUnavailable}</p>}
    </section>
  );
}

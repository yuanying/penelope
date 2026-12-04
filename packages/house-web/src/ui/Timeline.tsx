import { Button } from "@astryxdesign/core/Button";
import { ChatMessage, ChatMessageBubble, ChatMessageList, ChatSystemMessage } from "@astryxdesign/core/Chat";
import { Icon } from "@astryxdesign/core/Icon";
import { Lightbox } from "@astryxdesign/core/Lightbox";
import { Fragment, type RefObject, useLayoutEffect, useRef, useState } from "react";

import type { HouseActor, HouseImage, HousePersonView } from "@penelope/contract";
import { TextMarkdown } from "@penelope/web-ui";

import type { ConversationEvent, ConversationLog } from "../model/log.ts";
import { EnterIcon, LeaveIcon, MoonIcon, WarningIcon } from "./icons.tsx";
import { keyOf, ProfileFace, type ProfileOpener, type Shown, speakerOf } from "./residents.tsx";
import { dayOf, timeOf, words } from "./words.ts";

type Speech = Extract<ConversationEvent, { kind: "speech" }>;

export type TimelineProps = {
  log: ConversationLog;
  you: HousePersonView["you"];
  residents: ReadonlyMap<string, Shown>;
  undelivered: ReadonlyMap<string, readonly HouseActor[]>;
  /** In a narrow column the speaker's picture stands small beside the name, not beside the text. */
  narrow: boolean;
  scroller: RefObject<HTMLElement | null>;
  onOlder: () => Promise<void>;
  onProfile: ProfileOpener;
};

export function Timeline({ log, you, residents, undelivered, narrow, scroller, onOlder, onProfile }: TimelineProps) {
  const [reading, setReading] = useState(false);
  // An older page is put before what is on the screen: the distance from the end is what stays the same.
  const fromEnd = useRef<number | undefined>(undefined);
  const { events } = log;
  const oldest = events[0]?.id;
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && fromEnd.current !== undefined) element.scrollTop = element.scrollHeight - fromEnd.current;
    fromEnd.current = undefined;
  }, [oldest, scroller]);

  const older = async () => {
    setReading(true);
    const element = scroller.current;
    if (element) fromEnd.current = element.scrollHeight - element.scrollTop;
    try {
      await onOlder();
    } finally {
      setReading(false);
    }
  };

  let lastDay: string | undefined;
  let lastSpeaker: string | undefined;
  return (
    <ChatMessageList density={narrow ? "compact" : "spacious"} gap={4}>
      {log.before !== undefined ? (
        <div className="timeline-older">
          <Button label={words.older} variant="secondary" size="sm" isLoading={reading} onClick={() => void older()} />
        </div>
      ) : null}
      {events.map((event) => {
        const far = log.pagedBelow !== undefined && event.seq < log.pagedBelow;
        const day = dayOf(event.occurred_at);
        const divider = day !== lastDay ? <ChatSystemMessage variant="divider">{day}</ChatSystemMessage> : null;
        if (divider) lastSpeaker = undefined;
        lastDay = day;
        const speaker = event.kind === "speech" ? `${keyOf(event.actor)}:${event.expression ?? "neutral"}` : undefined;
        const continued = speaker !== undefined && speaker === lastSpeaker;
        lastSpeaker = speaker;
        return (
          <Fragment key={event.id}>
            {divider}
            {event.kind !== "speech" ? (
              <SystemEvent event={event} far={far} residents={residents} onProfile={onProfile} />
            ) : event.actor.kind === "person" && event.actor.id === you.id ? (
              <Mine event={event} you={you} residents={residents} undelivered={undelivered.get(event.id)} far={far} />
            ) : (
              <Theirs event={event} you={you} residents={residents} narrow={narrow} continued={continued} far={far} onProfile={onProfile} />
            )}
          </Fragment>
        );
      })}
    </ChatMessageList>
  );
}

function Images({ images }: { images: readonly HouseImage[] }) {
  const [shown, setShown] = useState<HouseImage>();
  const url = ({ id }: HouseImage) => `/api/images/${encodeURIComponent(id)}`;
  return (
    <div className="speech-images">
      {images.map((image) => image.mime_type === "application/pdf" ? (
        <a key={image.id} className="speech-file" href={url(image)} download={image.name} aria-label={words.downloadFile(image.name)}>
          <span translate="no">{image.name}</span>
        </a>
      ) : (
        <button type="button" key={image.id} className="speech-image" aria-label={words.viewImage(image.name)} onClick={() => setShown(image)}>
          <img src={url(image)} alt={image.name} loading="lazy" width={112} height={96} />
        </button>
      ))}
      {shown ? <Lightbox isOpen media={{ src: url(shown), alt: shown.name }} onOpenChange={(open) => { if (!open) setShown(undefined); }} hasZoom /> : null}
    </div>
  );
}

function SystemEvent({ event, far, residents, onProfile }: { event: Exclude<ConversationEvent, Speech>; far: boolean; residents: ReadonlyMap<string, Shown>; onProfile: ProfileOpener }) {
  const came = event.kind === "enter" || event.kind === "join";
  const name = event.actor.name;
  const changed = event.kind === "outfit";
  const resident = changed ? residents.get(keyOf(event.actor)) : undefined;
  const text = changed ? words.changedOutfit(name, event.outfit.name)
    : "room" in event ? (came ? words.came : words.left)(name, event.room.name)
    : event.kind === "join" ? words.outingJoin(name)
    : event.kind === "leave" ? words.outingLeave(name) : words.outingReturn(name);
  return (
    <ChatSystemMessage {...(far ? { className: "timeline-far" } : {})} icon={changed ? undefined : <Icon icon={came ? EnterIcon : LeaveIcon} size="xsm" color="inherit" />}>
      <span className="timeline-move" data-event={event.kind}>
        {resident ? (
          <button type="button" className="timeline-outfit" aria-label={words.outfitProfile(text)} onClick={(click) => onProfile(resident, click.currentTarget)}>{text}</button>
        ) : text}
        <time dateTime={event.occurred_at}>{timeOf(event.occurred_at)}</time>
      </span>
    </ChatSystemMessage>
  );
}

function Words({ event, you, residents }: { event: Speech; you: HousePersonView["you"]; residents: ReadonlyMap<string, Shown> }) {
  const known = [...residents.values()];
  return (
    <div className="speech-text">
      {"to" in event ? event.to.map((id) => (
        <Fragment key={id}>
          <span className={id === you.id ? "speech-to speech-to-you" : "speech-to"} translate="no">
            @{known.find((resident) => resident.id === id)?.name ?? id}
          </span>{" "}
        </Fragment>
      )) : null}
      {event.text ? <TextMarkdown>{event.text}</TextMarkdown> : null}
    </div>
  );
}

function Theirs({ event, you, residents, narrow, continued, far, onProfile }: { event: Speech; you: HousePersonView["you"]; residents: ReadonlyMap<string, Shown>; narrow: boolean; continued: boolean; far: boolean; onProfile: ProfileOpener }) {
  const speaker = speakerOf(residents, event.actor);
  const openProfile = residents.has(keyOf(event.actor)) ? onProfile : undefined;
  const name = continued ? undefined : (
    <span className="speech-who">
      {narrow ? <ProfileFace resident={speaker} size={24} expression={event.expression} plain onProfile={openProfile} /> : null}
      <span className="speech-name" translate="no">
        {event.actor.name}
      </span>
      <time dateTime={event.occurred_at}>{timeOf(event.occurred_at)}</time>
    </span>
  );
  const avatar = narrow ? undefined : (
    <span className="speech-avatar">{continued ? null : <ProfileFace resident={speaker} size={36} expression={event.expression} plain onProfile={openProfile} />}</span>
  );
  return (
    <ChatMessage sender="assistant" {...(avatar ? { avatar } : {})} className={[continued ? "speech-continued" : "", far ? "timeline-far" : ""].join(" ").trim()}>
      <ChatMessageBubble variant="ghost" className="speech-plain" {...(name ? { name } : {})} data-speech={event.id}>
        <Words event={event} you={you} residents={residents} />
        {event.images?.length ? <Images images={event.images} /> : null}
      </ChatMessageBubble>
    </ChatMessage>
  );
}

function Mine({ event, you, residents, undelivered, far }: { event: Speech; you: HousePersonView["you"]; residents: ReadonlyMap<string, Shown>; undelivered: readonly HouseActor[] | undefined; far: boolean }) {
  const metadata = (
    <span className="speech-meta">
      <time dateTime={event.occurred_at}>{timeOf(event.occurred_at)}</time>
      {"dm" in event && event.delivery_status === "expired" ? (
        <span className="speech-expired">
          <Icon icon={WarningIcon} size="xsm" color="inherit" />
          <span>{words.directExpired}</span>
        </span>
      ) : null}
      {undelivered ? (
        <span className="speech-undelivered">
          <Icon icon={MoonIcon} size="xsm" color="inherit" />
          <span>{words.undelivered(undelivered)}</span>
        </span>
      ) : null}
    </span>
  );
  return (
    <ChatMessage sender="user" {...(far ? { className: "timeline-far" } : {})}>
      <ChatMessageBubble variant="filled" data-speech={event.id} metadata={metadata}>
        <Words event={event} you={you} residents={residents} />
        {event.images?.length ? <Images images={event.images} /> : null}
      </ChatMessageBubble>
    </ChatMessage>
  );
}

import { Button } from "@astryxdesign/core/Button";
import { ChatMessage, ChatMessageBubble, ChatMessageList, ChatSystemMessage } from "@astryxdesign/core/Chat";
import { Icon } from "@astryxdesign/core/Icon";
import { Lightbox } from "@astryxdesign/core/Lightbox";
import { Component, Fragment, type ReactNode, type RefObject, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import type { HouseActor, HouseImage, HousePersonView } from "@penelope/contract";
import { TextMarkdown } from "@penelope/web-ui";

import { frequentEmoji, subscribeEmoji } from "../model/emoji.ts";
import type { ConversationEvent, ConversationLog, Speech } from "../model/log.ts";
import { EnterIcon, LeaveIcon, MoonIcon, WarningIcon } from "./icons.tsx";
import { keyOf, ProfileFace, type ProfileOpener, type Shown, speakerOf } from "./residents.tsx";
import { dayOf, timeOf, words } from "./words.ts";

import { type ReactionActions, SpeechReactions } from "./SpeechReactions.tsx";

export type TimelineProps = {
  log: ConversationLog;
  you: HousePersonView["you"];
  residents: ReadonlyMap<string, Shown>;
  undelivered: ReadonlyMap<string, readonly HouseActor[]>;
  /** In a narrow column the speaker's picture stands small beside the name, not beside the text. */
  narrow: boolean;
  scroller: RefObject<HTMLElement | null>;
  onOlder: () => Promise<void>;
  onProfile: ProfileOpener | undefined;
  reactions: ReactionActions;
};

type Anchor = { row: Element; top: number };

type ReadingProps = Pick<TimelineProps, "log" | "scroller" | "reactions"> & { children: ReactNode };

class KeepReadingPosition extends Component<ReadingProps, object, Anchor | null> {
  getSnapshotBeforeUpdate(previous: ReadingProps): Anchor | null {
    if (CSS.supports("overflow-anchor", "auto")) return null;
    const { log, scroller, reactions } = this.props;
    if ((previous.log.events === log.events && previous.reactions.edits === reactions.edits) || previous.log.events[0]?.id !== log.events[0]?.id) return null;
    const view = scroller.current;
    if (!view || view.scrollHeight - view.clientHeight - view.scrollTop <= 32) return null;
    const edge = view.getBoundingClientRect().top;
    for (const row of view.querySelectorAll(".astryx-chat-message, .astryx-chat-system-message")) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom > edge) return { row, top: rect.top };
    }
    return null;
  }

  componentDidUpdate(_props: ReadingProps, _state: object, anchor?: Anchor | null): void {
    const view = this.props.scroller.current;
    if (anchor?.row.isConnected && view) view.scrollTop += anchor.row.getBoundingClientRect().top - anchor.top;
  }

  render() { return this.props.children; }
}

export function Timeline({ log, you, residents, undelivered, narrow, scroller, onOlder, onProfile, reactions }: TimelineProps) {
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

  const ranked = useSyncExternalStore(subscribeEmoji, frequentEmoji);
  const frequent = ranked.split(" ");
  let lastDay: string | undefined;
  const messages = (
    <ChatMessageList density={narrow ? "compact" : "spacious"} gap={4}>
      {log.before !== undefined ? (
        <div className="timeline-older">
          <Button label={words.older} variant="secondary" size="sm" isLoading={reading} onClick={() => void older()} />
        </div>
      ) : null}
      {events.map((event, index) => {
        const far = log.pagedBelow !== undefined && event.seq < log.pagedBelow;
        const day = dayOf(event.occurred_at);
        const divider = day !== lastDay ? <ChatSystemMessage variant="divider">{day}</ChatSystemMessage> : null;
        lastDay = day;
        const previous = events[index - 1];
        const continued = !divider && event.kind === "speech" && previous?.kind === "speech"
          && keyOf(event.actor) === keyOf(previous.actor)
          && (event.expression ?? "neutral") === (previous.expression ?? "neutral")
          && Date.parse(event.occurred_at) - Date.parse(previous.occurred_at) < 5 * 60_000;
        return (
          <Fragment key={event.id}>
            {divider}
            {event.kind !== "speech" ? (
              <SystemEvent event={event} far={far} residents={residents} onProfile={onProfile} />
            ) : event.actor.kind === "person" && event.actor.id === you.id ? (
              <Mine event={event} you={you} residents={residents} undelivered={undelivered.get(event.id)} far={far} actions={reactions} frequent={frequent} />
            ) : (
              <Theirs event={event} you={you} residents={residents} narrow={narrow} continued={continued} far={far} onProfile={onProfile} actions={reactions} frequent={frequent} />
            )}
          </Fragment>
        );
      })}
    </ChatMessageList>
  );
  return <KeepReadingPosition log={log} scroller={scroller} reactions={reactions}>{messages}</KeepReadingPosition>;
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

function SystemEvent({ event, far, residents, onProfile }: { event: Exclude<ConversationEvent, Speech>; far: boolean; residents: ReadonlyMap<string, Shown>; onProfile: ProfileOpener | undefined }) {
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
        {resident && (!resident.detached || "dm" in event) && onProfile ? (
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

type SpeechView = { event: Speech; you: HousePersonView["you"]; residents: ReadonlyMap<string, Shown>; far: boolean; actions: ReactionActions; frequent: string[] };

function Theirs({ event, you, residents, narrow, continued, far, onProfile, actions, frequent }: SpeechView & { narrow: boolean; continued: boolean; onProfile: ProfileOpener | undefined }) {
  const speaker = speakerOf(residents, event.actor);
  const openProfile = (!speaker.detached || "dm" in event) && residents.has(keyOf(event.actor)) ? onProfile : undefined;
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
      <SpeechReactions speech={event} you={you} residents={residents} actions={actions} frequent={frequent}>
        <ChatMessageBubble variant="ghost" className="speech-plain" {...(name ? { name } : {})} data-speech={event.id}>
          <Words event={event} you={you} residents={residents} />
          {event.images?.length ? <Images images={event.images} /> : null}
        </ChatMessageBubble>
      </SpeechReactions>
    </ChatMessage>
  );
}

function Mine({ event, you, residents, undelivered, far, actions, frequent }: SpeechView & { undelivered: readonly HouseActor[] | undefined }) {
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
      <SpeechReactions speech={event} you={you} residents={residents} actions={actions} frequent={frequent} mine metadata={metadata}>
        <ChatMessageBubble variant="filled" data-speech={event.id}>
          <Words event={event} you={you} residents={residents} />
          {event.images?.length ? <Images images={event.images} /> : null}
        </ChatMessageBubble>
      </SpeechReactions>
    </ChatMessage>
  );
}

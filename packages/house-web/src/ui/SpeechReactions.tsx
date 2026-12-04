import { Icon } from "@astryxdesign/core/Icon";
import { type KeyboardEvent, type PointerEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { HOUSE_REACTION_LIMIT_PER_USER, type HouseActor, type HouseReactionGroup } from "@penelope/contract";
import { EMOJI, isEmojiName } from "@penelope/contract/emoji-names";

import { frequentEmoji } from "../model/emoji.ts";
import type { Speech } from "../model/log.ts";
import { type ReactionEdits, shownReactions } from "../model/reactions.ts";
import type { Session } from "../model/session.ts";
import { EmojiPicker, Glyph, ReactionLimit } from "./EmojiPicker.tsx";
import { keyOf, ResidentAvatar, type Shown, speakerOf } from "./residents.tsx";
import { words } from "./words.ts";

export type ReactionActions = {
  touch: boolean;
  online: boolean;
  readOnly: boolean;
  edits: ReadonlyMap<string, ReactionEdits>;
  react: Session["react"];
  dismiss: Session["dismissReaction"];
};

type Panel = { kind: "quick" | "actors" | "picker"; opener: HTMLElement };
type Press = { id: number; x: number; y: number; timer: ReturnType<typeof setTimeout> };
const LIMIT = HOUSE_REACTION_LIMIT_PER_USER;

function AddEmoji() {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" width="20" height="20">
    <path d="M20 11a8.5 8.5 0 1 1-7-7.5M8 14c1.5 2 4.5 2 6 0m-6-3h.01m6 0h.01M19 2v6m-3-3h6" />
  </svg>;
}

export function SpeechReactions({ speech, you, residents, actions, mine, frequent, children, metadata }: {
  speech: Speech;
  you: HouseActor;
  residents: ReadonlyMap<string, Shown>;
  actions: ReactionActions;
  mine?: boolean;
  frequent: string[];
  children: ReactNode;
  metadata?: ReactNode;
}) {
  const { touch, online, readOnly, react, dismiss } = actions;
  const edits = actions.edits.get(speech.id);
  const reactions = shownReactions(speech.reactions ?? [], edits, you);
  const own = new Set(reactions.filter((group) => group.mine).map(({ emoji }) => emoji));
  const limited = own.size >= LIMIT;
  const available = !readOnly && online && !speech.reactionsStale && speech.reactions !== undefined;
  const disabled = (emoji: string) => !available || (limited && !own.has(emoji));
  const who = (actor: HouseActor) => actor.kind === you.kind && actor.id === you.id;
  const [panel, setPanel] = useState<Panel>();
  const [tooltip, setTooltip] = useState<{ emoji: string; anchor: HTMLElement }>();
  const hover = useRef<ReturnType<typeof setTimeout>>(undefined);
  const press = useRef<Press>(undefined);
  const suppressClick = useRef(false);
  const [holding, setHolding] = useState(false);
  const [tool, setTool] = useState(0);
  const [toolOrder, setToolOrder] = useState<string[]>();
  const [copyFailed, setCopyFailed] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const focusBack = useRef<HTMLElement>(undefined);
  useLayoutEffect(() => {
    const opener = focusBack.current;
    if (panel || !opener) return;
    focusBack.current = undefined;
    const target = opener.isConnected ? opener : toolbar.current?.querySelector<HTMLElement>("button[tabindex='0']") ?? row.current;
    target?.focus({ preventScroll: true });
  }, [panel]);
  const clearPress = () => { clearTimeout(press.current?.timer); press.current = undefined; setHolding(false); };
  useEffect(() => () => { clearTimeout(press.current?.timer); clearTimeout(hover.current); }, []);
  useLayoutEffect(() => {
    if (available) return;
    clearPress();
    setPanel((current) => current?.kind === "actors" ? current : undefined);
  }, [available]);
  useEffect(() => {
    const article = row.current?.closest("article");
    if (touch || !article) return;
    let hovered = article.matches(":hover");
    const freeze = () => setToolOrder((order) => order ?? frequentEmoji().split(" ", 3));
    const enter = () => { hovered = true; freeze(); };
    const leave = () => { hovered = false; if (!article.contains(document.activeElement)) setToolOrder(undefined); };
    const blur = (event: FocusEvent) => {
      if (!hovered && !(event.relatedTarget instanceof Node && article.contains(event.relatedTarget))) setToolOrder(undefined);
    };
    if (hovered || article.contains(document.activeElement)) freeze();
    article.addEventListener("pointerenter", enter);
    article.addEventListener("pointerleave", leave);
    article.addEventListener("focusin", freeze);
    article.addEventListener("focusout", blur);
    return () => {
      article.removeEventListener("pointerenter", enter);
      article.removeEventListener("pointerleave", leave);
      article.removeEventListener("focusin", freeze);
      article.removeEventListener("focusout", blur);
    };
  }, [touch]);
  const previouslyShown = useRef({ reactions, added: speech.addedByStream });
  useLayoutEffect(() => {
    const previous = previouslyShown.current;
    const added = speech.addedByStream;
    previouslyShown.current = { reactions, added };
    if (!added?.length || added === previous.added || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const chip of row.current?.querySelectorAll<HTMLElement>("[data-reaction-emoji]") ?? []) {
      const emoji = chip.dataset.reactionEmoji!;
      if (added.includes(emoji) && !previous.reactions.some((group) => group.emoji === emoji)) {
        chip.animate?.([{ transform: "scale(.85)" }, { transform: "scale(1)" }], { duration: 160, easing: "ease-out" });
      }
    }
  });
  const hideTip = () => { clearTimeout(hover.current); setTooltip(undefined); };
  const open = (kind: Panel["kind"], opener: HTMLElement) => { hideTip(); setCopyFailed(false); setPanel({ kind, opener }); };
  const close = (restore: boolean) => {
    if (restore) focusBack.current = panel?.opener;
    setPanel(undefined);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(speech.text);
      close(true);
    } catch {
      setCopyFailed(true);
    }
  };
  const apply = (emoji: string) => { if (!disabled(emoji)) react(speech, emoji); };
  const beginPress = (event: PointerEvent<HTMLDivElement>) => {
    const target = event.target instanceof Element ? event.target : undefined;
    suppressClick.current = false;
    if (target?.closest(".reaction-panel, .reaction-sheet")) return;
    if (!touch || !event.isPrimary || event.button !== 0 || press.current) return;
    const chip = target?.closest<HTMLElement>(".reaction-chip");
    if (!chip && (!available || target?.closest("a, button, img"))) return;
    const opener = chip ?? event.currentTarget;
    const { pointerId: id, clientX: x, clientY: y } = event;
    setHolding(true);
    press.current = { id, x, y, timer: setTimeout(() => {
      suppressClick.current = true;
      clearPress();
      open(chip ? "actors" : "quick", opener);
    }, 450) };
  };
  const quick = (name: string, index: number, sheet = false) => (
    <button key={name} type="button" aria-label={(own.has(name) ? words.quickRemove : words.quickAdd)(name)} aria-pressed={own.has(name)}
      aria-disabled={disabled(name) || undefined} tabIndex={sheet || tool === index ? 0 : -1}
      onFocus={sheet ? undefined : () => setTool(index)} onClick={() => { apply(name); if (sheet && !disabled(name)) close(true); }}>
      <Glyph name={name} />
    </button>
  );
  const moveTool = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
      : event.key === "ArrowLeft" ? (at + buttons.length - 1) % buttons.length
      : event.key === "ArrowRight" ? (at + 1) % buttons.length : undefined;
    if (next === undefined) return;
    event.preventDefault();
    buttons[next]?.focus();
  };
  const activeTip = tooltip && reactions.find(({ emoji }) => emoji === tooltip.emoji);
  const describe = ({ actors }: HouseReactionGroup, truncate = false) => words.reactionActors(
    (truncate ? actors.slice(0, 10) : actors).map((actor) => `${actor.name}${who(actor) ? words.self : ""}`),
    truncate ? actors.length - 10 : 0,
  );
  const failure = readOnly ? undefined : edits?.failure;
  const showing = panel?.kind === "actors" || available ? panel : undefined;
  return (
    <div ref={row} className="reaction-row" data-mine={mine || undefined} data-touch={touch || undefined} data-holding={holding || undefined}
      tabIndex={touch ? -1 : undefined}
      onPointerDown={beginPress}
      onPointerMove={(event) => {
        const held = press.current;
        if (held?.id === event.pointerId && Math.hypot(held.x - event.clientX, held.y - event.clientY) >= 8) clearPress();
      }}
      onPointerUp={clearPress} onPointerCancel={clearPress} onPointerLeave={clearPress}
      onClickCapture={(event) => {
        if (!suppressClick.current) return;
        suppressClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
      onContextMenu={(event) => {
        if (touch && (press.current || suppressClick.current)) event.preventDefault();
      }}>
      <div className="reaction-speech">
        {children}
        {reactions.length ? <div className="reaction-chips" role="group" aria-label={words.reactions} aria-live="off">
          {reactions.map((group) => (
            <button key={group.emoji} type="button" className="reaction-chip" data-reaction-emoji={group.emoji} aria-pressed={group.mine} aria-disabled={disabled(group.emoji) || undefined}
              aria-label={words.reactionChip(group.emoji, group.count, describe(group), readOnly)}
              onClick={() => apply(group.emoji)}
              onPointerEnter={(event) => {
                if (touch || showing) return;
                const anchor = event.currentTarget;
                hover.current = setTimeout(() => setTooltip({ emoji: group.emoji, anchor }), 350);
              }} onPointerLeave={hideTip}
              onFocus={(event) => { if (!touch && !showing && event.currentTarget.matches(":focus-visible")) setTooltip({ emoji: group.emoji, anchor: event.currentTarget }); }} onBlur={hideTip}>
              <Glyph name={group.emoji} /><span aria-hidden="true">{group.count}</span>
            </button>
          ))}
          {available ? <button type="button" className="reaction-add" aria-label={words.addReaction} tabIndex={touch ? 0 : -1} onClick={(event) => open("picker", event.currentTarget)}><AddEmoji /></button> : null}
        </div> : null}
        {available && !touch ? <div ref={toolbar} className="reaction-toolbar" role="toolbar" aria-label={words.addReaction} onKeyDown={moveTool}>
          {(toolOrder ?? frequent.slice(0, 3)).map((name, index) => quick(name, index))}
          <button type="button" className="reaction-find" aria-label={words.findEmoji} tabIndex={tool === 3 ? 0 : -1} onFocus={() => setTool(3)} onClick={(event) => open("picker", event.currentTarget)}><AddEmoji /></button>
        </div> : null}
        {failure ? <div className={failure.reason === "limit" ? "reaction-limit" : "reaction-failed"} role="status">
          <Icon icon={failure.reason === "limit" ? "info" : "warning"} size="xsm" />
          <span>{failure.reason === "limit" ? words.reactionLimit(LIMIT) : failure.reason === "gone" ? words.reactionGone
            : failure.reason === "offline" ? words.reactionOffline
            : (failure.added ? words.reactionAddFailed : words.reactionRemoveFailed)(isEmojiName(failure.emoji) ? EMOJI[failure.emoji]! : failure.emoji)}</span>
          {failure.reason === "failed" || failure.reason === "offline" ? <button type="button" disabled={disabled(failure.emoji)} onClick={() => { dismiss(speech.id); react(speech, failure.emoji, failure.added); }}>{words.reactionAgain}</button> : null}
          <button type="button" aria-label={words.dismiss} onClick={() => dismiss(speech.id)}><Icon icon="close" size="xsm" /></button>
        </div> : null}
        {activeTip && tooltip.anchor.isConnected && !showing ? <Floating key={tooltip.emoji} anchor={tooltip.anchor} kind="tip">
          <Glyph name={activeTip.emoji} /><b>{describe(activeTip, true)}</b><small>:{activeTip.emoji}:</small>
          {!readOnly && disabled(activeTip.emoji) ? <small>{available ? words.reactionLimitShort(LIMIT) : words.reactionOffline}</small> : null}
        </Floating> : null}
        {showing ? <ReactionPanel panel={showing} touch={touch} close={close}>
          {showing.kind === "picker" ? <EmojiPicker touch={touch} frequent={frequent} mine={own} limit={limited ? LIMIT : undefined}
            onSelect={(emoji) => { apply(emoji); close(true); }} /> : <>
            {speech.text ? <p className="reaction-quote">{speech.text}</p> : null}
            {showing.kind === "quick" ? <>
              {limited ? <ReactionLimit max={LIMIT} /> : null}
              <div className="reaction-quick">
                {frequent.slice(0, 6).map((name, index) => quick(name, index, true))}
                <button type="button" aria-label={words.findEmoji} onClick={() => setPanel({ ...showing, kind: "picker" })}><AddEmoji /><small>{words.emojiFindShort}</small></button>
              </div>
              {reactions.length || speech.text ? <div className="reaction-sheet-actions">
                {reactions.length ? <button type="button" onClick={() => setPanel({ ...showing, kind: "actors" })}>{words.seeReactions}</button> : null}
                {speech.text ? <button type="button" onClick={() => void copy()}>{words.copySpeech}</button> : null}
              </div> : null}
              {copyFailed ? <p role="status">{words.copySpeechFailed}</p> : null}
            </> : reactions.map(({ emoji, count, actors }) => <section key={emoji} className="reaction-actors">
              <h4><Glyph name={emoji} /> :{emoji}: <small>{words.reactionCount(count)}</small></h4>
              <ul>{actors.map((actor) => <li key={keyOf(actor)}>
                <span className="reaction-face"><ResidentAvatar resident={speakerOf(residents, actor)} size={32} plain /></span>
                <span>{actor.name}</span>{who(actor) ? <small>{words.reactionSelf}</small> : null}
              </li>)}</ul>
            </section>)}
          </>}
        </ReactionPanel> : null}
      </div>
      {metadata}
    </div>
  );
}

function ReactionPanel({ panel, touch, close, children }: { panel: Panel; touch: boolean; close: (restore: boolean) => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const label = panel.kind === "picker" ? words.pickReaction : panel.kind === "actors" ? words.reactions : words.addReaction;
  useLayoutEffect(() => { if (touch) dialog.current?.showModal(); }, [touch]);
  if (!touch) return <Floating anchor={panel.opener} kind="panel" label={label} close={close}>{children}</Floating>;
  return <dialog ref={dialog} className="reaction-sheet" aria-label={label} onCancel={(event) => { event.preventDefault(); close(true); }}
    onClick={(event) => { if (event.target === event.currentTarget) close(false); }}>
    <div className="reaction-sheet-body">
      <header><h3>{label}</h3><button type="button" aria-label={words.dismiss} onClick={() => close(true)}><Icon icon="close" /></button></header>
      {children}
    </div>
  </dialog>;
}

function Floating({ anchor, kind, label, close, children }: {
  anchor: HTMLElement; kind: "tip" | "panel"; label?: string; close?: (restore: boolean) => void; children: ReactNode;
}) {
  const floating = useRef<HTMLDivElement>(null);
  const closeRef = useRef(close);
  closeRef.current = close;
  useLayoutEffect(() => {
    const node = floating.current!;
    node.showPopover?.();
    const position = () => {
      const { left, right, top, bottom } = anchor.getBoundingClientRect();
      const { offsetWidth: width, offsetHeight: height } = node;
      const wantsAbove = kind === "tip" ? top >= height + 8 : innerHeight - bottom < height + 8 && top > innerHeight - bottom;
      const x = kind === "tip" ? (left + right - width) / 2 : right - width;
      const y = wantsAbove ? top - height - 6 : bottom + 6;
      node.style.left = `${Math.max(8, Math.min(x, innerWidth - width - 8))}px`;
      node.style.top = `${Math.max(8, Math.min(y, innerHeight - height - 8))}px`;
    };
    const outside = (event: globalThis.PointerEvent) => { if (event.target instanceof Node && !node.contains(event.target)) closeRef.current?.(false); };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229 || !closeRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      closeRef.current(true);
    };
    position();
    const observe = new ResizeObserver(position);
    observe.observe(node);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    if (kind === "panel") {
      document.addEventListener("pointerdown", outside, true);
      document.addEventListener("keydown", escape, true);
    }
    return () => {
      observe.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [anchor, kind]);
  return <div ref={floating} popover="manual" className={`reaction-${kind}`} role={label ? "dialog" : undefined} aria-label={label} aria-hidden={!label || undefined}>
    {children}
  </div>;
}

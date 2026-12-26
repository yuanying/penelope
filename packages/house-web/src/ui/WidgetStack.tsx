import { DropdownMenu } from "@astryxdesign/core/DropdownMenu";
import { Component, type ReactNode, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import type { HousePersonWidget } from "@penelope/contract";

import { ResidentAvatar } from "./residents.tsx";
import type { useRoomWidgets } from "./useRoomWidgets.ts";
import { useWidgetDrag } from "./useWidgetDrag.ts";
import { timeOf } from "./words.ts";

type Renderer = typeof import("../widget/WidgetContent.tsx").default;
type Model = ReturnType<typeof useRoomWidgets>;

class WidgetBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? <p>この置きものを表示できません。</p> : this.props.children;
  }
}

function End({ seen }: { seen: (untilHidden: AbortSignal) => void }) {
  const end = useRef<HTMLDivElement>(null);
  const report = useEffectEvent(seen);
  useEffect(() => {
    const target = end.current!;
    const content = target.parentElement!;
    let mark: AbortController | undefined;
    const observer = new IntersectionObserver(entries => {
      if (!target.isConnected || document.visibilityState !== "visible") return;
      if (entries.at(-1)?.intersectionRatio === 1) {
        if (Array.from(content.querySelectorAll("img")).some(image => !image.complete || !image.naturalWidth)) return;
        observer.disconnect();
        mark = new AbortController();
        report(mark.signal);
      }
    }, { threshold: 1 });
    const visibility = () => {
      if (document.visibilityState === "visible") {
        if (!mark) observer.observe(target);
      } else {
        observer.disconnect();
        mark?.abort();
      }
    };
    const loaded = () => {
      observer.disconnect();
      visibility();
    };
    visibility();
    content.addEventListener("load", loaded, true);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      observer.disconnect();
      content.removeEventListener("load", loaded, true);
      document.removeEventListener("visibilitychange", visibility);
      mark?.abort();
    };
  }, []);
  return <div ref={end} className="widget-end" />;
}

export function Chevron() {
  return <svg aria-hidden className="widget-chevron" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5">
    <path d="m6 3 5 5-5 5" />
  </svg>;
}

function updated(value: string) {
  const date = new Date(value);
  const weeks = Math.floor((Date.now() - date.getTime()) / (7 * 86_400_000));
  if (weeks > 0) return `${weeks} 週間前`;
  if (date.toDateString() === new Date().toDateString()) return timeOf(value);
  return date.toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

type StackProps = {
  model: Model;
  target: string | undefined;
  onRemove: ((item: HousePersonWidget) => void) | undefined;
  covered: boolean;
};

export function WidgetStack({ model, target, onRemove, covered }: StackProps) {
  const { items, saving, connection } = model;
  const [WidgetContent, setRenderer] = useState<Renderer | null>();
  useEffect(() => {
    if (WidgetContent !== undefined) return;
    void import("../widget/WidgetContent.tsx").then(module => setRenderer(() => module.default), () => setRenderer(null));
  }, [WidgetContent]);

  const [expanded, setExpanded] = useState(() => {
    const initial = items.length <= 3 ? items : items.filter(w => w.changed);
    const opened = initial.length ? initial : items.slice(0, 1);
    return new Map(items.map(item => [item.id, opened.includes(item)]));
  });
  const list = useRef<HTMLDivElement>(null);
  const frames = useRef(new Map<string, HTMLElement>());
  const focused = useRef<{ widget: string; button: HTMLButtonElement } | null>(null);
  useEffect(() => {
    const last = focused.current;
    if (!last || document.activeElement === last.button) return;
    const frame = frames.current.get(last.widget);
    if (!frame || document.activeElement !== document.body) {
      focused.current = null;
      return;
    }
    const restore = () => {
      if (focused.current !== last || document.activeElement !== document.body) return;
      const next = Array.from(frame.querySelectorAll<HTMLButtonElement>("[data-widget-button]"))
        .find(button => button.dataset.widgetButton === last.button.dataset.widgetButton);
      (next ?? frame.querySelector<HTMLButtonElement>(".widget-toggle"))?.focus({ preventScroll: true });
    };
    const content = frame.querySelector(".widget-content");
    if (!content || content.querySelector(":scope > :not(.widget-end)")) return restore();
    const observer = new MutationObserver(() => {
      observer.disconnect();
      restore();
    });
    observer.observe(content, { childList: true });
    return () => observer.disconnect();
  });

  const jump = (id: string) => {
    const frame = frames.current.get(id);
    if (!frame || !list.current) return;
    list.current.scrollTop += frame.getBoundingClientRect().top - list.current.getBoundingClientRect().top - 12;
    frame.querySelector<HTMLElement>(".widget-toggle")?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    if (!target || target === items[0]?.id) return;
    const tick = requestAnimationFrame(() => jump(target));
    return () => cancelAnimationFrame(tick);
  }, []);

  function move(from: number, to: number) {
    if (from === to) return;
    const id = items[from]!.id;
    void model.move(from, to);
    requestAnimationFrame(() => {
      const menu = frames.current.get(id)?.querySelector<HTMLElement>(".widget-more");
      menu?.focus({ preventScroll: true });
      menu?.scrollIntoView({ block: "nearest" });
    });
  }
  const { drag, moved, start } = useWidgetDrag(move);
  const disabled = !connection || saving;
  const movable = items.length > 1;
  return <div className="desk-body widget-stack" ref={list}>
    {model.unavailable && <p role="alert">置きものを読み込めませんでした。<button onClick={model.refresh}>再試行</button></p>}
    {model.error && <p role="alert">{model.error}</p>}
    {items.length >= 4 && <nav aria-label="置きものの一覧" className="widget-index">
      {items.map(item => <button key={item.id} title={item.title}
        aria-label={item.changed ? `${item.title}、前回から変更` : item.title}
        onClick={() => {
          setExpanded(new Map(expanded).set(item.id, true));
          requestAnimationFrame(() => jump(item.id));
        }}>
        <span className="widget-dot" data-changed={item.changed || undefined} aria-hidden />
        <bdi>{item.title}</bdi>
      </button>)}
    </nav>}
    {items.map((item, index) => {
      const open = expanded.get(item.id) ?? items.length <= 3;
      const result = model.result(item);
      const press = result?.kind === "sending" ? undefined : model.press;
      const status = open && result?.kind !== "error" ? result?.message : undefined;
      const moving = drag?.from === index;
      const drop = drag?.to === index && !moving ? (drag.from > index ? "before" : "after") : undefined;
      return <article key={item.id} className="widget-frame" aria-label={item.title}
        ref={node => { if (node) frames.current.set(item.id, node); else frames.current.delete(item.id); }}
        onFocusCapture={({ target }) => {
          focused.current = target instanceof HTMLButtonElement && target.dataset.widgetButton
            ? { widget: item.id, button: target } : null;
        }}
        onBlurCapture={({ target }) => {
          if (target instanceof HTMLButtonElement && !target.disabled && target.isConnected) focused.current = null;
        }}
        data-moving={moving || undefined} data-drop={drop}>
        <header style={moving ? { transform: `translateY(${drag.offset}px)` } : undefined}>
          <button className="widget-toggle" aria-expanded={open}
            onPointerDown={movable && !disabled ? event => start(event, index) : undefined}
            onClick={event => {
              if (event.detail && moved.current) return;
              setExpanded(new Map(expanded).set(item.id, !open));
            }}>
            {movable && <span className="widget-grip" aria-hidden title="ドラッグして並べ替え">
              <svg viewBox="0 0 10 16" width="10" height="16" fill="currentColor">
                {[3, 8, 13].map(y => <g key={y}><circle cx="2.5" cy={y} r="1.3" /><circle cx="7.5" cy={y} r="1.3" /></g>)}
              </svg>
            </span>}
            <Chevron />
            <span className="widget-byline">
              <bdi>{item.title}</bdi>
              <span>
                <ResidentAvatar resident={item.author} size={24} plain /><bdi>{item.author.name}</bdi>
                <time dateTime={item.updated_at} title={new Date(item.updated_at).toLocaleString("ja-JP")}>{updated(item.updated_at)}</time>
                {item.updated_by && <bdi>{item.updated_by.name}が更新</bdi>}
                {item.changed && <span className="widget-change">前回から変更</span>}
              </span>
            </span>
          </button>
          <DropdownMenu alignment="end" menuWidth={172} presentation="popover"
            renderTrigger={props => <button {...props} type="button" className="widget-more" aria-label={`${item.title}の操作`}>
              <svg aria-hidden width="20" height="20" viewBox="0 0 20 20" fill="currentColor">
                {[4, 10, 16].map(x => <circle key={x} cx={x} cy="10" r="1.6" />)}
              </svg>
            </button>}
            items={[
              { id: "up", label: "上へ", isDisabled: disabled || index === 0, onClick: () => move(index, index - 1) },
              { id: "down", label: "下へ", isDisabled: disabled || index === items.length - 1, onClick: () => move(index, index + 1) },
              ...(onRemove && item.can_remove ? [{ id: "remove", label: "片付ける…", isDisabled: disabled, onClick: () => onRemove(item) }] : []),
            ]} />
        </header>
        {open && <WidgetBoundary key={item.appearance_rev}>
          {WidgetContent === undefined ? <p>読み込み中…</p> : WidgetContent === null ?
            <p role="alert">表示に必要なファイルを読み込めませんでした。<button onClick={() => setRenderer(undefined)}>再試行</button></p> :
            <WidgetContent title={item.title} components={item.components} data={item.data} author={item.author.name}
              images={item.images && Object.fromEntries(Object.entries(item.images).map(([name, { id, width, height }]) =>
                [name, { width, height, src: "/api/widget-images/" + encodeURIComponent(id) }]))}
              form={model.form(item)} actions={item.actions} onPress={press && (action => void press(item, action))}>
              {connection && item.changed && !covered && <End key={`${connection}/${item.rev}`} seen={until => void model.seen(item, until)} />}
            </WidgetContent>}
        </WidgetBoundary>}
        <div role="status" className={status ? "widget-result" : "widget-announcement"}>{status}</div>
        {open && result?.kind === "error" && <p className="widget-result" role="alert">{result.message}</p>}
      </article>;
    })}
    <span className="widget-announcement" role="status">{model.message}</span>
  </div>;
}

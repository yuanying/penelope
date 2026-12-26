import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { HousePersonView, HousePersonWidget } from "@penelope/contract";

import type { Session, Snapshot } from "../model/session.ts";
import { DeskPanel } from "./DeskPanel.tsx";
import { FoldIcon } from "./icons.tsx";
import { ResidentAvatar } from "./residents.tsx";
import { useRoomWidgets, type useWidgetPresses } from "./useRoomWidgets.ts";
import { Chevron, WidgetStack } from "./WidgetStack.tsx";

const FOLDED = "house-widget-column-folded";
type Room = HousePersonView["rooms"][number];
type Options = {
  column: ReturnType<typeof useWidgetColumn>;
  presses: ReturnType<typeof useWidgetPresses>;
  room: Room | undefined;
  phone: boolean;
  dock: boolean;
  peek: boolean;
  roomHeading: RefObject<HTMLHeadingElement | null>;
};

export function useWidgetColumn() {
  const [folded, setFolded] = useState(() => {
    try { return window.localStorage.getItem(FOLDED) === "yes"; }
    catch { return false; }
  });
  const fold = (value: boolean) => {
    setFolded(value);
    try { window.localStorage.setItem(FOLDED, value ? "yes" : "no"); }
    catch { /* The preference lasts for this page only. */ }
  };
  return { folded, fold };
}

export function useWidgetPanel(session: Session, snapshot: Snapshot, { room, phone, dock, peek, roomHeading, column, presses }: Options) {
  const model = useRoomWidgets(session, snapshot, room?.id, presses, peek);
  const { folded, fold } = column;
  const [opened, setOpened] = useState<{ room: string; target: string }>();
  const [removing, setRemoving] = useState<HousePersonWidget>();
  const entry = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { items, removedIndex } = model;
  useLayoutEffect(() => {
    if (removedIndex === undefined) return;
    const toggles = heading.current?.closest(".widget-panel")?.querySelectorAll<HTMLButtonElement>(".widget-toggle");
    const next = toggles?.[removedIndex] ?? toggles?.[removedIndex - 1];
    (next ?? heading.current ?? roomHeading.current)?.focus();
  }, [removedIndex, roomHeading]);
  const changed = items.filter(w => w.changed);
  const first = changed[0] ?? items[0];
  const docked = dock && !folded;
  const drawer = !docked && !!first && !!opened && opened.room === room?.id;
  const confirm = !peek && removing && items.some(w => w.id === removing.id && w.can_remove) ? removing : undefined;
  useEffect(() => {
    if (!drawer) setOpened(undefined);
    if (!confirm || (!drawer && !docked)) setRemoving(undefined);
  }, [drawer, docked, confirm]);

  if (!room) return {};
  if (!first) return {
    entry: model.error ? <p role="alert">{model.error}</p> : model.unavailable && <button className="widget-entry" onClick={model.refresh}>置きものを読み込めませんでした。再試行</button>,
  };

  const close = () => {
    if (docked) fold(true);
    setOpened(undefined);
    requestAnimationFrame(() => entry.current?.focus({ preventScroll: true }));
  };
  const show = () => {
    model.clearError();
    setOpened({ room: room.id, target: first.id });
    if (dock) {
      fold(false);
      requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
    }
  };

  return {
    covered: drawer || !!confirm,
    entry: !docked && <button ref={entry} className="widget-entry" aria-haspopup={dock ? undefined : "dialog"} onClick={show}>
      <b>置きもの <span>{items.length}</span></b>
      <ResidentAvatar resident={first.author} size={24} plain named />
      <bdi>{first.title}</bdi>
      {first.changed && <span className="widget-change">{changed.length === 1 ? "前回から変更" : `ほか ${changed.length - 1} 件変更`}</span>}
      <Chevron />
    </button>,
    panel: (docked || drawer) && <DeskPanel key={room.id} wide={docked} phone={phone} className="widget-panel"
      label={`${room.name}の置きもの`} close={close} closeWideOnEscape={false}>
      <header className="desk-head">
        <h2 ref={heading} tabIndex={-1}><bdi>{room.name}の置きもの</bdi><span>{items.length} 件</span></h2>
        <IconButton variant="ghost" icon={<Icon icon={drawer ? "close" : FoldIcon} />}
          label={drawer ? "置きものを閉じる" : "置きものを畳む"} onClick={close} />
      </header>
      <p className="widget-note">{peek ? "覗いている間は自分の並び順だけ変えられます。" : "住人が作ったものです。家の承認はできません。"}</p>
      <WidgetStack model={model} target={opened?.target} onRemove={peek ? undefined : setRemoving} covered={!!confirm} />
      {confirm && <AlertDialog isOpen onOpenChange={open => { if (!open) setRemoving(undefined); }}
        title={`「${confirm.title}」を片付けますか？`}
        description={`${confirm.author.name}が作った置きものを${room.name}から取り除きます。全員の画面から消え、元に戻せません。作者がまだ受け取っていない連絡も消えます。`}
        cancelLabel="キャンセル" actionLabel="片付ける" actionVariant="destructive"
        onAction={() => { setRemoving(undefined); void model.remove(confirm); }} />}
    </DeskPanel>,
  };
}

import { useEffect, useReducer, useState } from "react";

import type { HousePersonWidget } from "@penelope/contract";

import type { Session, Snapshot } from "../model/session.ts";

type List = {
  room: string | undefined;
  items: HousePersonWidget[];
  saving?: symbol;
  unavailable?: boolean;
  message?: string | undefined;
  removedIndex?: number;
  error?: string;
};

export function useRoomWidgets(session: Session, snapshot: Snapshot, room: string | undefined) {
  const connection = snapshot.line.kind === "open" ? snapshot.line.connection : undefined;
  const revision = room && snapshot.widgetRevisions.get(room);
  const [reload, refresh] = useReducer(n => n + 1, 0);
  const [list, setList] = useState<List>({ room, items: [] });
  if (list.room !== room) setList({ room, items: [] });

  useEffect(() => {
    if (!room || !connection || list.saving) return;
    const controller = new AbortController();
    const { signal } = controller;
    void session.widgets(room, signal).then(items => {
      if (signal.aborted) return;
      setList(current => current.room !== room || current.saving ? current : {
        room, message: current.message,
        items: items.map(item => {
          const same = current.items.find(old => old.id === item.id && old.rev === item.rev);
          return same ? { ...item, components: same.components, data: same.data } : item;
        }),
      });
    }, () => {
      if (!signal.aborted) setList(current => ({ ...current, unavailable: true }));
    });
    return () => controller.abort();
  }, [session, room, revision, connection, list.saving, reload]);

  const move = async (from: number, to: number) => {
    if (!room || !connection || list.saving || from === to) return;
    const items = [...list.items];
    const item = items.splice(from, 1)[0]!;
    items.splice(to, 0, item);
    const saving = Symbol();
    setList({ room, items, saving });
    try {
      await session.orderWidgets(room, items.map(item => item.id), connection);
      setList(current => current.saving !== saving ? current : {
        room, items: current.items, message: `${item.title}を${to + 1}番目に移動しました。`,
      });
    } catch {
      setList(current => current.saving !== saving ? current : { room, items: list.items, error: "並び順を保存できませんでした。" });
    }
  };

  const remove = async (item: HousePersonWidget) => {
    if (!room || list.saving) return;
    const saving = Symbol();
    setList({ room, items: list.items, saving });
    try {
      await session.removeWidget(room, item);
      setList(current => current.saving !== saving ? current : {
        room, items: current.items.filter(w => w.id !== item.id), removedIndex: current.items.findIndex(w => w.id === item.id),
      });
    } catch {
      setList(current => current.saving !== saving ? current : { room, items: list.items, error: "片付けられませんでした。" });
    }
  };

  const seen = async (item: HousePersonWidget, untilHidden: AbortSignal) => {
    if (!room || !connection) return;
    try {
      await session.seen(room, item, connection);
      const clear = () => setList(current => ({
        ...current,
        items: current.items.map(w => w.id === item.id && w.rev === item.rev ? { ...w, changed: false } : w),
      }));
      if (untilHidden.aborted) clear();
      else untilHidden.addEventListener("abort", clear, { once: true });
    } catch {
      // Keep the mark until the next opening or reconnect.
    }
  };

  return { ...list, saving: !!list.saving, connection, move, remove, seen, refresh };
}

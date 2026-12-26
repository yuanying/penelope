import { useEffect, useReducer, useRef, useState } from "react";

import type { HousePersonWidget, HouseWidgetPress } from "@penelope/contract";

import { Refused } from "../model/api.ts";
import type { Session, Snapshot } from "../model/session.ts";

type List = {
  room: string | undefined;
  items: HousePersonWidget[];
  saving?: symbol;
  unavailable?: boolean;
  message?: string | undefined;
  removedIndex?: number;
  error?: string | undefined;
  conflict?: string | undefined;
};

const conflict = "先に変更があったため、操作は反映されませんでした。";
type Result = { kind: "sending" | "success" | "error"; message: string };

export function useWidgetPresses(session: Session) {
  const [results, setResults] = useState(new Map<string, Result>());
  const sending = useRef(new Set<string>());
  const send = async (room: string, item: HousePersonWidget, press: HouseWidgetPress | undefined, connection: string) => {
    const key = `${room}/${item.id}`;
    if (sending.current.has(key)) return;
    const set = (result: Result) => setResults(current => new Map(current).set(key, result));
    if (!press) {
      set({ kind: "error", message: "ボタンの情報を読み取れませんでした。" });
      return;
    }
    sending.current.add(key);
    set({ kind: "sending", message: "送信中…" });
    try {
      await session.pressWidget(room, item, press, connection);
      const notify = item.actions?.[press.action]?.kind === "notify";
      set({ kind: "success", message: notify ? "連絡を受け付けました。" : "置きものを変更しました。" });
    } catch (error) {
      if (error instanceof Refused && error.code === "widget-changed") {
        set({ kind: "error", message: conflict });
        return "changed";
      }
      const refused = error instanceof Refused && error.status < 500;
      const message = !refused ? "結果を確認できませんでした。自動では再送しません。" :
        error.code === "not-resident" ? "作者が家を離れているため、連絡できません。" : "操作を受け付けられませんでした。";
      set({ kind: "error", message });
    } finally {
      sending.current.delete(key);
    }
  };
  return { results, send };
}

export function useRoomWidgets(session: Session, snapshot: Snapshot, room: string | undefined,
  presses: ReturnType<typeof useWidgetPresses>, peek: boolean) {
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
        room, message: current.message, error: current.error,
        conflict: items.some(item => item.id === current.conflict) ? undefined : current.conflict,
        items: items.map(item => {
          const same = current.items.find(old => old.id === item.id && old.rev === item.rev);
          return same ? { ...item, components: same.components, data: same.data, ...(same.actions && { actions: same.actions }) } : item;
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

  const error = list.conflict && !list.items.some(item => item.id === list.conflict) ? conflict : list.error;
  const clearError = () => setList(current => ({ ...current, error: undefined, conflict: undefined }));
  const result = (item: HousePersonWidget) => presses.results.get(`${room}/${item.id}`);
  const press = peek || !connection || !room ? undefined : async (item: HousePersonWidget, action: HouseWidgetPress | undefined) => {
    if (await presses.send(room, item, action, connection) === "changed") {
      setList(current => current.room === room ? { ...current, conflict: item.id } : current);
      refresh();
    }
  };

  return { ...list, error, saving: !!list.saving, connection, move, remove, seen, refresh, clearError, press, result };
}

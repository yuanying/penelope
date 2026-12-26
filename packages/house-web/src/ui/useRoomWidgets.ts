import { useEffect, useReducer, useRef, useState } from "react";

import type { HousePersonWidget, HouseWidgetPress } from "@penelope/contract";

import { Refused } from "../model/api.ts";
import type { Draft, Form } from "../widget/Fields.tsx";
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
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const reconcile = (room: string, items: HousePersonWidget[]) => {
    setDrafts(current => current.flatMap(draft => {
      if (draft.room !== room) return [draft];
      const item = items.find(item => item.id === draft.widget);
      if (!item) return [];
      return [item.appearance_rev === draft.appearance ? draft : { ...draft, appearance: null }];
    }));
  };
  const form = (room: string, item: HousePersonWidget, peek: boolean): Form => {
    const belongs = (d: Draft) => d.room === room && d.widget === item.id;
    const active = (d: Draft) => belongs(d) && d.appearance === item.appearance_rev;
    const old = (d: Draft) => belongs(d) && !active(d);
    return {
      drafts: new Map(drafts.filter(active).map(d => [d.id, d])),
      old: drafts.filter(old),
      discard: () => setDrafts(current => current.filter(d => !old(d))),
      edit: peek ? undefined : entry => setDrafts(current => {
        const next = current.filter(d => !(active(d) && d.id === entry.id));
        if (entry.text) next.push({ ...entry, room, widget: item.id, appearance: item.appearance_rev });
        return next;
      }),
    };
  };
  const sending = useRef(new Set<string>());
  const send = async (room: string, item: HousePersonWidget, press: HouseWidgetPress | undefined, connection: string) => {
    const key = `${room}/${item.id}`;
    if (sending.current.has(key)) return;
    const set = (result: Result) => setResults(current => new Map(current).set(key, result));
    if (!press) {
      set({ kind: "error", message: "ボタンの情報を読み取れませんでした。" });
      return;
    }
    const sent = drafts.filter(d => d.room === room && d.widget === item.id && d.appearance === item.appearance_rev &&
      press.inputs && Object.hasOwn(press.inputs, d.id));
    sending.current.add(key);
    set({ kind: "sending", message: "送信中…" });
    try {
      await session.pressWidget(room, item, press, connection);
      if (sent.length) setDrafts(current => current.filter(d => !sent.includes(d)));
      const notify = item.actions?.[press.action]?.kind === "notify";
      set({ kind: "success", message: notify ? "連絡を受け付けました。" : "操作を受け付けました。" });
    } catch (error) {
      if (error instanceof Refused && error.code === "widget-changed") {
        setDrafts(current => current.map(d => d.room === room && d.widget === item.id && d.appearance === item.appearance_rev
          ? { ...d, appearance: null } : d));
        set({ kind: "error", message: conflict });
        return "changed";
      }
      const refused = error instanceof Refused && error.status < 500;
      const message = !refused ? "結果を確認できませんでした。自動では再送しません。" :
        error.code === "too-many-widget-actions" ? "未受領の連絡がいっぱいです。時間をおいてからお試しください。" :
        error.code === "invalid-widget" ? "置きものに書き込めませんでした。空き容量や内容を確認してください。" :
        error.code === "not-resident" ? "作者が家を離れているため、連絡できません。" : "操作を受け付けられませんでした。";
      set({ kind: "error", message });
    } finally {
      sending.current.delete(key);
    }
  };
  const forget = (item: HousePersonWidget) => setDrafts(current => current.filter(d => d.widget !== item.id));
  return { results, send, form, reconcile, forget };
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
      presses.reconcile(room, items);
      setList(current => current.room !== room || current.saving ? current : {
        room, message: current.message, error: current.error,
        conflict: items.some(item => item.id === current.conflict) ? undefined : current.conflict,
        items: items.map(item => {
          const same = current.items.find(old => old.id === item.id && old.appearance_rev === item.appearance_rev);
          return same ? { ...item, components: same.components, data: same.rev === item.rev ? same.data : item.data,
            ...(same.actions && { actions: same.actions }) } : item;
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
      presses.forget(item);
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

  const form = (item: HousePersonWidget) => presses.form(room!, item, peek);
  return { ...list, form, error, saving: !!list.saving, connection, move, remove, seen, refresh, clearError, press, result };
}

import { useLayerDismissal } from "@astryxdesign/core/Layer";
import { type MouseEvent, useLayoutEffect, useRef, useState } from "react";

import type { HouseApprovals } from "@penelope/contract";

import { ApprovalDetail, approvalTime, outcome, past, Requester } from "./ApprovalDetail.tsx";
import { ApprovalIcon, BackIcon, ForwardIcon } from "./icons.tsx";
import type { Shown } from "./residents.tsx";
import type { Desk } from "./useApprovals.ts";
import { spaced } from "./words.ts";

const tabs = { pending: "承認待ち", history: "履歴", always: "いつも許した記録" };
type Tab = keyof typeof tabs;
type Residents = ReadonlyMap<string, Shown>;

export function ApprovalEntry({ desk, residents, onOpen }: {
  desk: Desk; residents: Residents; onOpen: (from: HTMLElement) => void;
}) {
  const previous = useRef<HTMLElement | null>(null);
  const { list, arrival } = desk;
  const first = list?.pending[0];
  const open = (event: MouseEvent<HTMLButtonElement>) => {
    onOpen(previous.current ?? event.currentTarget);
    previous.current = null;
  };
  const remember = () => {
    const field = document.activeElement;
    previous.current = field instanceof HTMLElement && field.isContentEditable ? field : null;
  };
  return <>
    {list && <button type="button" className="approval-entry" data-pending={!!first} onClick={open} onPointerDown={remember} aria-expanded={desk.visible}>
      <ApprovalIcon width={18} height={18} />
      {first ? <><b>承認待ち {list.pending.length} 件</b><time dateTime={first.expires_at}>最短 {approvalTime(first.expires_at)}</time></> : "承認の窓口"}
    </button>}
    {desk.failed && <button type="button" className="approval-retry" onClick={desk.reload}>承認の一覧を再取得</button>}
    {!desk.visible && arrival && <div className="approval-arrival" role="status" aria-label="承認の新着">
      <span>{spaced(residents.get("agent:" + arrival.agent_id)?.name ?? arrival.agent_id)}から承認の依頼です</span>
      <button type="button" onClick={open} onPointerDown={remember}>窓口を開く</button>
      <button type="button" onClick={desk.dismiss}>あとで</button>
    </div>}
  </>;
}

export function ApprovalDesk({ desk, wide, phone, residents }: {
  desk: Desk; wide: boolean; phone: boolean; residents: Residents;
}) {
  const list = desk.list!;
  const [tab, setTab] = useState<Tab>(list.pending.length > 0 ? "pending" : "history");
  const [id, select] = useState<string>();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { shouldDismissOnCloseRequest } = useLayerDismissal({
    isActive: !wide, getContainer: () => dialog.current, onDismiss: desk.close,
  });
  useLayoutEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    heading.current?.focus();
  }, [wide, id]);
  const sending = desk.submission?.id === id && desk.submission?.status === "sending";
  useLayoutEffect(() => {
    if (sending) heading.current?.focus();
  }, [sending]);
  const content = <>
    <header className="desk-head">
      <h2 tabIndex={-1} ref={heading}><ApprovalIcon width={20} height={20} />承認の窓口</h2>
      <button type="button" onClick={desk.close}>窓口を閉じる</button>
    </header>
    {desk.failed && <button type="button" className="approval-retry" onClick={desk.reload}>一覧を更新できません。再取得</button>}
    <div className="desk-body" key={id}>
      {id === undefined ? (
        <ApprovalList list={list} tab={tab} setTab={setTab} residents={residents} select={select} />
      ) : <>
        <button type="button" className="desk-back" onClick={() => select(undefined)}>
          <BackIcon width={18} height={18} />一覧に戻る（承認待ち {list.pending.length} 件）
        </button>
        <ApprovalDetail desk={desk} id={id} residents={residents} />
      </>}
    </div>
  </>;
  return wide ? (
    <aside className="desk" aria-label="承認の窓口" onKeyDown={(event) => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing && !event.defaultPrevented) {
        event.preventDefault();
        desk.close();
      }
    }}>{content}</aside>
  ) : (
    <dialog className="desk profile-drawer" ref={dialog} aria-label="承認の窓口" closedby={phone ? undefined : "any"}
      onCancel={(event) => {
        event.preventDefault();
        if (shouldDismissOnCloseRequest()) desk.close();
      }}>{content}</dialog>
  );
}

function ApprovalList({ list, tab, setTab, residents, select }: {
  list: HouseApprovals; tab: Tab; setTab: (tab: Tab) => void; residents: Residents; select: (id: string) => void;
}) {
  const rows = tab === "always" ? list.history.filter(({ state }) => "choice" in state && state.choice === "always") : list[tab];
  return <>
    <nav aria-label="承認の一覧">
      {(Object.keys(tabs) as Tab[]).map((key) => (
        <button key={key} type="button" aria-pressed={tab === key} onClick={() => setTab(key)}>
          {tabs[key]}{key === "pending" && " " + list.pending.length}
        </button>
      ))}
    </nav>
    <p className="muted">{tab === "pending" ? "回答期限が近い順です。期限を過ぎると自動で断ります。" :
      tab === "history" ? "回答や期限切れの新しい順です。" : "回答時の記録です。現在も有効かは家では分かりません。"}</p>
    {!rows.length && <p>{tab === "pending" ? "承認待ちはありません。" : "記録はありません。"}</p>}
    {rows.map((row) => {
      const { id, state, agent_id, title, summary, expires_at } = row;
      const agent = residents.get("agent:" + agent_id);
      return <button key={id} type="button" className="desk-row" onClick={() => select(id)}>
        <Requester row={row} agent={agent} />
        <strong dir="auto">{title}</strong>
        <span dir="auto">{summary}</span>
        <span className="desk-row-end">
          {state.status === "pending" ? <time dateTime={expires_at}>回答期限　{approvalTime(expires_at)}</time> :
            state.status === "expired" ? "回答期限切れ" : <>{past[state.choice]}　{outcome[state.status]}</>}
          <ForwardIcon width={18} height={18} />
        </span>
      </button>;
    })}
  </>;
}

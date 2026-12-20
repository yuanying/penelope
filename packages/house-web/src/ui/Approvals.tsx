import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import type { HouseApprovals } from "@penelope/contract";

import { ApprovalDetail, approvalTime, outcome, past, Requester } from "./ApprovalDetail.tsx";
import { DeskPanel, useDeskEntry } from "./DeskPanel.tsx";
import { ApprovalIcon, ClockIcon, BackIcon, ForwardIcon } from "./icons.tsx";
import type { Shown } from "./residents.tsx";
import { useOverdue } from "./useOverdue.ts";
import type { Desk } from "./useApprovals.ts";
import { spaced } from "./words.ts";

const tabs = { pending: "承認待ち", history: "履歴", always: "いつも許した記録" };
type Tab = keyof typeof tabs;
type Residents = ReadonlyMap<string, Shown>;

type EntryProps = { desk: Desk; onOpen: (from: HTMLElement) => void };

export function ApprovalEntry({ desk, onOpen }: EntryProps) {
  const trigger = useDeskEntry(onOpen);
  const first = desk.list?.pending[0];
  const soon = useOverdue(first ? Date.parse(first.expires_at) - 24 * 60 * 60_000 : NaN);
  if (!desk.list) return null;
  const count = desk.list.pending.length;
  const label = first ? `承認待ち ${count} 件、${soon ? "期限間近、" : ""}最短 ${approvalTime(first.expires_at)}` : "承認の窓口";
  return <button type="button" className="approval-entry" {...trigger} aria-expanded={desk.visible} aria-label={label} title={label}>
    <ApprovalIcon width={18} height={18} /><b>承認</b>
    {count > 0 && <span className="unread" data-soon={soon} aria-hidden>
      {soon && <ClockIcon width={14} height={14} />}{count > 99 ? "99+" : count}
    </span>}
  </button>;
}

export function ApprovalNotice({ desk, residents, onOpen }: EntryProps & { residents: Residents }) {
  const trigger = useDeskEntry(onOpen);
  const { arrival } = desk;
  return <>
    {desk.failed && <button type="button" className="approval-retry" onClick={desk.reload}>承認の一覧を再取得</button>}
    {!desk.visible && arrival && <div className="approval-arrival" role="status" aria-label="承認の新着">
      <span>{spaced(residents.get("agent:" + arrival.agent_id)?.name ?? arrival.agent_id)}から承認の依頼です</span>
      <button type="button" {...trigger}>窓口を開く</button>
      <button type="button" onClick={desk.dismiss}>あとで</button>
    </div>}
  </>;
}

export function ApprovalDesk({ desk, wide, phone, residents, footer }: {
  desk: Desk; wide: boolean; phone: boolean; residents: Residents; footer?: ReactNode;
}) {
  const list = desk.list!;
  const [tab, setTab] = useState<Tab>(list.pending.length > 0 ? "pending" : "history");
  const [id, select] = useState<string>();
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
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
  // Keep the selected request when DMs temporarily use the right column.
  if (!desk.visible) return null;
  return <DeskPanel wide={wide} phone={phone} label="承認の窓口" className="desk" close={desk.close}>
    {content}
    {footer}
  </DeskPanel>;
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

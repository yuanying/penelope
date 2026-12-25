import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { accessOutcome, ApprovalDetail, approvalTime, outcome, past, Requester } from "./ApprovalDetail.tsx";
import { DeskPanel, useDeskEntry } from "./DeskPanel.tsx";
import { ApprovalIcon, ClockIcon, BackIcon, ForwardIcon } from "./icons.tsx";
import type { Shown } from "./residents.tsx";
import { useOverdue } from "./useOverdue.ts";
import type { Desk, DeskList } from "./useApprovals.ts";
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
      <span>{spaced(residents.get("agent:" + arrival.agent_id)?.name ?? arrival.agent_id)}から承認の依頼です
        {"origin" in arrival && <>（期限付きの許可、申請の期限 {approvalTime(arrival.expires_at)}、承認待ち {desk.list?.pending.length} 件）</>}</span>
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
      {list.unavailable.map(agent => <p className="desk-effect" role="status" key={agent}>
        {residents.get("agent:" + agent)?.name ?? agent}の期限付きの許可は同期が途切れています。手元で確認してください。
      </p>)}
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
  list: DeskList; tab: Tab; setTab: (tab: Tab) => void; residents: Residents; select: (id: string) => void;
}) {
  const rows = tab === "always" ? list.history.filter(row => "state" in row && "choice" in row.state && row.state.choice === "always") : list[tab];
  return <>
    <nav aria-label="承認の一覧">
      {(Object.keys(tabs) as Tab[]).map((key) => (
        <button key={key} type="button" aria-pressed={tab === key} onClick={() => setTab(key)}>
          {tabs[key]}{key === "pending" && " " + list.pending.length}
        </button>
      ))}
    </nav>
    <p className="muted">{tab === "pending" ? "期限が近い順です。" :
      tab === "history" ? "回答や取り下げ、期限切れの新しい順です。" : "回答時の記録です。現在も有効かは家では分かりません。"}</p>
    {!rows.length && <p>{tab === "pending" ? "承認待ちはありません。" : "記録はありません。"}</p>}
    {rows.map((row) => {
      const { id, agent_id, title, expires_at } = row;
      const access = "origin" in row;
      const agent = residents.get("agent:" + agent_id);
      return <button key={id} type="button" className="desk-row" onClick={() => select(id)}>
        <Requester row={row} agent={agent} />
        <strong dir="auto">{title}</strong>
        {!access ? <span dir="auto">{row.summary}</span> : row.outcome ?
          <time className="muted" dateTime={row.outcome.at}>終了日時　{approvalTime(row.outcome.at)}</time> :
          <span>手元の道具での宛先　<b>{row.agent}</b></span>}
        <span className="desk-row-end">
          {tab === "pending" ? <time dateTime={expires_at}>{access ? "申請の期限" : "回答期限"}　{approvalTime(expires_at)}</time> :
            access ? accessOutcome(row) :
            row.state.status === "expired" ? "回答期限切れ" :
            "choice" in row.state && <>{past[row.state.choice]}　{outcome[row.state.status]}</>}
          <ForwardIcon width={18} height={18} />
        </span>
      </button>;
    })}
  </>;
}

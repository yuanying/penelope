import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import type { HouseApprovalChoice, HouseApprovalDetail, HouseApprovalRow, HouseApprovalState } from "@penelope/contract";

import { isAsleep, ResidentAvatar, type Shown } from "./residents.tsx";
import type { Desk } from "./useApprovals.ts";
import { spaced } from "./words.ts";

const when = new Intl.DateTimeFormat("ja-JP", { dateStyle: "short", timeStyle: "short" });
export const approvalTime = (time: string) => when.format(new Date(time));
const choices = { once: "この 1 回だけ許す", always: "いつも許す", deny: "断る" };
export const past = { once: "この 1 回だけ許しました", always: "いつも許しました", deny: "断りました" };
export const outcome = { running: "実行待ち", succeeded: "実行成功", failed: "実行失敗", unknown: "結果不明", denied: "実行なし" };

export function Requester({ row, agent }: { row: HouseApprovalRow; agent: Shown | undefined }) {
  return <span className="desk-requester">
    {agent && <ResidentAvatar resident={agent} size={32} plain />}
    <b>{agent?.name ?? row.agent_id}</b>
    <span>{row.source.name}</span>
  </span>;
}

export function ApprovalDetail({ id, desk, residents }: {
  id: string; desk: Desk; residents: ReadonlyMap<string, Shown>;
}) {
  const [item, setItem] = useState<HouseApprovalDetail | null>();
  const { submission, revision, reload, detail } = desk;
  const submitted = submission?.id === id ? submission : undefined;
  const sending = submitted?.status === "sending";
  useEffect(() => {
    if (sending) {
      setItem(undefined);
      return;
    }
    let current = true;
    void detail(id).then(
      (result) => { if (current) setItem(result); },
      () => { if (current) setItem(null); },
    );
    return () => { current = false; };
  }, [id, detail, revision, sending]);

  const deadline = item?.state.status === "pending" ? Date.parse(item.expires_at) : undefined;
  useEffect(() => {
    if (!deadline || deadline <= Date.now()) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) reload();
      else timer = setTimeout(check, Math.min(remaining, 2_147_483_647));
    };
    check();
    return () => clearTimeout(timer);
  }, [deadline, reload]);

  if (sending) return <p role="status">回答を送っています…</p>;
  if (item === undefined) return <p role="status">確認しています…</p>;
  if (!item) return <div role="alert">
    {submitted?.status === "accepted" && <p>{past[submitted.answer.choice]}　{approvalTime(submitted.answer.answered_at)}</p>}
    <p>依頼の状態を確認できません。回答は送り直しません。</p>
    <button type="button" className="approval-retry" onClick={reload}>状態を再取得</button>
  </div>;
  const agent = residents.get("agent:" + item.agent_id);
  const name = spaced(agent?.name ?? item.agent_id);
  const asleep = (agent && isAsleep(agent)) || desk.direct?.some((d) => d.agent_id === item.agent_id && d.sleeping);
  return <>
    <Requester row={item} agent={agent} />
    {item.state.status !== "pending" && <Receipt state={item.state} item={item} name={name} asleep={!!asleep} />}
    <div className="desk-dates">
      <time dateTime={item.requested_at}>依頼日時　{approvalTime(item.requested_at)}</time>
      <time dateTime={item.expires_at}>回答期限　{approvalTime(item.expires_at)}</time>
    </div>
    <section className="desk-question">
      <p>{item.source.asker}からの問い</p>
      <h3 dir="auto">{item.question}</h3>
      <strong dir="auto">{item.title}</strong>
      <dl>
        {item.fields.map(({ label, value }, i) => <div key={i}><dt>{label}</dt><dd dir="auto">{value}</dd></div>)}
        <div><dt>道具</dt><dd>{item.tool}</dd></div>
      </dl>
    </section>
    <p className="desk-effect">{item.effect}</p>
    {item.state.status === "pending" && (
      deadline !== undefined && deadline <= Date.now() ? <p role="status">回答期限に達しました。結果を待っています。</p>
      : submitted?.status === "accepted" || submitted?.status === "closed" ? <p role="status">回答の控えを待っています。</p>
      : <>
        {submitted?.status === "uncertain" && <p role="alert">回答を確認できませんでした。家では未回答です。もう一度選んでください。</p>}
        <Answer item={item} name={name} desk={desk} />
      </>
    )}
  </>;
}

type Selection =
  | { choice: "once" | "deny"; ready: boolean }
  | { choice: "always"; ready: boolean; checked: boolean };

function Answer({ item, name, desk }: { item: HouseApprovalDetail; name: string; desk: Desk }) {
  const [selection, select] = useState<Selection>();
  const choice = selection?.choice;
  useEffect(() => {
    if (!choice) return;
    const timer = setTimeout(() => select((now) => now && { ...now, ready: true }), 450);
    return () => clearTimeout(timer);
  }, [choice]);
  const scope = "scope" in item.always ? item.always.scope : undefined;
  const scopeId = useId();
  const disabled = !selection?.ready || (selection.choice === "always" && (!scope || !selection.checked)) || desk.submission?.status === "sending";
  return <div className="desk-answer">
    <div role="radiogroup" aria-label="回答">
      {item.choices.map((option) => <label key={option}>
        <input type="radio" name="approval" aria-label={choices[option]} checked={choice === option}
          aria-describedby={option === "always" ? scopeId : undefined}
          onChange={() => select(option === "always" ? { choice: option, ready: false, checked: false } : { choice: option, ready: false })} />
        <span><b>{choices[option]}</b>{option === "always" && <span id={scopeId}>{scope}</span>}</span>
      </label>)}
    </div>
    {"unavailable" in item.always && <p className="muted">いつも許せない理由　{item.always.unavailable}</p>}
    {selection?.choice === "always" && <label className="desk-check">
      <input type="checkbox" aria-describedby={scopeId} checked={selection.checked} onChange={(e) => select({ ...selection, checked: e.target.checked })} />
      この範囲で次回から確認せずに実行することを確かめました
    </label>}
    <button type="button" className="desk-submit" disabled={disabled} onClick={() => {
      if (disabled || !choice) return;
      if (Date.now() >= Date.parse(item.expires_at)) desk.reload();
      else void desk.answer(item.id, choice);
    }}>
      {!choice ? "回答を選んでください" : choice === "always" ? <>いつも許す<span>{scope}</span></> : name + "の依頼を" + choices[choice]}
    </button>
    <p className="muted">期限を過ぎると自動で断ります。結果は{name}に届きます。</p>
  </div>;
}

function Receipt({ state, item, name, asleep }: {
  state: Exclude<HouseApprovalState, { status: "pending" }>; item: HouseApprovalDetail; name: string; asleep: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { heading.current?.focus(); }, []);
  const delivery = "delivery" in state ? state.delivery : undefined;
  return <section className="desk-receipt" role="status">
    <h3 tabIndex={-1} ref={heading}>{state.status === "expired" ? "回答期限切れで自動で断りました" : past[state.choice]}</h3>
    {"answered_at" in state && <p>回答日時　{approvalTime(state.answered_at)}</p>}
    <p><b>{state.status === "expired" ? "実行なし" : outcome[state.status]}</b></p>
    {"reason" in state && <p dir="auto">{state.reason}</p>}
    <p>{name}への配送　{!delivery ? "実行結果待ち" : delivery.status === "pending"
      ? "届け待ち" + (asleep ? "（就寝中）" : "")
      : (delivery.status === "delivered" ? "配置が受領" : "配信期限切れ") + " " + approvalTime(delivery.at)}</p>
    {"choice" in state && state.choice === "always" && "scope" in item.always && <>
      <p><b>回答時の範囲</b>　{item.always.scope}</p>
      <p>今も有効かは家では分かりません。家からは取り消せません。</p>
    </>}
  </section>;
}

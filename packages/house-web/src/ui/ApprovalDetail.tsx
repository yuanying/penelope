import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import type { HouseAccessDetail, HouseAccessRow, HouseApprovalChoice, HouseApprovalDetail, HouseApprovalRow, HouseApprovalState } from "@penelope/contract";

import { isAsleep, ResidentAvatar, type Shown } from "./residents.tsx";
import type { Desk } from "./useApprovals.ts";
import { spaced } from "./words.ts";

const when = new Intl.DateTimeFormat("ja-JP", { dateStyle: "short", timeStyle: "short" });
export const approvalTime = (time: string) => when.format(new Date(time));
const choices = { once: "この 1 回だけ許す", always: "いつも許す", deny: "断る" };
export const past = { once: "この 1 回だけ許しました", always: "いつも許しました", deny: "断りました" };
export const outcome = { running: "実行待ち", succeeded: "実行成功", failed: "実行失敗", unknown: "結果不明", denied: "実行なし" };

export function Requester({ row, agent }: { row: HouseApprovalRow | HouseAccessRow; agent: Shown | undefined }) {
  return <span className="desk-requester">
    {agent && <ResidentAvatar resident={agent} size={32} plain />}
    <b>{agent?.name ?? row.agent_id}</b>
    <span>{"origin" in row ? "期限付きの許可" : row.source.name}</span>
  </span>;
}

export function ApprovalDetail({ id, desk, residents }: {
  id: string; desk: Desk; residents: ReadonlyMap<string, Shown>;
}) {
  const [item, setItem] = useState<HouseApprovalDetail | HouseAccessDetail | null>();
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

  const deadline = item && ("origin" in item ? item.status : item.state.status) === "pending" ? Date.parse(item.expires_at) : undefined;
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
  if (id.startsWith("access.") && (!item || !desk.list?.pending.some(row => row.id === id) && !desk.list?.history.some(row => row.id === id))) {
    return <p role="status">この申請は表示できません。手元で確認してください。</p>;
  }
  if (!item) return <div role="alert">
    {submitted?.status === "accepted" && <p>{past[submitted.answer.choice]}　{approvalTime(submitted.answer.answered_at)}</p>}
    <p>依頼の状態を確認できません。回答は送り直しません。</p>
    <button type="button" className="approval-retry" onClick={reload}>状態を再取得</button>
  </div>;
  const agent = residents.get("agent:" + item.agent_id);
  if ("origin" in item) {
    if (deadline && deadline <= Date.now()) return <p role="status">申請の期限に達しました。手元で確認してください。</p>;
    return <AccessDetail item={item} agent={agent} />;
  }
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

export function accessOutcome(row: HouseAccessRow) {
  switch (row.status) {
    case "granted": return "渡した　許可の期限 " + approvalTime(row.outcome!.until!);
    case "denied": return "断った";
    case "expired": return "申請の期限切れ";
    case "withdrawn": return "取り下げ";
  }
}

function AccessDetail({ item, agent }: { item: HouseAccessDetail; agent: Shown | undefined }) {
  const claimed = item.fields.filter(f => f.claimed);
  const command = `penelope-grant --agent ${item.agent} grant ${item.request_id}`;
  const [copy, setCopy] = useState<{ command: string; message: string }>();
  const commandFocused = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (item.status !== "pending" && commandFocused.current) {
      heading.current?.focus();
      commandFocused.current = false;
    }
  }, [item.status]);
  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopy({ command, message: "コマンドをコピーしました。" });
    } catch {
      setCopy({ command, message: "コピーできませんでした。コマンドを選択してコピーしてください。" });
    }
  };
  return <>
    <p className="desk-effect">配置から届いた写しです。家は内容を確認していません。</p>
    <Requester row={item} agent={agent} />
    <p>手元の道具での宛先　<b>{item.agent}</b></p>
    {item.outcome && <section className="desk-receipt">
      <h3 tabIndex={-1} ref={heading}>{accessOutcome(item)}</h3>
      <p>終了日時　{approvalTime(item.outcome.at)}</p>
    </section>}
    <div className="desk-dates">
      <time dateTime={item.requested_at}>申請日時　{approvalTime(item.requested_at)}</time>
      <time dateTime={item.expires_at}>申請の期限　{approvalTime(item.expires_at)}</time>
    </div>
    <section className="desk-question">
      <h3 dir="auto">{item.title}</h3>
      <dl>{item.fields.filter(f => !f.claimed).map(({ label, value }, i) =>
        <div key={i}><dt>{label}</dt><dd dir="auto">{value}</dd></div>)}</dl>
    </section>
    {claimed.length > 0 && <section className="desk-question desk-claims">
      <h3>住人の説明（未確認）</h3>
      <dl>{claimed.map(({ label, value }, i) =>
        <div key={i}><dt>{label}</dt><dd dir="auto">{value}</dd></div>)}</dl>
    </section>}
    {item.status === "pending" && <div className="desk-answer"
      onFocus={() => { commandFocused.current = true; }} onBlur={() => { commandFocused.current = false; }}>
      <p>ここでは答えられません。手元の penelope-grant で答えてください。</p>
      <code className="desk-receipt" tabIndex={0} onFocus={event => document.getSelection()?.selectAllChildren(event.currentTarget)}>{command}</code>
      <p role="status">{copy?.command === command && copy.message}</p>
      <button type="button" className="desk-submit" onClick={copyCommand}>コマンドをコピー</button>
      <p className="muted">貼った後に 1 行だけかを見て、署名の前に penelope-grant の画面で中身を確かめてください。</p>
    </div>}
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

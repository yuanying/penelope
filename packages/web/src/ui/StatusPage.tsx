import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Heading } from "@astryxdesign/core/Heading";
import { useCallback, useEffect, useState } from "react";

import type { AgentStatus, SubAgent } from "@penelope/contract";
import { WebLink } from "@penelope/web-ui";

import { type Api, Refused } from "../model/api.ts";
import { useAgent } from "./agent.tsx";
import { durationOf } from "./record.ts";
import { hashOf } from "./route.ts";
import { words } from "./words.ts";

const SLEEP = { awake: "起きている", falling_asleep: "眠りに入るところ", asleep: "眠っている" } as const;
const when = (at: string) => new Date(at).toLocaleString("ja-JP", { dateStyle: "medium", timeStyle: "short" });
type WakeNotice = { status: "info" | "error"; title: string };

export function StatusPage({ api }: { api: Api }) {
  const [snapshot, setSnapshot] = useState<{ status: AgentStatus; agents: SubAgent[]; conversation: string | null }>();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const { name } = useAgent();
  const [askedWakeAt, setAskedWakeAt] = useState<string>();
  const [waking, setWaking] = useState(false);
  const [wakeNotice, setWakeNotice] = useState<WakeNotice>();
  const read = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const [status, { agents }, { url }] = await Promise.all([
        api.status(), api.agents(), api.conversation().catch(() => ({ url: null })),
      ]);
      setSnapshot({ status, agents, conversation: url });
      return status;
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [api]);
  useEffect(() => { void read(); }, [read]);

  const wake = async (wakeAt: string) => {
    setWaking(true);
    setWakeNotice(undefined);
    try {
      const status = await api.wake(wakeAt);
      setSnapshot((current) => current && { ...current, status });
    } catch (error) {
      if (error instanceof Refused && error.status === 409) {
        const status = await read();
        if (status?.sleep.state === "awake") setWakeNotice({ status: "info", title: "もう起きています。" });
        else if (status) setWakeNotice({ status: "error", title: "状態が変わったため、起こせませんでした。" });
      } else setWakeNotice({ status: "error", title: "起こせませんでした。状態を読み直してから、もう一度試してください。" });
    } finally {
      setWaking(false);
    }
  };

  return (
    <div className="page">
      <section className="page-body" aria-label={words.places.status}>
        <div className="status-toolbar">
          <Heading level={1}>{words.places.status}</Heading>
          <Button label="読み直す" variant="secondary" isDisabled={loading || waking} onClick={() => { setWakeNotice(undefined); void read(); }} />
        </div>
        {failed && <Banner role="alert" status="error" title="状態を読み込めませんでした。" />}
        {loading && snapshot === undefined && <p role="status" className="muted">読み込み中…</p>}
        {snapshot && <>
          <MainStatus status={snapshot.status} loading={loading} waking={waking} wakeNotice={wakeNotice} onWake={setAskedWakeAt} />
          {snapshot.conversation && <p>
            {snapshot.status.paused && "停止と再開は会話のページで行えます。"}
            <WebLink href={snapshot.conversation}>会話を開く<span aria-hidden="true"> ↗</span></WebLink>
          </p>}
          <section aria-label="サブエージェント">
            <Heading level={2}>サブエージェント</Heading>
            {snapshot.agents.length === 0 ? <p className="muted">開いているサブエージェントはいません。</p> : (
              <ul className="status-agents">
                {snapshot.agents.map((agent) => (
                  <li key={agent.agent}>
                    <a href={hashOf({ place: "log", page: { kind: "sub_agent", id: agent.agent } })}>{agent.agent}</a>
                    <p>{agent.purpose}</p>
                    <p className="muted">
                      {agent.state === "thinking" ? "作業中" : "待機中"}（{when(agent.state_since)} から） ・ 開始 {when(agent.started_at)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>}
      </section>
      <AlertDialog
        isOpen={askedWakeAt !== undefined}
        onOpenChange={(open) => { if (!open) setAskedWakeAt(undefined); }}
        title={`${name || "エージェント"}を起こしますか？`}
        description="予定の時刻より早く起こします。"
        cancelLabel="やめる"
        actionLabel="起こす"
        actionVariant="primary"
        onAction={() => {
          setAskedWakeAt(undefined);
          if (askedWakeAt !== undefined) void wake(askedWakeAt);
        }}
      />
    </div>
  );
}

function MainStatus({ status, loading, waking, wakeNotice, onWake }: {
  status: AgentStatus; loading: boolean; waking: boolean; wakeNotice: WakeNotice | undefined; onWake: (wakeAt: string) => void;
}) {
  const { sleep } = status;
  const organizing = sleep.state === "falling_asleep";
  return (
    <section aria-label="本体の状態">
      <Heading level={2}>本体の状態</Heading>
      {status.paused && <p role="status">
        <strong>停止中</strong>
        {status.paused_at && <>（<time dateTime={status.paused_at}>{when(status.paused_at)}</time> から）</>}
      </p>}
      <dl className="record-facts">
        <div><dt>眠り</dt><dd aria-live="polite">{SLEEP[sleep.state]}</dd></div>
        {sleep.state !== "awake" && <div><dt>起床予定</dt><dd>{when(sleep.wake_at)}</dd></div>}
        <div><dt>眠気</dt><dd>{status.sleepiness} / 100</dd></div>
        <div><dt>起きてから</dt><dd>{durationOf(status.awake_seconds)}</dd></div>
        {status.context && <div><dt>コンテキスト</dt><dd>{status.context.tokens.toLocaleString()} / {status.context.context_window.toLocaleString()} トークン</dd></div>}
        <div><dt>気分</dt><dd>{status.mood ?? "未設定"}</dd></div>
      </dl>
      {!status.paused && sleep.state !== "awake" && <div className="status-wake">
        <Button label="起こす" isLoading={waking} isDisabled={loading || organizing || waking}
          aria-describedby={organizing ? "status-organizing" : undefined} onClick={() => onWake(sleep.wake_at)} />
        {organizing && <span className="muted" id="status-organizing">記憶を整理しています</span>}
      </div>}
      {!status.paused && wakeNotice && <Banner role={wakeNotice.status === "error" ? "alert" : "status"} {...wakeNotice} />}
    </section>
  );
}

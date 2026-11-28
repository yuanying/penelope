import { Button } from "@astryxdesign/core/Button";
import { CodeBlock } from "@astryxdesign/core/CodeBlock";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { useEffect, useRef, useState } from "react";

import type { Activity, AgentId, RecordActivity } from "@penelope/contract";

import { type Api, Unauthorized } from "../model/api.ts";
import { FlowLine } from "./FlowLine.tsx";
import { hashOf } from "./route.ts";
import { words } from "./words.ts";

const w = words.record;
type LiveBlock = { id: number; activity: Exclude<Activity, { kind: "turn_start" | "turn_end" | "house_reply" }> };
type LiveTurn = { id: string; ended: boolean; blocks: LiveBlock[] };
type LiveTurns = ReadonlyMap<AgentId, LiveTurn>;

function append(turns: LiveTurns, { agent, activity, id }: RecordActivity): LiveTurns {
  if (activity.kind === "house_reply") return turns;
  const turn = turns.get(agent);
  const current = turn?.id === activity.turn_id ? turn : { id: activity.turn_id, ended: false, blocks: [] };
  return new Map(turns).set(agent, {
    id: current.id,
    ended: current.ended || activity.kind === "turn_end",
    blocks: activity.kind === "turn_start" || activity.kind === "turn_end" ? current.blocks : [...current.blocks, { activity, id }],
  });
}

export function LiveRecord({ api, onUnauthorized }: { api: Api; onUnauthorized: () => void }) {
  const [turns, setTurns] = useState<LiveTurns>(new Map());
  const [connection, setConnection] = useState<"opening" | "live" | "retrying" | "closed">("opening");
  const [attempt, setAttempt] = useState(0);
  const cursor = useRef<number | undefined>(undefined);

  useEffect(() => {
    const abort = new AbortController();
    let stream: ReturnType<Api["recordStream"]> | undefined;
    const connect = async () => {
      let after = cursor.current;
      if (after === undefined) {
        const snapshot = await api.recordLive(abort.signal);
        if (abort.signal.aborted) return;
        setTurns(snapshot.activities.reduce<LiveTurns>(append, new Map()));
        after = cursor.current = snapshot.cursor;
      }
      const source = stream = api.recordStream(after);
      source.addEventListener("open", () => setConnection("live"));
      source.addEventListener("message", ({ data }) => {
        const block = JSON.parse(data) as RecordActivity;
        if (block.id <= (cursor.current ?? 0)) return;
        cursor.current = block.id;
        setTurns((now) => append(now, block));
      });
      source.addEventListener("error", () => {
        if (source.readyState !== EventSource.CLOSED) return setConnection("retrying");
        setConnection("closed");
        void api.recordUnseen().catch((error: unknown) => {
          if (!abort.signal.aborted && error instanceof Unauthorized) onUnauthorized();
        });
      });
    };
    void connect().catch((error: unknown) => {
      if (abort.signal.aborted) return;
      if (error instanceof Unauthorized) onUnauthorized();
      else setConnection("closed");
    });
    return () => {
      abort.abort();
      stream?.close();
    };
  }, [api, attempt, onUnauthorized]);

  if (turns.size === 0 && (connection === "opening" || connection === "live")) return null;
  return (
    <section className="record-section" aria-label={w.liveFlow}>
      <h2>{w.liveFlow}</h2>
      {connection === "retrying" && <p className="muted" role="status">{w.liveRetrying}</p>}
      {connection === "closed" && <div>
        <p className="muted" role="status">{w.liveClosed}</p>
        <Button label="再接続" variant="secondary" size="sm" onClick={() => {
          setConnection("opening");
          setAttempt((n) => n + 1);
        }} />
      </div>}
      {[...turns].map(([agent, turn]) => <LiveTurnView key={turn.id} agent={agent} turn={turn} />)}
    </section>
  );
}

function LiveTurnView({ agent, turn }: { agent: AgentId; turn: LiveTurn }) {
  const calls = new Map<string, string>();
  for (const { activity } of turn.blocks) {
    if (activity.kind === "tool_call") calls.set(activity.call_id, activity.name);
  }
  return (
    <div className="record-live-turn">
      <div className="record-day-head">
        <h3>{agent === "main" ? words.main : agent}</h3>
        <span>{turn.ended ? w.liveEnded : w.liveRunning}</span>
        {turn.ended && <a href={hashOf({ place: "log", page: { kind: "turn", id: turn.id } })}>{w.liveDetail}</a>}
      </div>
      <ol className="flow">
        {turn.blocks.map(({ id, activity }) => {
          if (activity.kind !== "tool_result") return <FlowLine key={id} item={activity} />;
          const name = calls.get(activity.call_id);
          const label = activity.is_error ? w.liveErrorResult : w.liveResult;
          return (
            <li className="flow-block" key={id}>
              <Collapsible defaultIsOpen={false} chevronPosition="start" trigger={<span className="flow-label">{name === undefined ? label : `${name} ・ ${label}`}</span>}>
                <CodeBlock code={activity.output} maxHeight={220} width="100%" isWrapped size="sm" hasLanguageLabel={false} />
              </Collapsible>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

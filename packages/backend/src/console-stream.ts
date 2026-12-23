import type { ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { Writable } from "node:stream";

import {
  CONSOLE_PARTIAL_BLOCKS, CONSOLE_RECENT_MESSAGES, CONSOLE_RECENT_TURNS, type AgentStatus, type ConsoleEventData, type ConsoleMessage,
  type ConsolePartial, type ConsoleSnapshot, type PartialsRequest, type RecordActivity, type SubAgent,
} from "@penelope/contract";

import type { AccessRequests } from "./access.ts";
import type { ActivityRecord } from "./record.ts";

const BLOCK_BYTES = 256 * 1024;
const AGENT_BYTES = 1024 * 1024;
const PENDING_BYTES = 4 * 1024 * 1024;

type View = {
  db: DatabaseSync;
  record: ActivityRecord;
  access?: AccessRequests;
  name: () => string;
  status: () => AgentStatus;
  agents: () => SubAgent[];
};

type OpenTurn = {
  id: string;
  bytes: number;
  // null marks a closed or discarded block: late deltas cannot reopen it.
  blocks: Map<number, { part: ConsolePartial; bytes: number } | null>;
};

export function consoleWriter(output: Writable) {
  let pending = 0;
  return (frame: string) => {
    if (output.destroyed) return;
    const bytes = Buffer.byteLength(frame);
    pending += bytes;
    if (pending > PENDING_BYTES) {
      output.destroy();
      return;
    }
    output.write(frame, () => { pending -= bytes; });
  };
}

function frame<K extends keyof ConsoleEventData>(event: K, data: ConsoleEventData[K]): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export class ConsoleStream {
  private readonly view: View;
  private readonly clients = new Set<(frame: string) => void>();
  private readonly turns = new Map<string, OpenTurn>();
  private agents: Set<string>;

  constructor(view: View) {
    this.view = view;
    this.agents = new Set(["main", ...view.agents().map(a => a.agent)]);
    for (const item of view.record.live().activities) this.activity(item);
  }

  connect(response: ServerResponse): void {
    const snapshot = this.snapshot();
    response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store, no-transform" });
    response.write(frame("snapshot", snapshot));
    const send = consoleWriter(response);
    this.clients.add(send);
    let ticks = 0;
    const timer = setInterval(() => {
      try {
        send(":\n\n");
        if (++ticks % 4 === 0) send(frame("status", this.view.status()));
      } catch {
        response.destroy();
      }
    }, 15_000);
    response.once("close", () => {
      clearInterval(timer);
      this.clients.delete(send);
    });
  }

  private emit<K extends keyof ConsoleEventData>(event: K, data: ConsoleEventData[K]): void {
    if (!this.clients.size) return;
    const encoded = frame(event, data);
    for (const send of this.clients) send(encoded);
  }

  statusChanged(): void {
    if (this.clients.size) this.emit("status", this.view.status());
  }

  approvalsChanged(): void {
    if (this.clients.size && this.view.access) this.emit("approvals", { items: this.view.access.approvals() });
  }

  agentsChanged(): void {
    const agents = this.view.agents();
    this.agents = new Set(["main", ...agents.map(a => a.agent)]);
    for (const name of this.turns.keys()) if (!this.agents.has(name)) this.turns.delete(name);
    this.emit("agents", agents);
  }

  message(message: ConsoleMessage): void {
    this.emit("message", message);
  }

  activity(item: RecordActivity): void {
    const { agent, activity } = item;
    if (!this.agents.has(agent)) return;
    const turn = this.turns.get(agent);
    if (activity.kind === "turn_start") {
      this.turns.set(agent, { id: activity.turn_id, blocks: new Map(), bytes: 0 });
    } else if (turn?.id === activity.turn_id) {
      if (activity.kind === "turn_end") this.turns.delete(agent);
      if ((activity.kind === "thinking" || activity.kind === "message") && activity.block !== undefined && activity.block < CONSOLE_PARTIAL_BLOCKS) {
        turn.bytes -= turn.blocks.get(activity.block)?.bytes ?? 0;
        turn.blocks.set(activity.block, null);
      }
    }
    this.emit("activity", item);
    if (agent === "main" && (activity.kind === "turn_start" || activity.kind === "turn_end")) this.statusChanged();
  }

  turnClosed(agent: string, turn_id: string, seqs: readonly number[] = []): void {
    if (this.turns.get(agent)?.id === turn_id) this.turns.delete(agent);
    if (!this.clients.size || !this.agents.has(agent)) return;
    const rows = this.view.db.prepare(`
      SELECT e.seq FROM json_each(?) s JOIN events e ON e.seq = s.value
      WHERE e.source = 'console' ORDER BY s.key
    `).all(JSON.stringify(seqs)) as { seq: number }[];
    this.emit("turn_closed", { agent, turn_id, console_seqs: rows.map(row => row.seq) });
    if (agent === "main") this.statusChanged();
  }

  partials({ agent, parts }: PartialsRequest): void {
    const turn = this.turns.get(agent);
    if (!turn) return;
    for (const part of parts) {
      const { turn_id, block, n, text, kind } = part;
      if (turn.id !== turn_id) continue;
      const previous = turn.blocks.get(block);
      if (previous === null) continue;
      const added = Buffer.byteLength(text);
      const bytes = (previous?.bytes ?? 0) + added;
      if (n !== (previous ? previous.part.n + 1 : 0) || (previous && previous.part.kind !== kind)
          || bytes > BLOCK_BYTES || turn.bytes + added > AGENT_BYTES) {
        turn.bytes -= previous?.bytes ?? 0;
        turn.blocks.set(block, null);
        this.emit("partial_discard", { agent, turn_id, block });
        continue;
      }
      turn.bytes += added;
      turn.blocks.set(block, { part: { agent, ...part, turn_id: turn.id, text: (previous?.part.text ?? "") + text }, bytes });
      this.emit("partial", { agent, ...part });
    }
  }

  private snapshot(): ConsoleSnapshot {
    const { db, record, name, status, agents, access } = this.view;
    access?.expire();
    const partials: ConsolePartial[] = [];
    for (const turn of this.turns.values()) {
      for (const block of turn.blocks.values()) if (block) partials.push(block.part);
    }
    const lastTurns = db.prepare(`
      SELECT turn_id FROM turns WHERE agent = ? AND (ended_at IS NOT NULL OR result IS NOT NULL)
      ORDER BY at DESC, rowid DESC LIMIT ?
    `);
    const recent = [...this.agents].flatMap(agent => {
      const rows = lastTurns.all(agent, CONSOLE_RECENT_TURNS) as { turn_id: string }[];
      return rows.reverse().map(({ turn_id }) => {
        const { turn, flow } = record.turn(turn_id);
        return { agent, turn, flow };
      });
    }).sort((a, b) => a.turn.at.localeCompare(b.turn.at));
    const messages = db.prepare(`
      SELECT e.seq, e.occurred_at AS at, json_extract(e.payload, '$.text') AS text,
        (SELECT t.turn_id FROM turns t, json_each(t.triggers) trigger
         WHERE t.agent = 'main' AND json_extract(trigger.value, '$.seq') = e.seq
         ORDER BY t.at DESC, t.rowid DESC LIMIT 1) AS turn_id
      FROM events e WHERE e.source = 'console' ORDER BY e.seq DESC LIMIT ?
    `).all(CONSOLE_RECENT_MESSAGES) as ConsoleMessage[];
    const live = record.live().activities.filter(item => this.agents.has(item.agent));
    return { name: name(), agents: agents(), status: status(), live, partials, recent, messages: messages.reverse(), approvals: access?.approvals() ?? null };
  }
}

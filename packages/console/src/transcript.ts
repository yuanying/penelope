import {
  CONSOLE_RECENT_MESSAGES, CONSOLE_RECENT_TURNS, type Activity, type ConsoleEvent, type ConsoleMessage,
  type ConsolePartial, type ConsoleSnapshot, type RecordActivity, type RecordFlowItem,
} from "@penelope/contract";

type FlowRow = { at: string; text: string } & (
  | { kind: "thinking" | "message" | "call" }
  | { kind: "result" | "error"; preview: string[] }
);

export type Row =
  | FlowRow
  | { kind: "turn"; at: string; text: string }
  | { kind: "owner"; at: string; text: string; trigger: string | null }
  | { kind: "draft"; content: ConsolePartial["kind"]; text: string };

type Turn = {
  id: string;
  at: string;
  flow: FlowRow[];
  drafts?: Map<number, ConsolePartial | null>;
};

function block(item: RecordFlowItem | Exclude<Activity, { kind: "turn_start" | "turn_end" | "house_reply" }>): FlowRow {
  const { kind, at } = item;
  switch (kind) {
    case "thinking":
    case "message": return { kind, at, text: item.text };
    case "tool_call": return { kind: "call", at, text: `${item.name} ${JSON.stringify(item.arguments)}` };
    case "tool_result": {
      const output = "output" in item ? item.output : "";
      const lines = "lines" in item ? item.lines : output === "" ? 0 : output.split("\n").length;
      const bytes = "bytes" in item ? item.bytes : Buffer.byteLength(output);
      return {
        kind: item.is_error ? "error" : "result", at, text: `${lines} 行 · ${bytes} B`,
        preview: output ? output.split("\n", 3) : [],
      };
    }
  }
}

export class Transcript {
  readonly name: string;
  status: ConsoleSnapshot["status"];
  agents: string[];
  private readonly turns = new Map<string, Turn[]>();
  private readonly messages: ConsoleMessage[];

  constructor(snapshot: ConsoleSnapshot) {
    this.name = snapshot.name;
    this.status = snapshot.status;
    this.agents = ["main", ...snapshot.agents.map(a => a.agent)];
    this.messages = snapshot.messages.slice();
    for (const { agent, turn, flow } of snapshot.recent) {
      this.append(agent, { id: turn.id, at: turn.at, flow: flow.map(block) });
    }
    for (const item of snapshot.live) this.activity(item);
    for (const part of snapshot.partials) this.find(part)?.drafts?.set(part.block, part);
  }

  receive({ event, data }: Exclude<ConsoleEvent, { event: "snapshot" }>): void {
    switch (event) {
      case "status": this.status = data; break;
      case "agents":
        this.agents = ["main", ...data.map(a => a.agent)];
        for (const name of this.turns.keys()) if (!this.agents.includes(name)) this.turns.delete(name);
        break;
      case "activity": this.activity(data); break;
      case "partial_discard": this.find(data)?.drafts?.set(data.block, null); break;
      case "partial": {
        const drafts = this.find(data)?.drafts;
        if (!drafts) break;
        const prev = drafts.get(data.block);
        if (prev === null || data.n !== (prev ? prev.n + 1 : 0) || (prev && data.kind !== prev.kind)) {
          drafts.set(data.block, null);
        } else {
          drafts.set(data.block, { ...data, text: (prev?.text ?? "") + data.text });
        }
        break;
      }
      case "message":
        this.messages.push(data);
        if (this.messages.length > CONSOLE_RECENT_MESSAGES) this.messages.shift();
        break;
      case "turn_closed": {
        const turn = this.find(data);
        if (turn) this.finish(data.agent, turn);
        if (data.agent === "main") {
          const seqs = new Set(data.console_seqs);
          for (const [i, message] of this.messages.entries()) {
            if (seqs.has(message.seq)) this.messages[i] = { ...message, turn_id: data.turn_id };
          }
        }
        break;
      }
    }
  }

  private find({ agent, turn_id }: { agent: string; turn_id: string }): Turn | undefined {
    return this.turns.get(agent)?.find(turn => turn.id === turn_id);
  }

  private append(agent: string, turn: Turn): void {
    const turns = this.turns.get(agent) ?? [];
    turns.push(turn);
    this.turns.set(agent, turns);
  }

  private finish(agent: string, turn: Turn): void {
    delete turn.drafts;
    const turns = this.turns.get(agent)!;
    const finished = turns.filter(item => !item.drafts);
    if (finished.length > CONSOLE_RECENT_TURNS) turns.splice(turns.indexOf(finished[0]!), 1);
  }

  private activity(item: RecordActivity): void {
    const { agent, activity } = item;
    const { turn_id, at, kind } = activity;
    let turn = this.find({ agent, turn_id });
    if (kind === "turn_start") {
      for (const previous of this.turns.get(agent)?.slice() ?? []) {
        if (previous.drafts && previous !== turn) this.finish(agent, previous);
      }
    }
    if (!turn) {
      turn = { id: turn_id, at, flow: [], drafts: new Map() };
      this.append(agent, turn);
    }
    if (kind === "turn_end") this.finish(agent, turn);
    if (kind === "turn_start" || kind === "turn_end" || kind === "house_reply") return;
    if ((kind === "thinking" || kind === "message") && activity.block !== undefined) {
      turn.drafts?.set(activity.block, null);
    }
    turn.flow.push(block(activity));
  }

  rows(agent: string): Row[] {
    const turns = this.turns.get(agent) ?? [];
    const words = agent === "main" ? this.messages : [];
    const independent = words.filter(m => !turns.some(turn => turn.id === m.turn_id));
    const rows: Row[] = [];
    function owner(message: ConsoleMessage): Row {
      return { kind: "owner", text: message.text, at: message.at, trigger: message.turn_id };
    }
    function insertWordsBefore(at: string) {
      while (independent.length && Date.parse(independent[0]!.at) < Date.parse(at)) rows.push(owner(independent.shift()!));
    }
    for (const turn of turns) {
      insertWordsBefore(turn.at);
      rows.push({ kind: "turn", at: turn.at, text: turn.id });
      for (const word of words) if (word.turn_id === turn.id) rows.push(owner(word));
      for (const row of turn.flow) {
        insertWordsBefore(row.at);
        rows.push(row);
      }
    }
    rows.push(...independent.map(owner));
    for (const turn of turns) {
      for (const draft of turn.drafts?.values() ?? []) {
        if (draft) rows.push({ kind: "draft", content: draft.kind, text: draft.text });
      }
    }
    return rows;
  }
}

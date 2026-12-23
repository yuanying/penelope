import type { DatabaseSync } from "node:sqlite";

import type { Activity, AgentActivity, AgentId, AgentState, RecordActivity } from "@penelope/contract";

type TurnBoundary = { row: number; turn_id: string; kind: "turn_start" | "turn_end"; at: string };

export class Conversation {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  activities(agent: AgentId, activities: readonly Activity[]): RecordActivity[] {
    const insert = this.db.prepare("INSERT INTO activities (agent, turn_id, kind, at, body) VALUES (?, ?, ?, ?, ?)");
    return activities.map(activity => {
      const { lastInsertRowid } = insert.run(agent, activity.turn_id, activity.kind, activity.at, JSON.stringify(activity));
      return { agent, activity, id: Number(lastInsertRowid) };
    });
  }

  /**
   * Whether the agent is in a turn, and since when: its last turn_start
   * (thinking) or turn_end (waiting) in the record, at that block's time.
   * Waiting, with no time, when it has had no turn.
   */
  stateOf(agent: AgentId): { state: AgentState; since?: string } {
    const turn = this.lastTurnBoundary(agent);
    if (turn === undefined) return { state: "waiting" };
    return { state: turn.kind === "turn_start" ? "thinking" : "waiting", since: turn.at };
  }

  activityOfMain(): AgentActivity {
    const turn = this.lastTurnBoundary("main");
    if (turn?.kind !== "turn_start") return "idle";
    const openTool = this.db.prepare(`
      SELECT 1 FROM activities
      WHERE turn_id = ? AND row > ? AND agent = 'main' AND kind IN ('tool_call', 'tool_result')
      GROUP BY json_extract(body, '$.call_id')
      HAVING max(kind = 'tool_result') = 0
      LIMIT 1
    `).get(turn.turn_id, turn.row);
    return openTool ? "tool" : "thinking";
  }

  private lastTurnBoundary(agent: AgentId): TurnBoundary | undefined {
    return this.db
      .prepare("SELECT row, turn_id, kind, at FROM activities WHERE agent = ? AND kind IN ('turn_start', 'turn_end') ORDER BY row DESC LIMIT 1")
      .get(agent) as TurnBoundary | undefined;
  }
}

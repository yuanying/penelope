import { randomUUID } from "node:crypto";

import type { HouseApprovalAnswer, HouseApprovalChoice, HouseApprovalRequest } from "@penelope/contract";

export const approvalScenes = ["calendar", "failure", "mail", "expired", "conflict"] as const;
export type ApprovalScene = typeof approvalScenes[number];

const day = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

function request(scene: ApprovalScene, now: number): HouseApprovalRequest {
  const mail = scene === "mail";
  const expires = now + (scene === "expired" ? -60_000 : scene === "calendar" ? day : scene === "failure" ? 2 * day : 3 * day);
  const date = new Intl.DateTimeFormat("ja-JP", { dateStyle: "long" }).format(now + (scene === "calendar" ? 4 : 5) * day);
  const title = { calendar: "星を見る会", failure: "読書会", mail: "週末のお知らせ", expired: "温室の見学", conflict: "朝の散歩" }[scene];
  const time = date + (scene === "calendar" ? " 19:00〜20:30" : " 10:00〜11:00");
  return {
    id: randomUUID(), requested_at: iso(expires - 7 * day), expires_at: iso(expires),
    source: { kind: "house-tool", name: mail ? "Gmail" : "Google Calendar", asker: "Google" },
    title, summary: mail ? "受信トレイのメール 3 通" : time,
    question: mail ? "選んだメールをゴミ箱に移動しますか？" : "予定を作成し、招待メールを送信しますか？",
    fields: mail ? [{ label: "対象", value: "週末のお知らせ 1〜3 号" }] :
      [{ label: "予定日時", value: time }, { label: "招待先", value: "lee@example.com" }],
    effect: mail ? "3 通をまとめてゴミ箱に移します。" : "カレンダーに予定が加わり、招待先にメールが届きます。",
    choices: mail ? ["once", "deny"] : ["once", "always", "deny"],
    always: mail ? { unavailable: "メールを移動するたびに確認が必要です。" }
      : { scope: "同じ中継で予定を作れるほかの住人にも、別の招待先にも適用します。" },
  };
}

export function approvalRelay(now: () => number): typeof fetch {
  const requests = new Map<string, { scene: ApprovalScene; expires: string; answer?: HouseApprovalAnswer }>();
  return async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/tools/call")) {
      const { scene } = JSON.parse(String(init?.body)).arguments as { scene: ApprovalScene };
      const item = request(scene, now());
      requests.set(item.id, { scene, expires: item.expires_at });
      return Response.json(item, { status: 202 });
    }
    const [, id, action] = /\/approvals\/([^/]+)(?:\/(answer|ack))?$/.exec(path) ?? [];
    const row = id && requests.get(id);
    if (!row) return new Response(null, { status: 404 });
    if (action === "ack") return new Response(null, { status: 204 });
    if (action === "answer") {
      if (row.answer || Date.parse(row.expires) <= now()) return new Response(null, { status: 409 });
      const { choice } = JSON.parse(String(init?.body)) as { choice: HouseApprovalChoice };
      row.answer = { choice: row.scene === "conflict" ? "deny" : choice, answered_at: iso(now()) };
      return row.scene === "conflict" ? new Response(null, { status: 409 }) : Response.json(row.answer, { status: 202 });
    }
    if (!row.answer) return Response.json(Date.parse(row.expires) > now() ? { id, status: "pending" } :
      { id, status: "expired", finished_at: row.expires });
    const done = { id, ...row.answer, finished_at: row.answer.answered_at };
    if (row.answer.choice === "deny") return Response.json({ ...done, status: "denied" });
    return Response.json(row.scene === "failure" ? { ...done, status: "failed", reason: "カレンダーへの書き込み権限がありません。" }
      : { ...done, status: "succeeded", result: { content: [] } });
  };
}

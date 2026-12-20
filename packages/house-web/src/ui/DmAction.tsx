import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Button } from "@astryxdesign/core/Button";
import { useLayoutEffect, useState } from "react";

import type { HouseDirectAvailability } from "@penelope/contract";

import { Refused } from "../model/api.ts";
import type { ResidenceAction } from "../model/dm.ts";
import type { Residence } from "./useResidence.ts";
import { spaced } from "./words.ts";

const labels = { join: "家に戻す", leave: "家から離す", stop: "停止", resume: "再開する" };
const questions = { join: "家に戻しますか？", leave: "家から離しますか？", stop: "停止しますか？", resume: "再開しますか？" };
const waiting = { join: "家に戻しています", leave: "家から離しています", stop: "停止を依頼中", resume: "再開を依頼中" };

function confirmation(action: ResidenceAction, contact: HouseDirectAvailability, room: string | undefined) {
  switch (action) {
    case "leave": {
      const exit = room ? `${room}を出ます。退室はほかの住人にも見えます。` : contact.outing ? "同行を終了します。" : "";
      return { verb: "家から離す", description: exit + "間取りから消え、部屋に入れなくなります。DM は続けられます。服やたんすは残ります。" };
    }
    case "join": return { verb: "家に戻す", description: "「出かけている」に戻り、ほかの住人にも見えるようになります。自動で部屋には入らず、DM も公開されません。" };
    case "stop": {
      const busy = contact.activity && contact.activity !== "idle";
      return { verb: "停止する", description: (busy ? "いま作業中です。" : "") +
        "走っている作業（サブエージェントを含む）は中断します。" +
        "DM を送れなくなります。すでに届いている未処理分も、停止中に届く Slack なども破棄され、再開しても戻りません。DM の履歴は残ります。" };
    }
    case "resume": return { verb: "再開する", description: "家を離れたまま、DM と新しい通知を受け取れるようになります。中断した作業は自動で続きません。" };
  }
}

function problem(error: unknown) {
  if (error instanceof Refused) {
    switch (error.code) {
      case "pause-status-unavailable": return "状態を確認できません。接続を待ってください。";
      case "agent-falling-asleep": return "記憶を整理している間は停止できません。";
      case "agent-resident": return "家に住んでいる間は停止できません。";
      case "agent-paused": return "停止中か、停止依頼の期限が過ぎるまでは家に戻せません。";
    }
  }
  return "変更を確認できません。現在の状態を確かめてください。";
}

export function DmActions({ name, contact, online, room, onCover, residence }: {
  name: string;
  contact: HouseDirectAvailability;
  online: boolean;
  room: string | undefined;
  onCover: (open: boolean) => void;
  residence: Residence;
}) {
  const [choice, setChoice] = useState<ResidenceAction>();
  const [failure, setFailure] = useState<string>();
  const request = residence.requests.get(contact.agent_id);
  const accepted = request?.accepted;
  const sending = request?.sending ?? (accepted ? accepted.paused ? "stop" : "resume" : undefined);
  const home = contact.resident;
  const stopped = contact.paused;
  const stale = !online || (!home && (!contact.connected || contact.send !== "ready"));
  const reason = sending ? waiting[sending] : stale ? "状態を確認できません"
    : !stopped && !home && request?.returnAfter ? `停止依頼の期限（${new Date(request.returnAfter).toLocaleTimeString("ja-JP")}）までは家に戻せません`
    : undefined;
  const blocked = (action: ResidenceAction) => stale || !!sending || (action === "join" && !!request?.returnAfter);
  const choices: ResidenceAction[] = home ? ["leave"] : stopped ? ["resume"] : ["stop", "join"];
  const confirming = choice && choices.includes(choice) && !blocked(choice) ? choice : undefined;
  useLayoutEffect(() => {
    if (!confirming) {
      setChoice(undefined);
      return;
    }
    onCover(true);
    return () => onCover(false);
  }, [confirming, onCover]);

  const submit = async () => {
    if (!confirming) return;
    // Close the confirmation *before* sending. There is no cancel after commit.
    setChoice(undefined);
    try {
      await residence.change(contact.agent_id, confirming);
    } catch (error) {
      setFailure(problem(error));
    }
  };
  const copy = confirming && confirmation(confirming, contact, room);
  const target = spaced(name);
  return <>
    {choices.map((action) => <Button key={action} label={labels[action]} variant={stopped ? "primary" : "secondary"}
      size="md" isDisabled={blocked(action)} onClick={() => { setFailure(undefined); setChoice(action); }} />)}
    {reason && <span role="status" className="resident-state">{reason}</span>}
    {request?.unconfirmed && <span role="status" className="resident-state">{request.unconfirmed === "stop" ? "停止" : "再開"}したか確認できませんでした。</span>}
    {failure && <span role="alert" className="resident-state">{failure}</span>}
    {copy && confirming && <AlertDialog isOpen onOpenChange={(open) => { if (!open) setChoice(undefined); }}
      title={`${target}を${questions[confirming]}`}
      description={copy.description} cancelLabel="キャンセル" actionLabel={`${target}を${copy.verb}`}
      actionVariant={confirming === "stop" ? "destructive" : "primary"} onAction={() => void submit()} />}
  </>;
}

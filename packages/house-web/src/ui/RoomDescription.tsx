import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { useState } from "react";

import type { HousePersonView } from "@penelope/contract";

import type { Session } from "../model/session.ts";

type Room = HousePersonView["rooms"][number];
type Reset = Session["resetDescription"];

export function RoomDescription({ room, onReset }: { room: Room; onReset?: Reset }) {
  const edit = room.description_edit;
  return (
    <div className="room-description">
      <bdi className="description-text">{room.description}</bdi>
      {edit && <span className="description-author" translate="no"><bdi>{edit.author.name}</bdi>が記入</span>}
      {onReset && room.can_reset_description && <ResetDescription key={`${room.id}:${edit?.written_at}`} room={room} onReset={onReset} />}
    </div>
  );
}

function ResetDescription({ room, onReset }: { room: Room; onReset: Reset }) {
  const [state, setState] = useState<"idle" | "confirming" | "sending" | "failed">("idle");
  async function reset() {
    setState("sending");
    try {
      await onReset(room.id);
      setState("idle");
    } catch {
      setState("failed");
    }
  }
  return (
    <>
      <button type="button" className="description-reset" disabled={state === "sending"} onClick={() => setState("confirming")}>
        設定の説明に戻す
      </button>
      {state === "confirming" && <AlertDialog isOpen className="description-confirm" onOpenChange={open => { if (!open) setState("idle"); }}
        title={`「${room.name}」を設定の説明に戻しますか？`}
        description={`今の説明「${room.description}」は消え、元に戻せません。`}
        cancelLabel="キャンセル" actionLabel="戻す" actionVariant="destructive" onAction={reset} />}
      {state === "failed" && <span role="alert">設定の説明に戻せませんでした。</span>}
    </>
  );
}

import { Button } from "@astryxdesign/core/Button";
import { useState } from "react";

import type { HousePersonView } from "@penelope/contract";

import type { Session } from "../model/session.ts";

type Room = HousePersonView["rooms"][number];

export function RoomDescription({ room }: { room: Room }) {
  const author = room.description_edit?.author;
  return (
    <p className="room-description">
      <bdi className="description-text">{room.description}</bdi>
      {author && <span className="description-author" translate="no"><bdi title={author.name}>{author.name}</bdi>が記入</span>}
    </p>
  );
}

export function RoomDetails({ room, onReset }: { room: Room; onReset: Session["resetDescription"] }) {
  const [state, setState] = useState<"idle" | "sending" | "failed">("idle");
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
    <div className="room-details">
      <RoomDescription room={room} />
      {room.can_reset_description && <Button label="設定の説明に戻す" variant="ghost" size="sm" isDisabled={state === "sending"} onClick={reset} />}
      {state === "failed" && <p role="alert">設定の説明に戻せませんでした。</p>}
    </div>
  );
}

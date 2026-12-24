import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { DropdownMenu } from "@astryxdesign/core/DropdownMenu";
import { useState } from "react";

import { HOUSE_ERRORS, type HouseRoom } from "@penelope/contract";

import { Refused } from "../model/api.ts";
import { words } from "./words.ts";

type Move = { kind: "idle" | "sending" } | { kind: "confirming"; room: HouseRoom } | { kind: "error"; message: string };

export function MoveControl({ name, rooms, online, request }: {
  name: string;
  rooms: HouseRoom[];
  online: boolean;
  request: (room: string) => Promise<void>;
}) {
  const [move, setMove] = useState<Move>({ kind: "idle" });
  const selected = move.kind === "confirming" ? move.room : undefined;
  if (selected && (!online || !rooms.some(({ id }) => id === selected.id))) setMove({ kind: "idle" });

  const confirm = async () => {
    if (!selected || !online) return;
    setMove({ kind: "sending" });
    try {
      await request(selected.id);
      setMove({ kind: "idle" });
    } catch (error) {
      const code = error instanceof Refused ? error.code : undefined;
      const message = code === HOUSE_ERRORS.roomFull ? words.enterFull(selected.name)
        : code === HOUSE_ERRORS.roomAccessDenied ? words.moveDenied(name, selected.name)
        : words.moveUnconfirmed(name);
      setMove({ kind: "error", message });
    }
  };

  return (
    <div className="profile-control">
      <DropdownMenu
        button={{ label: words.moveToRoom, variant: "secondary", size: "lg", isDisabled: !online || !rooms.length, isLoading: move.kind === "sending" }}
        onOpenChange={(open) => { if (open) setMove({ kind: "idle" }); }}
        items={rooms.map((room) => ({ id: room.id, label: room.name, onClick: () => setMove({ kind: "confirming", room }) }))}
      />
      <p role="status">{move.kind === "error" ? move.message : null}</p>
      {selected && <AlertDialog isOpen
        onOpenChange={(open) => { if (!open) setMove({ kind: "idle" }); }}
        title={words.confirmMove(name, selected.name)}
        description={words.confirmMoveBody(name)}
        cancelLabel={words.cancelMove}
        actionLabel={words.move}
        actionVariant="primary"
        onAction={() => void confirm()}
      />}
    </div>
  );
}

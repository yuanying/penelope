import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { DropdownMenu } from "@astryxdesign/core/DropdownMenu";
import { useState } from "react";

import { HOUSE_ERRORS, type HousePersonView, type HouseRoom } from "@penelope/contract";

import { Refused } from "../model/api.ts";
import { isFull } from "../model/session.ts";
import { words } from "./words.ts";

type Move = { kind: "idle" | "sending" } | { kind: "confirming"; room: HouseRoom } | { kind: "notice"; message: string };

export function MoveControl({ name, rooms, currentRoom, online, request }: {
  name: string;
  rooms: HousePersonView["rooms"];
  currentRoom: string | undefined;
  online: boolean;
  request: (room: string) => Promise<void>;
}) {
  const [move, setMove] = useState<Move>({ kind: "idle" });
  const selected = move.kind === "confirming" ? move.room : undefined;
  const destinations = rooms.filter(({ id }) => id !== currentRoom);
  if (selected && !destinations.some(({ id }) => id === selected.id)) {
    const message = currentRoom === selected.id ? words.alreadyInRoom(name, selected.name) : words.moveUnavailable(selected.name);
    setMove({ kind: "notice", message });
  } else if (selected && !online) setMove({ kind: "idle" });

  const confirm = async () => {
    if (!selected || !online) return;
    setMove({ kind: "sending" });
    try {
      await request(selected.id);
      setMove({ kind: "idle" });
    } catch (error) {
      const refused = error instanceof Refused && error.status >= 400 && error.status < 500;
      const message = !refused ? words.moveUnconfirmed(name)
        : error.code === HOUSE_ERRORS.roomFull ? words.enterFull(selected.name)
        : error.code === HOUSE_ERRORS.roomAccessDenied ? words.moveDenied(name, selected.name)
        : words.moveRefused(name);
      setMove({ kind: "notice", message });
    }
  };

  return (
    <div className="profile-control">
      <DropdownMenu
        button={{ label: words.moveToRoom, variant: "secondary", size: "lg", isDisabled: !online || !destinations.length, isLoading: move.kind === "sending" }}
        onOpenChange={(open) => { if (open) setMove({ kind: "idle" }); }}
        items={destinations.map((room) => isFull(room)
          ? { id: room.id, label: words.fullRoom(room.name), isDisabled: true }
          : { id: room.id, label: room.name, onClick: () => setMove({ kind: "confirming", room }) })}
      />
      <p role="status">{move.kind === "notice" ? move.message : null}</p>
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

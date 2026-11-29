import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { type MouseEvent, useEffect, useLayoutEffect, useRef } from "react";

import { isAsleep, ResidentAvatar, ResidentDetails, ResidentLinks, type Shown, StateLine } from "./residents.tsx";
import { activityLabel, words } from "./words.ts";

type Props = {
  resident: Shown;
  room?: string | undefined;
  wide: boolean;
  self: boolean;
  directUnread?: number | undefined;
  onDirect?: ((event: MouseEvent<HTMLAnchorElement>, agent: string) => void) | undefined;
  onClose: () => void;
};

export function Profile({ resident, room, wide, self, directUnread, onDirect, onClose }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    dialog.current?.showModal();
    heading.current?.focus();
  }, [resident.id, wide]);
  useEffect(() => {
    if (!wide) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector('dialog[open], [aria-modal="true"]')) {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [wide, onClose]);

  const asleep = isAsleep(resident);
  const expression = resident.kind === "agent" ? (asleep ? "sleepy" : resident.expression) : undefined;
  const status = resident.kind === "agent" ? resident.status : undefined;
  const activity = status?.sleep.state === "awake" ? activityLabel(status.activity) : undefined;
  const label = words.profile(resident.name);
  const content = (
    <>
      <header className="profile-head">
        <IconButton icon={<Icon icon="close" />} label={words.closeProfile} variant="ghost" size="lg" onClick={onClose} />
      </header>
      <div className="profile-body">
        <div className="profile-portrait" aria-hidden><ResidentAvatar resident={resident} size={96} expression={expression} plain /></div>
        <h2 ref={heading} tabIndex={-1} translate="no">{resident.name}</h2>
        {resident.kind === "person" || status != null || ("connected" in resident && resident.connected === false) ? (
          <StateLine resident={resident} self={self} separateActivity />
        ) : null}
        {resident.kind === "agent" ? (
          <>
            {activity ? <p className="profile-activity">{activity}</p> : null}
            <ResidentDetails resident={resident} />
            <p className="profile-location">{room === undefined ? words.away : words.inRoom(room)}</p>
            <ResidentLinks resident={resident} profile onDirect={onDirect} directUnread={directUnread} />
          </>
        ) : null}
      </div>
    </>
  );
  return wide ? <aside className="profile" aria-label={label}>{content}</aside> : (
    <dialog
      className="profile profile-drawer"
      ref={dialog}
      aria-label={label}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
    >
      {content}
    </dialog>
  );
}

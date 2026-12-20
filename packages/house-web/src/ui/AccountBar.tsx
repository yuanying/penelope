import type { ReactNode } from "react";
import type { HousePersonView } from "@penelope/contract";

import { MoonIcon } from "./icons.tsx";
import { ResidentAvatar } from "./residents.tsx";
import { words } from "./words.ts";

export function AccountBar({ you, open, onProfile, children }: {
  you: HousePersonView["you"];
  open: boolean;
  onProfile: (face: HTMLButtonElement) => void;
  children: ReactNode;
}) {
  const { sleep, note } = you.person_status;
  const asleep = sleep?.state === "asleep";
  const status = asleep ? words.asleep : note?.text ?? (sleep ? words.awake : words.writeStatusNote);
  const label = words.account(you.name);
  return <nav className="desk-entries" aria-label="自分のメニュー">
    <button type="button" className="plan-me" aria-label={label} aria-expanded={open}
      title={label + " · " + status} onClick={(event) => onProfile(event.currentTarget)}>
      <ResidentAvatar resident={you} size={32} />
      <span className="account-caption">
        <b translate="no">{you.name}</b>
        <span dir="auto">{asleep && <MoonIcon width={13} height={13} />}{status}</span>
      </span>
    </button>
    {children}
  </nav>;
}

import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { useLayerDismissal } from "@astryxdesign/core/Layer";
import { type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { HouseDirectAvailability } from "@penelope/contract";

import { Devices, type DeviceApi } from "./Devices.tsx";
import { PersonProfileStatus, type PersonProfileStatusProps, type PersonStatusEditor } from "./PersonProfileStatus.tsx";
import { isAsleep, ResidentAvatar, ResidentDetails, ResidentLinks, type Shown, StateLine } from "./residents.tsx";
import { activityLabel, words } from "./words.ts";

type Props = {
  resident: Shown;
  room?: string | undefined;
  wide: boolean;
  phone: boolean;
  self: boolean;
  account?: { devices: DeviceApi | undefined; logout: () => void } | undefined;
  footer?: ReactNode;
  location?: ReactNode;
  move?: ReactNode;
  sleepControl?: ReactNode;
  approvals?: ReactNode;
  personStatus?: PersonProfileStatusProps | undefined;
  direct?: HouseDirectAvailability | undefined;
  directUnread?: number | undefined;
  onDirect?: ((event: MouseEvent<HTMLAnchorElement>, agent: string) => void) | undefined;
  onStock?: (() => void) | undefined;
  onClose: () => void;
};

export function Profile({ resident, room, wide, phone, self, account, footer, location, move, sleepControl, approvals, personStatus, direct, directUnread, onDirect, onStock, onClose }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const side = useRef<HTMLElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const editor = useRef<PersonStatusEditor>(null);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const { shouldDismissOnCloseRequest } = useLayerDismissal({
    isActive: !wide && !devicesOpen,
    getContainer: () => dialog.current,
    onDismiss: onClose,
  });
  useLayoutEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    heading.current?.focus();
  }, [resident.id, wide]);
  useEffect(() => {
    if (!wide) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const focused = document.activeElement;
      if (focused !== document.body && !side.current?.contains(focused)) return;
      if (document.querySelector('dialog[open], [aria-modal="true"]:not(dialog)')) return;
      event.preventDefault();
      if (!editor.current?.dismissEdit()) onClose();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [wide, onClose]);

  const asleep = direct?.sleep ? direct.sleep.state !== "awake" : isAsleep(resident);
  const expression = resident.kind === "agent" ? (asleep ? "sleepy" : resident.expression) : undefined;
  const status = resident.kind === "agent" ? resident.status : undefined;
  const outfit = resident.kind === "agent" ? resident.outfit : undefined;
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
        {direct?.paused ? <p className="resident-state">{words.stopped}</p> :
          resident.kind === "person" || status != null || ("connected" in resident && resident.connected === false) || direct ? (
          <div aria-live="polite">
            <StateLine resident={resident} self={self} separateActivity sleep={direct?.sleep} disconnectedLabel={room === undefined && direct ? words.syncLost : undefined} />
          </div>
        ) : null}
        {resident.kind === "agent" ? (
          <>
            {activity ? <p className="profile-activity">{activity}</p> : null}
            <ResidentDetails resident={resident} showMoodFace />
            {outfit ? (
              <section className="profile-outfit" aria-label={words.currentOutfit}>
                {outfit.sample ? (
                  <OutfitSample
                    key={`${resident.id}/${outfit.sample}`}
                    src={`/api/agents/${encodeURIComponent(resident.id)}/samples/${encodeURIComponent(outfit.sample)}`}
                    name={outfit.name}
                  />
                ) : null}
                <div>
                  <h3>{words.currentOutfit}</h3>
                  <p>{outfit.name}</p>
                </div>
              </section>
            ) : null}
            {approvals}
            {onStock && <Button label={words.stock} variant="secondary" onClick={onStock} />}
            {sleepControl}
            <p className="profile-location" aria-live="polite">{resident.detached ? words.detached : room === undefined ? words.away : words.inRoom(room)}</p>
            {move}
            <ResidentLinks resident={resident} profile onDirect={onDirect} directUnread={directUnread} />
          </>
        ) : null}
        {personStatus && <PersonProfileStatus {...personStatus} ref={editor} />}
        {location}
        {account && <div className="profile-status-actions">
          {account.devices && <Button label={words.devices} variant="secondary" onClick={() => setDevicesOpen(true)} />}
          <Button label={words.logout} variant="ghost" onClick={account.logout} />
          {devicesOpen && account.devices && <Devices api={account.devices} onClose={() => setDevicesOpen(false)} />}
        </div>}
      </div>
    </>
  );
  return wide ? <aside ref={side} className="profile" aria-label={label}>{content}</aside> : (
    <dialog
      className="profile profile-drawer"
      ref={dialog}
      aria-label={label}
      closedby={!phone ? "any" : undefined}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || !(event.target instanceof Element)) return;
        if (event.target.closest("dialog") !== event.currentTarget) return;
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || editor.current?.dismissEdit()) event.preventDefault();
      }}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        if (!editor.current?.dismissEdit() && shouldDismissOnCloseRequest()) onClose();
      }}
    >
      {footer ? <div className="profile-scroll">{content}</div> : content}
      {footer}
    </dialog>
  );
}

function OutfitSample({ src, name }: { src: string; name: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? null : <img src={src} alt={words.outfitSample(name)} width={92} height={132} onError={() => setFailed(true)} />;
}

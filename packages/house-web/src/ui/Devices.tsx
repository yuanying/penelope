import { Button } from "@astryxdesign/core/Button";
import { useEffect, useId, useRef, useState } from "react";

import type { HouseAppDevice } from "@penelope/contract";

import type { Api } from "../model/api.ts";
import { PhoneIcon } from "./icons.tsx";
import { words } from "./words.ts";

export type DeviceApi = Pick<Api, "devices" | "revokeDevice">;
type Load = { kind: "loading" } | { kind: "failed" } | { kind: "ready"; devices: HouseAppDevice[] };
const deviceTime = new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeStyle: "short" });

function Timestamp({ at }: { at: string }) {
  return <time dateTime={at}>{deviceTime.format(new Date(at))}</time>;
}

export function Devices({ api, onClose }: { api: DeviceApi; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  useEffect(() => { dialog.current?.showModal(); }, []);
  return (
    <dialog className="devices-dialog" ref={dialog} aria-labelledby={title} onClose={onClose}>
      <header className="devices-head">
        <h2 id={title}>{words.devices}</h2>
        <Button label={words.devicesClose} variant="secondary" size="sm" onClick={() => dialog.current?.close()} />
      </header>
      <DeviceList api={api} />
    </dialog>
  );
}

function DeviceList({ api }: { api: DeviceApi }) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [revoking, setRevoking] = useState<string>();
  const [revokeFailed, setRevokeFailed] = useState(false);

  useEffect(() => {
    let active = true;
    void api.devices().then(
      ({ devices }) => { if (active) setLoad({ kind: "ready", devices }); },
      () => { if (active) setLoad({ kind: "failed" }); },
    );
    return () => { active = false; };
  }, [api, attempt]);

  async function revoke(id: string) {
    setRevoking(id);
    setRevokeFailed(false);
    try {
      await api.revokeDevice(id);
      setLoad((current) => current.kind === "ready" ? { kind: "ready", devices: current.devices.filter((device) => device.id !== id) } : current);
    } catch {
      setRevokeFailed(true);
    } finally {
      setRevoking(undefined);
    }
  }

  if (load.kind === "loading") return <p role="status">{words.devicesLoading}</p>;
  if (load.kind === "failed") return (
    <>
      <p role="alert">{words.devicesFailed}</p>
      <Button label={words.devicesRetry} variant="secondary" onClick={() => { setLoad({ kind: "loading" }); setAttempt(attempt + 1); }} />
    </>
  );
  return (
    <>
      {revokeFailed && <p role="alert">{words.deviceRevokeFailed}</p>}
      {load.devices.length === 0 ? <p role="status">{words.noDevices}</p> : (
        <ul className="devices" role="list">
          {load.devices.map(({ id, name, created_at, last_used_at, location_sender }) => (
            <li className="device" key={id} aria-label={name}>
              <div className="device-info">
                <strong translate="no">{name}</strong>
                {location_sender ? <span className="device-sender"><PhoneIcon width={14} height={14} />{words.locationSender}</span> : null}
                <dl>
                  <dt>{words.deviceCreated}</dt><dd><Timestamp at={created_at} /></dd>
                  <dt>{words.deviceUsed}</dt><dd>{last_used_at === null ? words.deviceUnused : <Timestamp at={last_used_at} />}</dd>
                </dl>
              </div>
              <Button
                label={words.deviceRevoke}
                aria-label={words.deviceRevokeName(name)}
                variant="destructive"
                size="sm"
                isLoading={revoking === id}
                isDisabled={revoking !== undefined && revoking !== id}
                onClick={() => void revoke(id)}
              />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

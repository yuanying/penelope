import { Button } from "@astryxdesign/core/Button";
import { Dialog } from "@astryxdesign/core/Dialog";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { HOUSE_ERRORS, HOUSE_SLEEP_MAX_MS, type HouseSleepAccepted, type HouseWakeAccepted, type SleepStatus } from "@penelope/contract";

import { Refused } from "../model/api.ts";
import { localDateTime, parseWakeTime } from "../model/wake-time.ts";
import { useOverdue } from "./useOverdue.ts";
import { WakeControl } from "./WakeControl.tsx";
import { timeOf, words } from "./words.ts";

const minuteOf = (at: string) => Math.floor(Date.parse(at) / 60_000);

type State =
  | { kind: "idle" | "confirming" }
  | { kind: "sending"; requested: string }
  | { kind: "waiting"; requested: string; until: number }
  | { kind: "adjusted"; actual: string }
  | { kind: "error"; message: string };

export function SleepControl({ name, sleep, online, request, wake }: {
  name: string;
  sleep: SleepStatus | undefined;
  online: boolean;
  request: (wakeAt: string) => Promise<HouseSleepAccepted>;
  wake: (wakeAt: string) => Promise<HouseWakeAccepted>;
}) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const restoreFocus = useRef(false);
  const controlRef = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    if (restoreFocus.current) button.focus();
    return () => { restoreFocus.current = document.activeElement === button; };
  }, []);
  const awake = sleep?.state === "awake";
  const actual = sleep && !awake ? sleep.wake_at : undefined;
  const busy = state.kind === "sending" || state.kind === "waiting";
  if (state.kind === "confirming" && (!online || !awake)) setState({ kind: "idle" });
  if (busy && actual) {
    setState(minuteOf(actual) < minuteOf(state.requested) ? { kind: "adjusted", actual } : { kind: "idle" });
  }
  if ((state.kind === "adjusted" && actual !== state.actual) || (state.kind === "error" && actual)) setState({ kind: "idle" });
  useEffect(() => {
    if (state.kind !== "waiting") return;
    const timer = setTimeout(() => setState({ kind: "error", message: words.sleepUnconfirmed }), Math.max(0, state.until - Date.now()));
    return () => clearTimeout(timer);
  }, [state]);

  const confirm = async (requested: string) => {
    if (state.kind !== "confirming" || !online || !awake) return;
    const sending = { kind: "sending" as const, requested };
    setState(sending);
    try {
      const { expires_at } = await request(requested);
      setState(current => current === sending ? { kind: "waiting", requested, until: Date.parse(expires_at) } : current);
    } catch (error) {
      const refused = error instanceof Refused && error.status >= 400 && error.status < 500;
      const message = !refused ? words.sleepUnconfirmed : error.code === HOUSE_ERRORS.invalidSleep ? words.sleepRange
        : error.code === HOUSE_ERRORS.sleepPending ? words.sleepPending : words.sleepRefused;
      setState(current => current === sending ? { kind: "error", message } : current);
    }
  };

  if (sleep && sleep.state !== "awake") return <>
    <WakeControl ref={controlRef} key={`${sleep.state}:${sleep.wake_at}`} name={name} sleep={sleep} online={online} request={wake} />
    {state.kind === "adjusted" && <p role="status" className="profile-status-message">{words.sleepAdjusted(timeOf(state.actual))}</p>}
  </>;
  return (
    <div className="profile-control">
      <Button ref={controlRef} label={words.putToSleep} variant="secondary" size="lg" isDisabled={!online || !awake} isLoading={busy}
        onClick={() => setState({ kind: "confirming" })} />
      <p role="status">{state.kind === "sending" ? words.sendingSleep : state.kind === "waiting" ? words.waitingForSleep : state.kind === "error" ? state.message : null}</p>
      {state.kind === "confirming" && <ConfirmSleep name={name} cancel={() => setState({ kind: "idle" })} confirm={confirm} />}
    </div>
  );
}

function ConfirmSleep({ name, cancel, confirm }: { name: string; cancel: () => void; confirm: (wakeAt: string) => void }) {
  const title = useId();
  const hint = useId();
  const [value, setValue] = useState(() => localDateTime(new Date(Date.now() + 8 * 60 * 60_000)).slice(0, 16));
  const wakeAt = parseWakeTime(value);
  const deadline = wakeAt ? Date.parse(wakeAt) : NaN;
  const expired = useOverdue(deadline);
  const valid = !expired && wakeAt !== undefined && deadline <= Date.now() + HOUSE_SLEEP_MAX_MS;
  return (
    <Dialog isOpen purpose="form" aria-labelledby={title} width={400} onOpenChange={open => { if (!open) cancel(); }}>
      <form className="profile-status-form sleep-confirm" noValidate onSubmit={event => {
        event.preventDefault();
        if (valid && deadline > Date.now()) confirm(wakeAt);
      }}>
        <h2 id={title}>{words.confirmSleep(name)}</h2>
        <p>{words.confirmSleepBody}</p>
        <label>{words.agentWakeTime}
          <input type="datetime-local" value={value} required aria-invalid={!valid || undefined} aria-describedby={hint}
            onChange={event => setValue(event.currentTarget.value)} />
        </label>
        <p id={hint} className={valid ? "profile-status-message" : "profile-status-error"}>
          {valid && words.sleepRange}
          <span role="status">{!valid && words.sleepOutOfRange}</span>
        </p>
        <div className="profile-status-actions">
          <Button type="button" label={words.cancelWake} size="lg" variant="ghost" onClick={cancel} />
          <Button type="submit" label={words.putToSleep} size="lg" variant="primary" isDisabled={!valid} />
        </div>
      </form>
    </Dialog>
  );
}

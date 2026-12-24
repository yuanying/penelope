import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Button } from "@astryxdesign/core/Button";
import { type Ref, useEffect, useId, useState } from "react";

import { HOUSE_ERRORS, type HouseWakeAccepted, type SleepStatus } from "@penelope/contract";

import { Refused } from "../model/api.ts";
import { words } from "./words.ts";

type RequestState = { kind: "idle" | "confirming" | "sending" } | { kind: "waiting"; until: number } | { kind: "error"; message: string };

export function WakeControl({ name, sleep, online, request, ref }: {
  ref: Ref<HTMLButtonElement>;
  name: string;
  sleep: Exclude<SleepStatus, { state: "awake" }>;
  online: boolean;
  request: (wakeAt: string) => Promise<HouseWakeAccepted>;
}) {
  const [state, setState] = useState<RequestState>({ kind: "idle" });
  if (!online && state.kind === "confirming") setState({ kind: "idle" });
  const hint = useId();
  const organizing = sleep.state === "falling_asleep";
  const busy = state.kind === "sending" || state.kind === "waiting";
  useEffect(() => {
    if (state.kind !== "waiting") return;
    const timer = setTimeout(() => setState({ kind: "error", message: words.wakeUnconfirmed }), Math.max(0, state.until - Date.now()));
    return () => clearTimeout(timer);
  }, [state]);

  const wake = async () => {
    if (state.kind !== "confirming" || organizing || !online) return;
    setState({ kind: "sending" });
    try {
      const { expires_at } = await request(sleep.wake_at);
      setState({ kind: "waiting", until: Date.parse(expires_at) });
    } catch (error) {
      const message = error instanceof Refused && error.code === HOUSE_ERRORS.deploymentUnsupported ? words.wakeUnsupported : words.wakeRefused;
      setState({ kind: "error", message });
    }
  };

  return (
    <div className="profile-control">
      <Button ref={ref} label={words.wake} variant="secondary" size="lg" isDisabled={organizing || !online} isLoading={busy}
        aria-describedby={organizing ? hint : undefined} onClick={() => setState({ kind: "confirming" })} />
      {organizing ? <p id={hint}>{words.organizingMemories}</p> : (
        <p role="status">{state.kind === "sending" ? words.sendingWake : state.kind === "waiting" ? words.waitingForWake : state.kind === "error" ? state.message : null}</p>
      )}
      <AlertDialog
        isOpen={state.kind === "confirming" && online}
        onOpenChange={(open) => { if (!open) setState({ kind: "idle" }); }}
        title={words.confirmWake(name)}
        description={words.confirmWakeBody}
        cancelLabel={words.cancelWake}
        actionLabel={words.wake}
        actionVariant="primary"
        onAction={() => void wake()}
      />
    </div>
  );
}

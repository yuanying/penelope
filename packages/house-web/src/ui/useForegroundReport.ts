import { useEffect, useRef } from "react";

import type { HouseConversationRef } from "@penelope/contract";

import type { Line, Session } from "../model/session.ts";

const FOREGROUND_IDLE_MS = 2 * 60_000;
const INPUT_EVENTS = ["pointerdown", "keydown", "wheel", "touchstart"] as const;

export function useForegroundReport(session: Session, line: Line, foreground: HouseConversationRef | undefined) {
  const connection = line.kind === "open" ? line.connection : undefined;
  const agent = foreground?.kind === "dm" ? foreground.agent_id : undefined;
  const room = foreground?.kind === "room" ? foreground.room_id : undefined;
  const outing = foreground?.kind === "outing";
  const lastInput = useRef<number>(undefined);
  useEffect(() => {
    const shown: HouseConversationRef | undefined = agent !== undefined ? { kind: "dm", agent_id: agent } :
      room !== undefined ? { kind: "room", room_id: room } :
      outing ? { kind: "outing" } : undefined;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const report = (renew = false) => {
      if (connection === undefined) return;
      const remaining = lastInput.current === undefined ? 0 : lastInput.current + FOREGROUND_IDLE_MS - Date.now();
      const frontmost = document.visibilityState === "visible" && document.hasFocus() && remaining > 0;
      session.reportForeground(frontmost ? shown : undefined, renew);
      clearTimeout(idle);
      idle = frontmost && shown !== undefined ? setTimeout(() => report(), remaining) : undefined;
    };
    const changed = () => report();
    const blurred = () => {
      clearTimeout(idle);
      session.reportForeground(undefined);
    };
    const input = () => {
      lastInput.current = Date.now();
      report();
    };
    report();
    for (const event of INPUT_EVENTS) window.addEventListener(event, input, { capture: true, passive: true });
    window.addEventListener("focus", changed);
    window.addEventListener("blur", blurred);
    document.addEventListener("visibilitychange", changed);
    const interval = connection === undefined || shown === undefined ? undefined : setInterval(() => report(true), 15_000);
    return () => {
      clearTimeout(idle);
      clearInterval(interval);
      for (const event of INPUT_EVENTS) window.removeEventListener(event, input, true);
      window.removeEventListener("focus", changed);
      window.removeEventListener("blur", blurred);
      document.removeEventListener("visibilitychange", changed);
    };
  }, [session, connection, agent, room, outing]);
}

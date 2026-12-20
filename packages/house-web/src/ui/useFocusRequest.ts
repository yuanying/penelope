import { useEffect, useReducer, useRef } from "react";

import type { PrimaryPane } from "../model/layout.ts";

type FocusTarget = "plan" | "room" | "peek" | "field" | "opener" | "profile-opener" | { agent: string };

export function useFocusRequest(directAgent: string | undefined, onLostProfile: (() => void) | undefined) {
  const root = useRef<HTMLElement>(null);
  const planHeading = useRef<HTMLHeadingElement>(null);
  const dock = useRef<HTMLButtonElement>(null);
  const roomHeading = useRef<HTMLHeadingElement>(null);
  const peekHeading = useRef<HTMLHeadingElement>(null);
  const directHeading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<Element | null>(null);
  const profileFace = useRef<HTMLButtonElement>(null);
  const wanted = useRef<FocusTarget | undefined>(undefined);
  useEffect(() => {
    const target = wanted.current ?? (onLostProfile ? "profile-opener" : undefined);
    onLostProfile?.();
    if (target === undefined) return;
    const floorHeading = planHeading.current?.closest("[inert]") ? null : planHeading.current;
    const from = target === "profile-opener" ? profileFace.current : opener.current;
    const element =
      typeof target === "object" ? (target.agent === directAgent ? directHeading.current : null)
      : target === "plan" ? planHeading.current
      : target === "room" ? roomHeading.current
      : target === "peek" ? peekHeading.current
      : target === "field" ? (root.current?.querySelector<HTMLElement>('#conversation [contenteditable="true"]') ?? roomHeading.current)
      : from instanceof HTMLElement && from.isConnected && from.closest("[inert], [hidden]") === null ? from
      : target === "profile-opener" ? ((from?.classList.contains("plan-me") ? root.current?.querySelector<HTMLButtonElement>(".plan-me") : null) ?? floorHeading ?? directHeading.current ?? peekHeading.current ?? roomHeading.current)
      : planHeading.current;
    if (!element) return;
    wanted.current = undefined;
    element.focus();
  });
  // Request a commit even if the target is already on screen and nothing else needs to render.
  const [, rendered] = useReducer((count: number) => count + 1, 0);
  const want = (target: FocusTarget) => {
    wanted.current = target;
    rendered();
  };
  const rememberOpener = (from = document.activeElement) => {
    opener.current = from;
  };
  const open = (target: FocusTarget) => {
    rememberOpener();
    want(target);
  };
  const skipTo = (pane: PrimaryPane) => {
    const target = pane === "peek" ? peekHeading.current
      : pane === "plan" ? (dock.current ?? planHeading.current)
      : roomHeading.current;
    target?.focus();
  };

  return { root, planHeading, dock, roomHeading, peekHeading, directHeading, profileFace, want, open, rememberOpener, skipTo };
}

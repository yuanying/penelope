import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";

import { HOUSE_ERRORS, type HouseAccessRow, type HouseApprovalAnswer, type HouseApprovalChoice, type HouseApprovalRow, type HouseApprovals } from "@penelope/contract";

import { Refused } from "../model/api.ts";
import type { Session, Snapshot } from "../model/session.ts";

type Row = HouseApprovalRow | HouseAccessRow;
export type DeskList = { enabled: boolean; pending: Row[]; history: Row[]; unavailable: string[] };
type Inbox = { list?: DeskList; seen?: Map<string, string>; arrival?: string | undefined; failed?: boolean };

function closedAt(row: Row): number {
  if ("origin" in row) return Date.parse(row.outcome!.at);
  const { state } = row;
  return "answered_at" in state ? Date.parse(state.answered_at) : state.status === "expired" ? Date.parse(state.finished_at) : 0;
}

function merge({ enabled, pending, history, access }: HouseApprovals): DeskList {
  // compat(until: v0.55.0): older houses omit access.
  if (!access) return { enabled, pending, history, unavailable: [] };
  return {
    enabled, unavailable: access.unavailable,
    pending: [...pending, ...access.pending].sort((a, b) => Date.parse(a.expires_at) - Date.parse(b.expires_at)),
    history: [...history, ...access.history].sort((a, b) => closedAt(b) - closedAt(a)),
  };
}

type Submission = { id: string } & (
  | { status: "sending" | "closed" | "uncertain" }
  | { status: "accepted"; answer: HouseApprovalAnswer }
);

export function useApprovals(session: Session, { approvalRevision: revision, house }: Snapshot, covered: boolean) {
  const [inbox, setInbox] = useState<Inbox>({});
  const [refresh, reload] = useReducer((n: number) => n + 1, 0);
  const [submission, setSubmission] = useState<Submission>();
  const sending = useRef(false);
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const list = inbox.list?.enabled ? inbox.list : undefined;
  const mounted = open && !!list;
  const visible = mounted && !covered;
  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const { agent_id } of list?.pending ?? []) map.set(agent_id, (map.get(agent_id) ?? 0) + 1);
    return map;
  }, [list]);

  useEffect(() => {
    let current = true;
    void session.approvals().then((next) => {
      if (!current) return;
      const list = merge(next);
      setInbox(({ seen: previous, arrival }) => {
        const seen = new Map(list.pending.map(row => [row.id, row.agent_id]));
        for (const [id, agent] of previous ?? []) {
          if (id.startsWith("access.") && list.unavailable.includes(agent)) seen.set(id, agent);
        }
        const fresh = previous && list.pending.find(({ id }) => !previous.has(id));
        return { list, seen, arrival: fresh?.id ?? list.pending.find(({ id }) => id === arrival)?.id };
      });
      if (!next.enabled) setOpen(false);
    }, () => {
      if (current) setInbox((now) => ({ ...now, failed: true }));
    });
    return () => { current = false; };
  }, [session, revision, refresh]);

  const dismiss = useCallback(() => setInbox((now) => ({ ...now, arrival: undefined })), []);
  useEffect(() => {
    if (visible && inbox.arrival) dismiss();
  }, [visible, inbox.arrival, dismiss]);

  useLayoutEffect(() => {
    if (mounted || !opener.current) return;
    const from = opener.current;
    opener.current = null;
    const fallback = document.querySelector<HTMLElement>(".profile .approval-link") ??
      document.querySelector<HTMLElement>(".profile h2") ?? document.querySelector<HTMLElement>(".approval-entry");
    (from.isConnected && !from.closest("[inert]") ? from : fallback)?.focus({ preventScroll: true });
  }, [mounted]);

  const show = (from: HTMLElement) => {
    if (mounted) return;
    opener.current = from;
    setOpen(true);
  };
  const close = useCallback(() => setOpen(false), []);
  const leave = () => {
    opener.current = null;
    close();
  };
  const answer = async (id: string, choice: HouseApprovalChoice) => {
    if (sending.current) return;
    sending.current = true;
    setSubmission({ id, status: "sending" });
    try {
      const answer = await session.answerApproval(id, choice);
      setSubmission({ id, status: "accepted", answer });
    } catch (error) {
      const closed = error instanceof Refused && error.code === HOUSE_ERRORS.approvalClosed;
      setSubmission({ id, status: closed ? "closed" : "uncertain" });
    } finally {
      sending.current = false;
      reload();
    }
  };
  return {
    list, mounted, visible, show, leave, close, reload, revision: revision + refresh,
    arrival: list?.pending.find(({ id }) => id === inbox.arrival), dismiss, failed: inbox.failed,
    counts, answer, submission, detail: session.approval, direct: house?.direct,
  };
}

export type Desk = ReturnType<typeof useApprovals>;

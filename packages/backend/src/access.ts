// The backend is the one writer. Nothing yields between checking the request,
// closing it and accepting its event in the same SQLite transaction (ADR-0138).
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";

import {
  ACCESS_KINDS, ACCESS_LIFETIME_MS, ACCESS_PENDING_MAX, ACCESS_RECENT, type AccessApproval, type AccessList, type AccessRequest,
  type AccessGrant, type AccessResponse, type AccessStatus, type AccessTarget, type ConsoleApproval, isAccessResponse, isAccessSubmission,
} from "@penelope/contract/access";

import { kubeAccess } from "./access-kube.ts";
import { sshAccess } from "./access-ssh.ts";
import { transaction } from "./db.ts";
import { HttpError, isJsonObject } from "./http.ts";
import type { Queue } from "./queue.ts";
import { type Attachment, SourcesWriteError } from "./sources.ts";

type GrantEvent = {
  payload: Record<string, unknown>;
  notice?: string;
  attachments?: (seq: number, dir: string) => Attachment[];
};

export type AccessKind = {
  checkNew?: (db: DatabaseSync) => void;
  details: (duration: string) => Pick<ConsoleApproval, "title" | "fields">;
  grant: (answer: AccessGrant, now: number) => GrantEvent | undefined;
};

function kindFor(target: AccessTarget): AccessKind {
  switch (target.kind) {
    case "ssh": return sshAccess(target.ssh);
    case "kube": return kubeAccess(target.kube);
  }
}

type Options = { agent: string; now: () => number; log: (line: string) => void; changed?: () => void };
type Row = {
  id: string; agent: string; created_at: string; expires_at: string; status: AccessStatus;
  submission: string; response: string | null; closed_at: string | null;
};

function seconds(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function read({ submission, response, closed_at, ...row }: Row): AccessRequest {
  return { ...JSON.parse(submission), version: 1, ...row, ...(response && { response: JSON.parse(response) }) };
}

function approval(row: Row): ConsoleApproval {
  const request = read(row);
  const { id, status, created_at, expires_at, response } = request;
  const outcome = response?.decision === "granted" ? { until: response.valid_before } :
    response?.decision === "denied" ? { reason: response.reason } : {};
  const { title, fields } = kindFor(request).details(`${request.duration_minutes} 分`);
  return {
    origin: "access", id, status, requested_at: created_at, expires_at, answer: "elsewhere", title,
    fields: [
      ...fields,
      { label: "理由", value: request.reason, claimed: true },
      { label: "計画", value: request.plan ?? "なし", claimed: true },
      { label: "レビュー", value: request.review === "done" ? "済み" : "未", claimed: true },
    ],
    ...(row.closed_at && { outcome: { at: row.closed_at, ...outcome } }),
  };
}

export class AccessRequests {
  private readonly db: DatabaseSync;
  private readonly queue: Queue;
  private readonly options: Options;
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(db: DatabaseSync, queue: Queue, options: Options) {
    this.db = db;
    this.queue = queue;
    this.options = options;
  }

  start(): () => void {
    this.running = true;
    this.tick();
    return () => {
      this.running = false;
      clearTimeout(this.timer);
    };
  }

  private tick(): void {
    try {
      this.expire();
    } catch {
      // Retry a failed transaction even without a reader.
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.tick(), 30_000);
      return;
    }
    this.arm();
  }

  private arm(): void {
    if (!this.running) return;
    clearTimeout(this.timer);
    const next = this.db.prepare("SELECT expires_at FROM access_requests WHERE status = 'pending' ORDER BY expires_at LIMIT 1").get();
    if (next) {
      const delay = Date.parse(String(next.expires_at)) - this.options.now();
      this.timer = setTimeout(() => this.tick(), delay > 0 ? delay : 30_000);
    }
  }

  private changed({ id, kind, status }: AccessRequest): void {
    this.options.log(`access: ${id} ${kind} ${status}`);
    this.arm();
    this.options.changed?.();
  }

  expire(): void {
    const due = this.db.prepare("SELECT * FROM access_requests WHERE status = 'pending' AND expires_at <= ? ORDER BY expires_at, rowid")
      .all(seconds(this.options.now())) as Row[];
    for (const row of due) this.expireOne(read(row));
  }

  private expireOne(request: AccessRequest): AccessRequest {
    try {
      return this.close(request, "expired", request.expires_at);
    } catch (error) {
      if (!(error instanceof HttpError && error.status === 503)) throw error;
      // The deadline still holds. Leave the database row pending so the timer
      // can retry writing the expiry and its event together.
      return { ...request, status: "expired" };
    }
  }

  private recent(): Row[] {
    const rows = this.db.prepare(`
      SELECT * FROM access_requests WHERE status = 'pending' OR rowid IN (
        SELECT rowid FROM access_requests WHERE status <> 'pending' ORDER BY created_at DESC, rowid DESC LIMIT ?
      ) ORDER BY created_at DESC, rowid DESC
    `).all(ACCESS_RECENT) as Row[];
    const now = seconds(this.options.now());
    let closed = 0;
    return rows.filter(row => {
      if (row.status === "pending" && row.expires_at <= now) {
        row.status = "expired";
        row.closed_at = row.expires_at;
      }
      return row.status === "pending" || ++closed <= ACCESS_RECENT;
    });
  }

  list(): AccessList {
    this.expire();
    return { version: 1, requests: this.recent().map(read) };
  }

  approvals(): ConsoleApproval[] {
    return this.recent().map(approval);
  }

  displayApprovals(): AccessApproval[] {
    return this.recent().map(row => {
      const { fields, outcome, ...item } = approval(row);
      return {
        ...item, agent: row.agent, fields: item.status === "pending" ? fields : [],
        ...(outcome && { outcome: { at: outcome.at, ...(outcome.until && { until: seconds(Date.parse(outcome.until)) }) } }),
      };
    });
  }

  get(id: string): AccessRequest {
    const row = this.db.prepare("SELECT * FROM access_requests WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new HttpError(404, "not-found");
    const request = read(row);
    if (request.status === "pending" && Date.parse(row.expires_at) <= this.options.now()) {
      return this.expireOne(request);
    }
    return request;
  }

  create(value: unknown): AccessRequest {
    if (isJsonObject(value) && typeof value.kind === "string" && !Object.hasOwn(ACCESS_KINDS, value.kind)) throw new HttpError(400, "unknown-kind");
    if (!isAccessSubmission(value)) throw new HttpError(400, "invalid-request");
    if (this.queue.pause.paused_ms !== null) throw new HttpError(409, "paused");
    this.expire();
    const now = this.options.now();
    const created_at = seconds(now);
    const expires_at = seconds(now + ACCESS_LIFETIME_MS);
    const id = `${created_at.slice(0, 10).replaceAll("-", "")}-${randomBytes(12).toString("hex")}`;
    const agent = this.options.agent;
    const { agent: _, ...submission } = value;
    transaction(this.db, () => {
      kindFor(value).checkNew?.(this.db);
      const pending = this.db.prepare("SELECT count(*) AS n FROM access_requests WHERE status = 'pending'").get()!;
      if (Number(pending.n) >= ACCESS_PENDING_MAX) throw new HttpError(409, "too-many-pending");
      this.db.prepare(`INSERT INTO access_requests (id, agent, created_at, expires_at, status, submission)
        VALUES (?, ?, ?, ?, 'pending', ?)`).run(id, agent, created_at, expires_at, JSON.stringify(submission));
    });
    const request: AccessRequest = { version: 1, id, agent, created_at, expires_at, status: "pending", ...submission };
    this.changed(request);
    return request;
  }

  withdraw(id: string): AccessRequest {
    const request = this.get(id);
    if (request.status === "withdrawn") return request;
    if (request.status !== "pending") throw new HttpError(409, "closed");
    return this.close(request, "withdrawn", seconds(this.options.now()));
  }

  respond(id: string, value: unknown): AccessRequest {
    if (!isAccessResponse(value) || value.id !== id) throw new HttpError(400, "invalid-response");
    const request = this.get(id);
    if (request.kind !== value.kind) throw new HttpError(400, "invalid-response");
    // Reconciliation must still work after a pause or the grant's deadline.
    if (request.response && isDeepStrictEqual(request.response, value)) return request;
    if (request.status !== "pending") throw new HttpError(409, "closed");
    if (this.queue.pause.paused_ms !== null) throw new HttpError(409, "paused");
    const now = this.options.now();
    let event: GrantEvent | undefined;
    if (value.decision === "granted") {
      event = kindFor(request).grant(value, now);
      if (!event || Date.parse(value.valid_before) <= now) throw new HttpError(400, "invalid-response");
    }
    return this.close(request, value, seconds(now), event);
  }

  private close(request: AccessRequest, outcome: "withdrawn" | "expired" | AccessResponse, at: string, event?: GrantEvent): AccessRequest {
    const { id, kind } = request;
    const status = typeof outcome === "string" ? outcome : outcome.decision;
    const response = typeof outcome === "string" ? undefined : outcome;
    const grant = response?.decision === "granted" ? response : undefined;
    const attachments = event?.attachments;
    let files: string[] = [];
    try {
      transaction(this.db, () => {
        const result = this.db.prepare(`UPDATE access_requests SET status = ?, response = ?, closed_at = ?
          WHERE id = ? AND status = 'pending'`).run(status, response ? JSON.stringify(response) : null, at, id);
        if (!result.changes) throw new HttpError(409, "closed");
        if (status === "withdrawn" || (status === "expired" && this.queue.pause.paused_ms !== null)) return;
        const payload = {
          request_id: id, kind, status,
          ...(grant && { valid_before: grant.valid_before, rules: grant.rules ?? [], ...event?.payload }),
          ...(response?.decision === "denied" && { reason: response.reason }),
        };
        this.queue.accept({
          source: "access", id, occurred_at: at, delivery: "now", payload,
          summary: `access request ${id} (${kind}): ${status}` + (event?.notice ? `. ${event.notice}` : ""),
        }, {
          builtin: true,
          attachments: attachments && ((seq, dir) => {
            const items = attachments(seq, dir);
            files = items.map(file => join(dir, "access", "files", `${seq}-${file.name}`));
            return items;
          }),
        });
      });
    } catch (error) {
      // SQLite can roll back the event but not files written before a failed append.
      for (const file of files) {
        try { rmSync(file, { force: true }); } catch { /* The volume may be unavailable. */ }
      }
      if (error instanceof SourcesWriteError) throw new HttpError(503, "sources-unavailable");
      throw error;
    }
    const saved = { ...request, status, ...(response && { response }) };
    this.changed(saved);
    return saved;
  }
}

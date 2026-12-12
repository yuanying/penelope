import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { OUTFIT_CHANGES_PAGE_MAX, OUTFIT_CHANGES_PAGE_MAX_BYTES, type OutfitChangesPage, type OutfitRef } from "@penelope/contract";

import { transaction } from "./db.ts";
import { HttpError } from "./http.ts";
import { DAY_MS, iso } from "./time.ts";

const encode = (seq: number) => `s-${seq}`;
const lost = () => new HttpError(409, "outfit-cursor-lost");

function cursor(value: string): number {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new HttpError(400, "invalid-request");
  const match = /^s-(0|[1-9][0-9]*)$/.exec(value);
  const seq = Number(match?.[1]);
  if (!Number.isSafeInteger(seq)) throw lost();
  return seq;
}

export function recordOutfitChange(db: DatabaseSync, outfit: OutfitRef, at: string): void {
  const { last_change_seq: seq } = db.prepare("UPDATE wardrobe SET last_change_seq = last_change_seq + 1 RETURNING last_change_seq").get() as { last_change_seq: number };
  db.prepare("INSERT INTO outfit_changes (seq, id, occurred_at, outfit_id, outfit_name) VALUES (?, ?, ?, ?, ?)")
    .run(seq, randomUUID(), at, outfit.id, outfit.name);
}

export function pruneOutfitChanges(db: DatabaseSync, now: number): void {
  transaction(db, () => {
    const cutoff = iso(now - DAY_MS);
    const { seq } = db.prepare("SELECT max(seq) AS seq FROM outfit_changes WHERE occurred_at < ?").get(cutoff) as { seq: number | null };
    if (seq === null) return;
    db.prepare("DELETE FROM outfit_changes WHERE occurred_at < ?").run(cutoff);
    db.prepare("UPDATE wardrobe SET pruned_change_seq = max(pruned_change_seq, ?)").run(seq);
  });
}

export function outfitChanges(db: DatabaseSync, query: URLSearchParams): OutfitChangesPage {
  const invalid = [...query.keys()].some((key) => key !== "after" && key !== "through") ||
    query.getAll("after").length > 1 || query.getAll("through").length > 1;
  const after = query.get("after");
  const upper = query.get("through");
  if (invalid || (after === null && upper !== null)) throw new HttpError(400, "invalid-request");
  const { last_change_seq: last, pruned_change_seq: pruned } = (
    db.prepare("SELECT last_change_seq, pruned_change_seq FROM wardrobe").get() as { last_change_seq: number; pruned_change_seq: number } | undefined
  ) ?? { last_change_seq: 0, pruned_change_seq: 0 };
  if (after === null) return { through: encode(last), changes: [] };
  const from = cursor(after);
  const to = upper === null ? last : cursor(upper);
  if (from < pruned || to < from || to > last) throw lost();

  const rows = db.prepare("SELECT * FROM outfit_changes WHERE seq > ? AND seq <= ? ORDER BY seq LIMIT ?")
    .all(from, to, OUTFIT_CHANGES_PAGE_MAX + 1) as { seq: number; id: string; occurred_at: string; outfit_id: string; outfit_name: string }[];
  const through = encode(to);
  let page: OutfitChangesPage = { through, changes: [] };
  for (const [i, { seq, id, occurred_at, outfit_id, outfit_name }] of rows.entries()) {
    const changes = [...page.changes, { id, occurred_at, outfit: { id: outfit_id, name: outfit_name } }];
    const next = i + 1 < rows.length ? { next: encode(seq) } : {};
    const candidate = { through, changes, ...next };
    if (changes.length > OUTFIT_CHANGES_PAGE_MAX || Buffer.byteLength(JSON.stringify(candidate)) > OUTFIT_CHANGES_PAGE_MAX_BYTES) break;
    page = candidate;
  }
  return page;
}

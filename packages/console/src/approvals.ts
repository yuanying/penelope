import { matchesKey, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { ConsoleApproval, ConsoleSnapshot } from "@penelope/contract";

import { accent, dim, safeText, warning } from "./text.ts";

const status = {
  pending: "承認待ち", granted: "許可を渡した", denied: "却下", withdrawn: "取り下げ", expired: "期限切れ",
};
const dateTime = new Intl.DateTimeFormat("ja-JP", { dateStyle: "short", timeStyle: "medium" });

function time(value: string): string {
  const at = Date.parse(value);
  return Number.isFinite(at) ? dateTime.format(at) : "不明";
}

function clean(value: string): string {
  return safeText(value).replace(/\p{Bidi_Control}/gu, "�");
}

function summary(item: ConsoleApproval): string {
  return `${status[item.status]}  ${item.title}`.replaceAll("\n", " ");
}

function details(item: ConsoleApproval, width: number): string[] {
  const wrap = (text: string) => wrapTextWithAnsi(clean(text), width);
  const lines = [
    ...wrap(summary(item)).map(accent),
    ...wrap(`申請 ${time(item.requested_at)}  申請の期限 ${time(item.expires_at)}`),
  ];
  const { outcome } = item;
  if (outcome) {
    lines.push(...wrap(`確定 ${time(outcome.at)}`));
    if (outcome.reason) lines.push(...wrap(`断った理由  ${outcome.reason}`));
    if (item.status === "granted") {
      lines.push(...wrap(`渡した許可の期限  ${outcome.until ? time(outcome.until) : "不明"}`));
      lines.push(...wrap("取り消したかはここからは分からない").map(warning));
    }
  }
  for (const field of item.fields) {
    if (!field.claimed) lines.push(...wrap(`${field.label}  ${field.value}`));
  }
  const claims = item.fields.filter(field => field.claimed);
  if (claims.length) {
    lines.push("", ...wrap("住人の説明（確かめていない）").map(warning));
    for (const { label, value } of claims) {
      const claim = wrapTextWithAnsi(clean(`${label}  ${value}`), Math.max(1, width - 2));
      lines.push(...claim.map(line => `│ ${line}`));
    }
  }
  const guide = item.origin === "access" && item.answer === "elsewhere"
    ? "ここでは答えられません。手元の penelope-grant で答えてください"
    : "ここでは答えられません。";
  lines.push("", ...wrap(guide).map(warning), ...wrap(`ID  ${item.id}`).map(accent));
  return lines;
}

export class Approvals {
  private items: ConsoleSnapshot["approvals"];
  private index = 0;
  private offset: number | null = null; // null shows the list, otherwise the first visible line of the detail.
  private page = 1;

  constructor(items: ConsoleSnapshot["approvals"]) {
    this.items = items;
  }

  get enabled(): boolean { return this.items !== null; }

  get badge(): string {
    const count = this.items?.filter(item => item.status === "pending").length;
    return count ? `承認待ち ${count}` : "";
  }

  replace(items: ConsoleSnapshot["approvals"]): void {
    const selected = this.items?.[this.index];
    this.items = items;
    const index = items && selected ? items.findIndex(item => item.origin === selected.origin && item.id === selected.id) : -1;
    if (index < 0) this.offset = null;
    this.index = Math.max(0, index);
  }

  handleInput(key: string): "close" | void {
    if (matchesKey(key, "escape")) {
      if (this.offset === null) return "close";
      this.offset = null;
      return;
    }
    if (!this.items?.length) return;
    const step = matchesKey(key, "up") ? -1 : matchesKey(key, "down") ? 1 :
      matchesKey(key, "pageUp") ? -this.page : matchesKey(key, "pageDown") ? this.page : 0;
    if (this.offset !== null) this.offset = Math.max(0, this.offset + step);
    else if (matchesKey(key, "enter")) this.offset = 0;
    else this.index = Math.max(0, Math.min(this.items.length - 1, this.index + step));
  }

  render(width: number, rows: number): string[] {
    const short = (text: string) => truncateToWidth(text, width, "…");
    const items = this.items ?? [];
    const selected = items[this.index];
    this.page = Math.max(1, rows - 4);
    if (!selected) return [accent(short("申請はありません")), dim(short("Esc 閉じる"))];
    if (this.offset !== null) {
      const lines = details(selected, width);
      this.offset = Math.min(this.offset, Math.max(0, lines.length - this.page));
      const end = Math.min(lines.length, this.offset + this.page);
      return [
        ...lines.slice(this.offset, end),
        dim(short(`Esc 一覧  ↑↓ PgUp/PgDn  ${end}/${lines.length}`)),
      ];
    }
    const start = Math.max(0, Math.min(this.index - Math.floor(this.page / 2), items.length - this.page));
    return [
      accent(short(`申請  ${this.index + 1}/${items.length}`)),
      ...items.slice(start, start + this.page).map(item => {
        const text = clean(`${summary(item)}  · ${item.origin} / ${item.id}`).replaceAll("\n", " ");
        return item === selected ? accent(short(`▸ ${text}`)) : short(`  ${text}`);
      }),
      dim(short("↑↓ 選択  Enter 詳細  Esc 閉じる")),
    ];
  }
}

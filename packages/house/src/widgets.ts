import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";

import {
  HOUSE_ERRORS, WIDGET_NAME, isWidgetContext, type HouseAgentStatus, type HousePersonWidget, type HouseWidget,
  type HouseWidgetActionDelivery, type HouseWidgetInputDelivery, type HouseWidgetInput, type HouseWidgetSummary,
} from "@penelope/contract";
import { buttonAction, validateInputs, validateWidget, widgetOps } from "@penelope/house-widgets";
import type { WidgetImage } from "@penelope/house-widgets/images";
import type { Agent, Person, Resident } from "./config.ts";
import type { DeliveryQueue } from "./deliveries.ts";
import type { House } from "./house.ts";
import { InvalidInput, array, object, string } from "./input.ts";
import { isResident } from "./residence.ts";
import { InvalidWidget, invalid, patchData, record } from "./widget-data.ts";

export const WIDGET_SCHEMA = `
  CREATE TABLE widgets (
    id TEXT PRIMARY KEY, room TEXT NOT NULL, name TEXT NOT NULL,
    author TEXT NOT NULL, editor TEXT NOT NULL, editor_actor TEXT NOT NULL,
    body TEXT NOT NULL, rev INTEGER NOT NULL, appearance_rev INTEGER NOT NULL, previous_editor_rev INTEGER NOT NULL,
    created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL, expires_ms INTEGER,
    UNIQUE (room, name)
  );
  CREATE TABLE widget_reads (
    widget TEXT REFERENCES widgets(id) ON DELETE CASCADE, subject TEXT NOT NULL, rev INTEGER NOT NULL,
    PRIMARY KEY (widget, subject)
  );
  CREATE TABLE widget_person_reads (
    widget TEXT REFERENCES widgets(id) ON DELETE CASCADE, subject TEXT NOT NULL, rev INTEGER NOT NULL,
    PRIMARY KEY (widget, subject)
  );
  CREATE TABLE widget_order (
    widget TEXT REFERENCES widgets(id) ON DELETE CASCADE, subject TEXT NOT NULL, position INTEGER NOT NULL,
    PRIMARY KEY (widget, subject)
  );
  PRAGMA user_version = 22;
`;

export const WIDGET_ACTION_SCHEMA = `
  CREATE TABLE widget_action_pending (
    id TEXT PRIMARY KEY, widget TEXT NOT NULL REFERENCES widgets(id) ON DELETE CASCADE,
    recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, expires_ms INTEGER NOT NULL
  );
  CREATE INDEX widget_action_recipient ON widget_action_pending(recipient);
  CREATE INDEX widget_action_sender ON widget_action_pending(widget, subject);
  PRAGMA user_version = 23;
`;

export const WIDGET_INPUT_SCHEMA = `
  CREATE TABLE IF NOT EXISTS widget_input_pending (
    id TEXT PRIMARY KEY, widget TEXT NOT NULL REFERENCES widgets(id) ON DELETE CASCADE,
    recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, expires_ms INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS widget_input_recipient ON widget_input_pending(recipient);
  CREATE INDEX IF NOT EXISTS widget_input_sender ON widget_input_pending(widget, subject);
`;

export const WIDGET_IMAGE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS widget_images (
    widget TEXT NOT NULL REFERENCES widgets(id) ON DELETE CASCADE, name TEXT NOT NULL,
    id TEXT UNIQUE NOT NULL, mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
    bytes BLOB NOT NULL, PRIMARY KEY (widget, name)
  );
`;

type Notice = HouseWidgetActionDelivery | HouseWidgetInputDelivery;
const queues = ["widget_action_pending", "widget_input_pending"];

type Row = {
  id: string; name: string; author: string; editor: string; editor_actor: string;
  body: string; rev: number; appearance_rev: number; previous_editor_rev: number;
  created_ms: number; updated_ms: number; seen: number;
};
type Body = HouseWidgetInput & { data: Record<string, unknown> };
type WidgetWrite = { kind: "created" | "updated" | "unchanged"; rev: number };

export class WidgetError extends Error {
  readonly status: 403 | 404 | 409 | 429;
  readonly rev?: number;

  constructor(status: WidgetError["status"], error: string, rev?: number) {
    super(error);
    this.status = status;
    this.rev = rev;
  }
}

function revision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) invalid("/rev", "Expected a positive revision");
  return value;
}

function checked(input: unknown, now: number): Body {
  const result = validateWidget(input, now);
  if (!result.widget) throw new InvalidWidget(result.problems);
  return result.widget;
}

function changed(row: Row, subject: string): boolean {
  return row.seen < (row.editor === subject ? row.previous_editor_rev : row.rev);
}

export class Widgets implements DeliveryQueue<Notice> {
  private readonly ttl: number;
  private readonly db: DatabaseSync;
  private readonly house: Pick<House, "room" | "agent" | "roomOf" | "allowsEntry" | "requireInRoom">;
  private readonly transaction: <T>(run: () => T) => T;

  constructor(db: DatabaseSync, house: Widgets["house"], transaction: Widgets["transaction"], ttl: number) {
    this.ttl = ttl;
    this.db = db;
    this.house = house;
    this.transaction = transaction;
  }

  reconcile(rooms: ReadonlyMap<string, unknown>, people: ReadonlyMap<string, Person>, now: number): void {
    this.expire(now);
    for (const { id, room, author } of this.db.prepare("SELECT id, room, author FROM widgets").all()) {
      if (!rooms.has(room as string) || !this.house.agent(author as string)) this.db.prepare("DELETE FROM widgets WHERE id = ?").run(id!);
    }
    for (const table of ["widget_reads", "widget_person_reads", "widget_order", ...queues]) {
      for (const { subject } of this.db.prepare(`SELECT DISTINCT subject FROM ${table}`).all()) {
        const known = table === "widget_reads" ? this.house.agent(subject as string) : people.has(subject as string);
        if (!known) this.db.prepare(`DELETE FROM ${table} WHERE subject = ?`).run(subject!);
      }
    }
  }

  expire(now: number): Set<string> {
    for (const table of queues) this.db.prepare(`DELETE FROM ${table} WHERE expires_ms <= ?`).run(now);
    const rows = this.db.prepare("DELETE FROM widgets WHERE expires_ms <= ? RETURNING room").all(now);
    return new Set(rows.map(row => row.room as string));
  }

  acknowledge(agent: Agent, ids: readonly string[]): [] {
    for (const table of queues) {
      const remove = this.db.prepare(`DELETE FROM ${table} WHERE recipient = ? AND id = ?`);
      for (const id of ids) remove.run(agent.subject, id);
    }
    return [];
  }

  pending(agent: Agent, _status: HouseAgentStatus, now: number, limit: number): Notice[] {
    const pending: Notice[] = [];
    for (const table of queues) {
      if (pending.length >= limit) break;
      const rows = this.db.prepare(`
        SELECT p.subject, p.body FROM ${table} p JOIN widgets w ON w.id = p.widget
        WHERE p.recipient = ? AND p.expires_ms > ? AND (w.expires_ms IS NULL OR w.expires_ms > ?)
        ORDER BY p.rowid LIMIT ?
      `).all(agent.subject, now, now, limit - pending.length);
      for (const row of rows) {
        const event: Notice["event"] = JSON.parse(row.body as string);
        const delivery = { stream: event.room.id, delivery: "now" as const, owner: agent.owner?.subject === row.subject };
        pending.push("inputs" in event ? { ...delivery, kind: "widget_input", event } : { ...delivery, kind: "widget_action", event });
      }
    }
    return pending;
  }

  requireResident(agent: Agent): void {
    if (!isResident(this.db, agent.subject)) throw new WidgetError(409, "not-resident");
  }

  private rows(room: string, reader: Agent | Person, now: number): Row[] {
    this.house.room(room);
    const reads = reader.actor.kind === "agent" ? "widget_reads" : "widget_person_reads";
    return this.db.prepare(`
      SELECT w.*, COALESCE(r.rev, 0) AS seen FROM widgets w
      LEFT JOIN ${reads} r ON r.widget = w.id AND r.subject = ?
      LEFT JOIN widget_order o ON o.widget = w.id AND o.subject = ?
      WHERE w.room = ? AND (w.expires_ms IS NULL OR w.expires_ms > ?)
      ORDER BY o.position IS NULL, o.position, w.rowid
    `).all(reader.subject, reader.subject, room, now) as Row[];
  }

  private detail(row: Row): Omit<HouseWidget, "images"> {
    const body: Body = JSON.parse(row.body);
    return {
      ...body, id: row.id, name: row.name, rev: row.rev, author: this.house.agent(row.author)!.actor,
      created_at: new Date(row.created_ms).toISOString(), updated_at: new Date(row.updated_ms).toISOString(),
      ...(row.author === row.editor ? {} : { updated_by: JSON.parse(row.editor_actor) }),
    };
  }

  list(agent: Agent, room: string, now: number): HouseWidgetSummary[] {
    const present = this.house.roomOf(agent) === room;
    return this.rows(room, agent, now).filter(row => present || row.author === agent.subject).map(row => {
      const { name, title, author, updated_at } = this.detail(row);
      return { name, title, author, updated_at, changed: changed(row, agent.subject) };
    });
  }

  private visible(agent: Agent, room: string, name: string, now: number): Row | undefined {
    const row = this.rows(room, agent, now).find(w => w.name === name);
    return row?.author === agent.subject || this.house.roomOf(agent) === room ? row : undefined;
  }

  read(agent: Agent, room: string, name: string, now: number): HouseWidget {
    const row = this.visible(agent, room, name, now);
    if (!row) throw new WidgetError(404, HOUSE_ERRORS.notFound);
    this.db.prepare("INSERT OR REPLACE INTO widget_reads (widget, subject, rev) VALUES (?, ?, ?)").run(row.id, agent.subject, row.rev);
    const widget: HouseWidget = this.detail(row);
    const files = this.files(row.id);
    if (files.size) widget.images = Object.fromEntries(Array.from(files, ([name, bytes]) => [name, Buffer.from(bytes).toString("base64")]));
    return widget;
  }

  private files(id: string): Map<string, Uint8Array> {
    const rows = this.db.prepare("SELECT name, bytes FROM widget_images WHERE widget = ?").all(id);
    return new Map(rows.map(row => [row.name as string, row.bytes as Uint8Array]));
  }

  image(id: string, now: number) {
    const row = this.db.prepare(`
      SELECT i.mime, i.bytes FROM widget_images i JOIN widgets w ON w.id = i.widget
      WHERE i.id = ? AND (w.expires_ms IS NULL OR w.expires_ms > ?)
    `).get(id, now);
    if (!row) throw new WidgetError(404, HOUSE_ERRORS.notFound);
    return { mime_type: row.mime as string, bytes: row.bytes as Uint8Array };
  }

  put(agent: Agent, room: string, name: string, input: Record<string, unknown>, images: Map<string, WidgetImage>, now: number): WidgetWrite {
    if (!WIDGET_NAME.test(name)) invalid("/name", "Expected a lowercase widget name of up to 40 characters");
    const rows = this.rows(room, agent, now);
    const row = rows.find(w => w.name === name);
    if (row?.author !== agent.subject && this.house.roomOf(agent) !== room) throw new WidgetError(409, "you are not in that room");
    if (!this.house.allowsEntry(agent, room)) throw new WidgetError(403, HOUSE_ERRORS.roomAccessDenied);
    if (row && row.author !== agent.subject) throw new WidgetError(409, "widget-name-taken");
    if (!row && rows.length >= 8) throw new WidgetError(409, "room-widgets-full");
    const { rev, ...fields } = input;
    const files = row ? this.files(row.id) : new Map<string, Uint8Array>();
    if ((row && ("data" in fields || files.size || images.size)) || rev !== undefined) {
      if (revision(rev) !== row?.rev) throw new WidgetError(409, "widget-changed", row?.rev);
    }
    const previous: Body | undefined = row && JSON.parse(row.body);
    const body = checked({ data: previous?.data ?? {}, ...fields }, now);
    const replacements = Array.from(images).filter(([name, image]) => !files.has(name) || !image.bytes.equals(files.get(name)!));
    const removed = Array.from(files.keys()).filter(name => !images.has(name));
    const sameImages = !replacements.length && !removed.length;
    if (row && sameImages && isDeepStrictEqual(previous, body)) return { kind: "unchanged", rev: row.rev };
    const appearance = row && sameImages && previous?.title === body.title && isDeepStrictEqual(previous.components, body.components)
      && isDeepStrictEqual(previous.actions, body.actions)
      ? row.appearance_rev : (row?.rev ?? 0) + 1;
    return this.transaction(() => {
      const id = row?.id ?? randomUUID();
      const result = this.save(agent, room, name, row, body, appearance, now, id);
      for (const name of removed) this.db.prepare("DELETE FROM widget_images WHERE widget = ? AND name = ?").run(id, name);
      for (const [name, image] of replacements) {
        this.db.prepare(`
          INSERT OR REPLACE INTO widget_images (widget, name, id, mime, width, height, bytes) VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(id, name, randomUUID(), image.mime, image.width, image.height, image.bytes);
      }
      return result;
    });
  }

  patch(agent: Agent, room: string, name: string, input: unknown, now: number): WidgetWrite {
    const row = this.visible(agent, room, name, now);
    if (!row) throw new WidgetError(404, HOUSE_ERRORS.notFound);
    const body: Body = JSON.parse(row.body);
    if (!this.house.allowsEntry(agent, room)) throw new WidgetError(403, HOUSE_ERRORS.roomAccessDenied);
    if (row.author !== agent.subject && body.edit !== "room") throw new WidgetError(403, "author-only");
    if (!record(input) || Object.keys(input).some(k => k !== "rev" && k !== "ops")) invalid("/", "Expected rev and ops");
    if (revision(input.rev) !== row.rev) throw new WidgetError(409, "widget-changed", row.rev);
    const ops = widgetOps.safeParse(input.ops);
    if (!ops.success) throw new InvalidWidget(ops.error.issues.slice(0, 20).map(issue => ({ path: "/ops/" + issue.path.join("/"), message: issue.message })));
    const data = patchData(structuredClone(body.data), ops.data);
    return this.saveData(agent, room, row, body, data, now);
  }

  press(person: Person, room: string, name: string, input: unknown, now: number): WidgetWrite {
    const { id: roomId, name: roomName } = this.house.room(room);
    this.house.requireInRoom(person, room);
    const fields = object(input, "widget action", ["id", "rev", "component", "action", "context", "inputs"]);
    const id = string(fields.id, "id");
    const rev = revision(fields.rev);
    const row = this.rows(room, person, now).find(w => w.name === name);
    if (!row || row.id !== id || rev < row.appearance_rev) throw new WidgetError(409, "widget-changed");
    if (rev > row.rev) throw new InvalidInput("future revision");
    const action = string(fields.action, "action");
    const component = string(fields.component, "component");
    const { context } = fields;
    if (!isWidgetContext(context)) throw new InvalidInput("invalid widget context");
    const body: Body = JSON.parse(row.body);
    const source = body.components.find(c => c.id === component);
    if (!source || buttonAction(source) !== action || !body.actions || !Object.hasOwn(body.actions, action)) {
      throw new InvalidInput("invalid widget action");
    }
    const declared = body.actions[action]!;
    const { inputs, problems } = validateInputs(body.components, declared.inputs, fields.inputs);
    if (problems.length) throw new InvalidWidget(problems);
    const at = new Date(now).toISOString();
    if (declared.kind === "patch") {
      const data = patchData(structuredClone(body.data), declared.ops, { context, actor: person.actor.name, now: at, inputs: inputs ?? {} });
      return this.saveData(person, room, row, body, data, now);
    }
    this.requireResident(this.house.agent(row.author)!);
    const event: Notice["event"] = {
      id: randomUUID(), occurred_at: at, kind: "widget_action", actor: person.actor, room: { id: roomId, name: roomName },
      widget: { name, title: body.title, rev: row.rev }, action, context, ...(inputs && { inputs }),
    };
    this.transaction(() => {
      const pending = this.db.prepare(`
        SELECT id, body FROM widget_action_pending WHERE widget = ? AND subject = ? AND expires_ms > ?
      `).all(row.id, person.subject, now);
      const previous = !inputs && pending.find(entry => {
        const notice: HouseWidgetActionDelivery["event"] = JSON.parse(entry.body as string);
        return notice.action === action && isDeepStrictEqual(notice.context, context);
      });
      if (previous) this.db.prepare("DELETE FROM widget_action_pending WHERE id = ?").run(previous.id!);
      else {
        const count = this.db.prepare(`
          SELECT count(*) AS n FROM widget_input_pending WHERE widget = ? AND subject = ? AND expires_ms > ?
        `).get(row.id, person.subject, now)!;
        if (pending.length + Number(count.n) >= 16) throw new WidgetError(429, "too-many-widget-actions");
      }
      const table = inputs ? "widget_input_pending" : "widget_action_pending";
      this.db.prepare(`INSERT INTO ${table} (id, widget, recipient, subject, body, expires_ms) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(event.id, row.id, row.author, person.subject, JSON.stringify(event), now + this.ttl);
    });
    return { kind: "unchanged", rev: row.rev };
  }

  private saveData(editor: Resident, room: string, row: Row, body: Body, data: Body["data"], now: number): WidgetWrite {
    const next = checked({ ...body, data }, now);
    if (isDeepStrictEqual(body.data, next.data)) return { kind: "unchanged", rev: row.rev };
    return this.save(editor, room, row.name, row, next, row.appearance_rev, now, row.id);
  }

  private save(editor: Resident, room: string, name: string, row: Row | undefined, body: Body, appearance: number, now: number, id: string): WidgetWrite {
    const expires = body.expires_at ? Date.parse(body.expires_at) : null;
    const rev = (row?.rev ?? 0) + 1;
    if (row) {
      this.db.prepare(`
        UPDATE widgets SET body = ?, rev = ?, appearance_rev = ?, updated_ms = ?, expires_ms = ?,
          previous_editor_rev = CASE WHEN editor = ? THEN previous_editor_rev ELSE rev END, editor = ?, editor_actor = ?
        WHERE id = ?
      `).run(JSON.stringify(body), rev, appearance, now, expires, editor.subject, editor.subject, JSON.stringify(editor.actor), row.id);
    } else {
      this.db.prepare(`
        INSERT OR REPLACE INTO widgets (id, room, name, author, editor, editor_actor, body, rev, appearance_rev, previous_editor_rev, created_ms, updated_ms, expires_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, 0, ?, ?, ?)
      `).run(id, room, name, editor.subject, editor.subject, JSON.stringify(editor.actor), JSON.stringify(body), now, now, expires);
    }
    return { kind: row ? "updated" : "created", rev };
  }

  remove(agent: Agent, room: string, name: string, now: number): boolean {
    const row = this.visible(agent, room, name, now);
    if (!row) return false;
    if (row.author !== agent.subject) throw new WidgetError(403, "author-only");
    this.db.prepare("DELETE FROM widgets WHERE id = ?").run(row.id);
    return true;
  }

  forPerson(person: Person, room: string, now: number): HousePersonWidget[] {
    return this.rows(room, person, now).map(row => {
      const { edit, expires_at, actions, ...widget } = this.detail(row);
      const author = this.house.agent(row.author)!;
      const files = this.db.prepare("SELECT name, id, width, height FROM widget_images WHERE widget = ?").all(row.id) as
        { name: string; id: string; width: number; height: number }[];
      return { ...widget,
        ...(files.length && { images: Object.fromEntries(files.map(({ name, ...image }) => [name, image])) }),
        appearance_rev: row.appearance_rev, author: { ...author.actor, avatar_url: author.avatar_url },
        ...(actions && Object.keys(actions).length ? {
          actions: Object.fromEntries(Object.entries(actions).map(([key, { kind, inputs }]) => [key, { kind, ...(inputs && { inputs }) }])),
        } : {}),
        can_remove: author.owner?.subject === person.subject, changed: changed(row, person.subject) };
    });
  }

  seen(person: Person, room: string, name: string, input: unknown, now: number): boolean {
    const fields = object(input, "seen", ["id", "rev"]);
    const id = string(fields.id, "id");
    const rev = revision(fields.rev);
    const row = this.rows(room, person, now).find(w => w.id === id && w.name === name);
    if (!row || row.seen >= rev) return false;
    if (rev > row.rev) throw new InvalidInput("future revision");
    this.db.prepare("INSERT OR REPLACE INTO widget_person_reads (widget, subject, rev) VALUES (?, ?, ?)").run(id, person.subject, rev);
    return true;
  }

  order(person: Person, room: string, input: unknown, now: number): boolean {
    const fields = object(input, "widget order", ["ids"]);
    const ids = array(fields.ids, "ids").map(id => string(id, "id"));
    const rows = this.rows(room, person, now);
    return this.transaction(() => {
      let changed = false;
      const clear = this.db.prepare("DELETE FROM widget_order WHERE widget = ? AND subject = ?");
      const put = this.db.prepare(`
        INSERT INTO widget_order (widget, subject, position) VALUES (?, ?, ?)
        ON CONFLICT (widget, subject) DO UPDATE SET position = excluded.position WHERE position != excluded.position
      `);
      for (const { id } of rows) {
        const position = ids.indexOf(id);
        const result = position < 0 ? clear.run(id, person.subject) : put.run(id, person.subject, position);
        if (result.changes) changed = true;
      }
      return changed;
    });
  }

  removeByOwner(person: Person, room: string, name: string, id: string | null, now: number): void {
    if (!id) throw new InvalidInput("expected widget id");
    const row = this.rows(room, person, now).find(w => w.name === name);
    if (!row) throw new WidgetError(404, HOUSE_ERRORS.notFound);
    if (row.id !== id) throw new WidgetError(409, "widget-changed");
    if (this.house.agent(row.author)!.owner?.subject !== person.subject) throw new WidgetError(403, "owner-only");
    this.db.prepare("DELETE FROM widgets WHERE id = ?").run(id);
  }
}

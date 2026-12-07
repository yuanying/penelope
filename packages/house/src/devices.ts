import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { HouseApnsRegistrationRequest, HouseAppDevicesResponse } from "@penelope/contract";

import type { Person } from "./config.ts";

export const SESSION_SCHEMA = `
  ALTER TABLE person_profile ADD COLUMN github_user_id INTEGER;
  CREATE TABLE person_sessions (
    token_hash TEXT PRIMARY KEY NOT NULL,
    subject TEXT NOT NULL REFERENCES person_profile(subject),
    expires_ms INTEGER NOT NULL
  );
  CREATE INDEX person_sessions_by_subject ON person_sessions (subject);
  PRAGMA user_version = 3;
`;

export const DEVICE_SCHEMA = `
  CREATE TABLE app_devices (
    id TEXT PRIMARY KEY NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    subject TEXT NOT NULL REFERENCES person_profile(subject),
    name TEXT NOT NULL,
    created_ms INTEGER NOT NULL,
    last_used_ms INTEGER
  );
  CREATE INDEX app_devices_by_subject ON app_devices (subject, created_ms DESC);
  PRAGMA user_version = 7;
`;

export const PUSH_SCHEMA = `
  CREATE TABLE app_push (
    id TEXT PRIMARY KEY NOT NULL,
    device_id TEXT NOT NULL UNIQUE REFERENCES app_devices(id),
    environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
    device_token TEXT NOT NULL,
    public_key TEXT NOT NULL,
    UNIQUE (environment, device_token)
  );
  PRAGMA user_version = 8;
`;

const DEVICE_USE_INTERVAL_MS = 5 * 60_000;

export type PersonSession = { kind: "cookie"; id: string; person: Person; expires: number };
export type DeviceCredential = { kind: "bearer"; id: string; person: Person };
export type PersonCredential = PersonSession | DeviceCredential;
export type PushRegistration = HouseApnsRegistrationRequest & { id: string };

export class Devices {
  private readonly db: DatabaseSync;
  private readonly people: ReadonlyMap<string, Person>;
  private readonly owners: ReadonlySet<string>;
  private readonly transaction: <T>(run: () => T) => T;

  constructor(db: DatabaseSync, people: ReadonlyMap<string, Person>, owners: ReadonlySet<string>, transaction: <T>(run: () => T) => T) {
    this.db = db;
    this.people = people;
    this.owners = owners;
    this.transaction = transaction;
  }

  pinPerson(person: Person, profile: { id: number; avatar: string | null }): boolean {
    return this.db.prepare(`
      INSERT INTO person_profile (subject, github_user_id, avatar_url) VALUES (?, ?, ?)
      ON CONFLICT (subject) DO UPDATE SET github_user_id = excluded.github_user_id, avatar_url = excluded.avatar_url
      WHERE person_profile.github_user_id IS NULL OR person_profile.github_user_id = excluded.github_user_id
    `).run(person.subject, profile.id, profile.avatar).changes !== 0;
  }

  createPersonSession({ person, id, expires }: PersonSession, profile: { id: number; avatar: string | null }, now: number): boolean {
    return this.transaction(() => {
      if (!this.pinPerson(person, profile)) return false;
      this.expireSessions(now);
      this.db.prepare("INSERT INTO person_sessions (token_hash, subject, expires_ms) VALUES (?, ?, ?)").run(id, person.subject, expires);
      return true;
    });
  }

  personSession(tokenHash: string, now: number): PersonSession | undefined {
    const row = this.db.prepare("SELECT subject, expires_ms FROM person_sessions WHERE token_hash = ? AND expires_ms > ?")
      .get(tokenHash, now) as { subject: string; expires_ms: number } | undefined;
    if (!row) return;
    const person = this.people.get(row.subject);
    if (person) return { kind: "cookie", id: tokenHash, person, expires: row.expires_ms };
  }

  revokePersonSession(tokenHash: string): void {
    this.db.prepare("DELETE FROM person_sessions WHERE token_hash = ?").run(tokenHash);
  }

  createAppDevice(person: Person, githubId: number, tokenHash: string, name: string, now: number): boolean {
    if (!this.owners.has(person.subject)) return false;
    return this.db.prepare(`
      INSERT INTO app_devices (id, token_hash, subject, name, created_ms)
      SELECT ?, ?, subject, ?, ? FROM person_profile WHERE subject = ? AND github_user_id = ?
    `).run(randomUUID(), tokenHash, name, now, person.subject, githubId).changes !== 0;
  }

  appDevice(tokenHash: string): DeviceCredential | undefined {
    const row = this.db.prepare("SELECT id, subject FROM app_devices WHERE token_hash = ?")
      .get(tokenHash) as { id: string; subject: string } | undefined;
    if (!row) return;
    const person = this.people.get(row.subject);
    // Ownership changes only at startup; check it again even after reconciliation.
    if (person && this.owners.has(person.subject)) return { kind: "bearer", id: row.id, person };
  }

  noteDeviceUse(id: string, now: number): void {
    this.db.prepare(`
      UPDATE app_devices SET last_used_ms = ? WHERE id = ? AND (last_used_ms IS NULL OR last_used_ms <= ?)
    `).run(now, id, now - DEVICE_USE_INTERVAL_MS);
  }

  appDevices(person: Person, locationSenderId: string | undefined): HouseAppDevicesResponse {
    const rows = this.db.prepare(`
      SELECT id, name, created_ms, last_used_ms FROM app_devices WHERE subject = ?
      ORDER BY created_ms DESC, rowid DESC
    `).all(person.subject) as { id: string; name: string; created_ms: number; last_used_ms: number | null }[];
    return { devices: rows.map(({ id, name, created_ms, last_used_ms }) => ({
      id, name, created_at: new Date(created_ms).toISOString(),
      last_used_at: last_used_ms === null ? null : new Date(last_used_ms).toISOString(),
      location_sender: id === locationSenderId,
    })) };
  }

  registerPush(deviceId: string, { device_token, environment, public_key }: HouseApnsRegistrationRequest): void {
    this.transaction(() => {
      this.db.prepare("DELETE FROM app_push WHERE device_id = ? OR (environment = ? AND device_token = ?)")
        .run(deviceId, environment, device_token);
      this.db.prepare("INSERT INTO app_push (id, device_id, environment, device_token, public_key) VALUES (?, ?, ?, ?, ?)")
        .run(randomUUID(), deviceId, environment, device_token, public_key);
    });
  }

  unregisterPush(deviceId: string): void {
    this.db.prepare("DELETE FROM app_push WHERE device_id = ?").run(deviceId);
  }

  dropPushRegistration(id: string): void {
    this.db.prepare("DELETE FROM app_push WHERE id = ?").run(id);
  }

  pushRegistrations(person: Person): PushRegistration[] {
    if (!this.owners.has(person.subject)) return [];
    return this.db.prepare(`
      SELECT p.id, p.environment, p.device_token, p.public_key
      FROM app_push p JOIN app_devices d ON p.device_id = d.id WHERE d.subject = ?
    `).all(person.subject) as PushRegistration[];
  }

  revokeAppDevice(person: Person, id: string): boolean {
    return this.transaction(() => this.deleteAppDevices(person.subject, id));
  }

  private deleteAppDevices(subject: string, id: string | null = null): boolean {
    this.db.prepare(`
      DELETE FROM app_push WHERE device_id IN (SELECT id FROM app_devices WHERE subject = ? AND (? IS NULL OR id = ?))
    `).run(subject, id, id);
    return this.db.prepare("DELETE FROM app_devices WHERE subject = ? AND (? IS NULL OR id = ?)")
      .run(subject, id, id).changes !== 0;
  }

  reconcile(now: number): void {
    for (const { subject } of this.db.prepare("SELECT subject FROM person_profile").all()) {
      if (!this.people.has(subject as string)) {
        this.db.prepare("DELETE FROM person_sessions WHERE subject = ?").run(subject!);
        this.db.prepare("UPDATE person_profile SET avatar_url = NULL WHERE subject = ?").run(subject!);
      }
    }
    this.expireSessions(now);
    const deviceOwners = this.db.prepare("SELECT DISTINCT subject FROM app_devices").all() as { subject: string }[];
    for (const { subject } of deviceOwners) {
      if (!this.owners.has(subject)) this.deleteAppDevices(subject);
    }
  }

  private expireSessions(now: number): void {
    this.db.prepare("DELETE FROM person_sessions WHERE expires_ms <= ?").run(now);
  }
}

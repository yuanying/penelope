import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";

import type { HouseConversationViewRequest, HousePersonFloor, HousePersonView, HouseStreamEvents } from "@penelope/contract";

import type { Person } from "./config.ts";
import { Conflict, House, type PersonEvent, type PersonCredential } from "./house.ts";

const KEEPALIVE_MS = 25_000;
const VIEW_LEASE_MS = 30_000;

type Conversation = NonNullable<HouseConversationViewRequest["conversation"]>;

type Stream = {
  credential: PersonCredential;
  response: ServerResponse;
  snapshot: string;
  view?: { stream: string; until: number };
};

type CredentialKey = Pick<PersonCredential, "kind" | "id">;

function sameCredential(a: CredentialKey, b: CredentialKey): boolean {
  return a.kind === b.kind && a.id === b.id;
}

export class People {
  private readonly house: House;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly streams = new Map<string, Stream>();
  private readonly timer: NodeJS.Timeout;
  private keepaliveAt: number;
  private closed = false;

  constructor(house: House, now: () => number, log: (line: string) => void) {
    this.house = house;
    this.now = now;
    this.log = log;
    this.keepaliveAt = now() + KEEPALIVE_MS;
    this.timer = setInterval(() => this.background(() => this.tick()), 1_000).unref();
  }

  close(): void {
    this.closed = true;
    clearInterval(this.timer);
    for (const { response } of this.streams.values()) response.destroy();
    this.streams.clear();
  }

  view(credential: PersonCredential, floor = this.floor()): HousePersonView {
    const { person } = credential;
    const now = this.now();
    const location_sharing = this.house.locationSharing(credential, now);
    const outing_chat = this.house.outingChat(person);
    return {
      ...this.house.floorFor(person, floor, now), you: this.house.identity(person),
      direct: this.house.directAvailability(person, now, location_sharing?.outing?.companions ?? []), unread: this.house.unreadOf(person),
      ...(location_sharing ? { location_sharing } : {}),
      ...(outing_chat ? { outing_chat } : {}),
    };
  }

  connect(credential: PersonCredential, response: ServerResponse): void {
    if (this.closed) throw new Conflict("house is closing");
    const connection = randomUUID();
    const stream = { credential, response, snapshot: "" };
    this.streams.set(connection, stream);
    response.once("close", () => this.background(() => this.disconnect(connection)));
    response.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
    });
    const house = this.view(credential);
    stream.snapshot = JSON.stringify(house);
    this.send(stream, "ready", { connection, house });
    this.publish();
  }

  requireConnection(credential: PersonCredential, connection: string | undefined): Stream {
    const stream = connection ? this.streams.get(connection) : undefined;
    if (!stream || !sameCredential(stream.credential, credential) || !this.active(stream)) throw new Conflict("connection-required");
    return stream;
  }

  setForeground(credential: PersonCredential, connection: string | undefined, conversation: Conversation | null): void {
    const active = this.requireConnection(credential, connection);
    if (conversation === null) delete active.view;
    else active.view = { stream: this.house.conversationStream(credential.person, conversation), until: this.now() + VIEW_LEASE_MS };
  }

  isForeground(person: Person, conversation: Conversation): boolean {
    const stream = this.house.conversationStream(person, conversation);
    const now = this.now();
    for (const active of this.streams.values()) {
      if (active.credential.person.subject === person.subject && active.view?.stream === stream &&
          active.view.until > now && this.active(active)) return true;
    }
    return false;
  }

  revokeDevice(person: Person, id: string): void {
    if (this.house.revokeAppDevice(person, id)) this.revoke({ kind: "bearer", id });
  }

  revoke(credential: CredentialKey): void {
    for (const [id, stream] of this.streams) {
      if (!sameCredential(stream.credential, credential)) continue;
      this.streams.delete(id);
      stream.response.destroy();
    }
    this.publish();
  }

  publish(events: PersonEvent[] = []): void {
    if (this.streams.size === 0) return;
    const floor = this.floor();
    for (const stream of this.streams.values()) {
      if (!this.active(stream)) continue;
      const { person } = stream.credential;
      for (const event of events) {
        if ("room" in event) this.send(stream, "room", event);
        else if ("dm" in event && event.dm.owner_id === person.actor.id) this.send(stream, "dm", event);
        else if ("outing" in event && event.outing.owner_id === person.actor.id) this.send(stream, "outing", event);
      }
      const snapshot = JSON.stringify(this.view(stream.credential, floor));
      if (stream.snapshot === snapshot) continue;
      stream.snapshot = snapshot;
      this.write(stream, `event: house\ndata: ${snapshot}\n\n`);
    }
  }

  private disconnect(connection: string): void {
    if (this.streams.delete(connection)) this.publish();
  }

  private active({ response, credential }: Stream): boolean {
    return !response.destroyed && !response.writableEnded && (credential.kind === "bearer" || credential.expires > this.now());
  }

  private floor(): HousePersonFloor {
    const connected = new Set<string>();
    for (const stream of this.streams.values()) {
      if (this.active(stream)) connected.add(stream.credential.person.subject);
    }
    return this.house.personFloor(this.now(), connected);
  }

  private tick(): void {
    const now = this.now();
    for (const [id, stream] of this.streams) {
      if (stream.view && stream.view.until <= now) delete stream.view;
      if (this.active(stream)) continue;
      stream.response.destroy();
      this.disconnect(id);
    }
    this.publish(this.house.expire(now));
    if (now < this.keepaliveAt) return;
    this.keepaliveAt = now + KEEPALIVE_MS;
    for (const stream of this.streams.values()) this.write(stream, ": keepalive\n\n");
  }

  private background(task: () => void): void {
    try {
      task();
    } catch (error) {
      this.log(`house: presence update failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private send<K extends keyof HouseStreamEvents>(stream: Stream, kind: K, data: HouseStreamEvents[K]): void {
    this.write(stream, `event: ${kind}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  private write(stream: Stream, frame: string): void {
    if (!this.active(stream)) return;
    if (stream.response.writableLength > 1024 * 1024) stream.response.destroy();
    else stream.response.write(frame);
  }
}

import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";

import { HOUSE_ERRORS, type HouseCamera, type HouseCameraPoseRef, type HouseCameraViewRequest, type HouseConversationRef,
  type HousePersonFloor, type HousePersonView, type HouseStreamEvents } from "@penelope/contract";

import type { ApprovalNotice } from "./approvals.ts";
import type { Person } from "./config.ts";
import { Conflict, House, type PersonStreamEvent, type PersonCredential, type ReactionChange } from "./house.ts";
import { reactionStateFor } from "./reactions.ts";
import type { CameraDemand } from "./stock.ts";

const KEEPALIVE_MS = 25_000;
const VIEW_LEASE_MS = 30_000;

type CameraView = { conversation: HouseConversationRef; viewId: string; waiting: HouseCameraPoseRef[]; until: number; snapshot: string };

type Stream = {
  credential: PersonCredential;
  response: ServerResponse;
  snapshot: string;
  generation: number;
  view?: { stream: string; until: number };
  camera?: CameraView;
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
    const stream: Stream = { credential, response, snapshot: "", generation: 0 };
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
    if (!stream || !sameCredential(stream.credential, credential) || !this.active(stream)) throw new Conflict(HOUSE_ERRORS.connectionRequired);
    return stream;
  }

  publishWidgets(room_id: string, personal?: { person: Person; connection: string | undefined }): void {
    for (const [id, stream] of this.streams) {
      if (personal && (id === personal.connection || stream.credential.person.subject !== personal.person.subject)) continue;
      if (this.active(stream)) this.send(stream, "widgets", { room_id });
    }
  }

  setForeground(credential: PersonCredential, connection: string | undefined, conversation: HouseConversationRef | null): void {
    const active = this.requireConnection(credential, connection);
    if (conversation === null) delete active.view;
    else active.view = { stream: this.house.conversationStream(credential.person, conversation), until: this.now() + VIEW_LEASE_MS };
  }

  setCamera(credential: PersonCredential, connection: string | undefined, request: HouseCameraViewRequest): HouseCamera | undefined {
    const stream = this.requireConnection(credential, connection);
    if (request.conversation === null) {
      delete stream.camera;
      this.publishCamera();
      return;
    }
    const now = this.now();
    const { person } = credential;
    this.house.conversationStream(person, request.conversation);
    stream.camera = { conversation: request.conversation, viewId: request.view_id, waiting: request.waiting ?? [],
      until: now + VIEW_LEASE_MS, snapshot: "" };
    return this.publishCamera(stream, now);
  }

  isForeground(person: Person, conversation: HouseConversationRef): boolean {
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

  publish(events: (PersonStreamEvent | ApprovalNotice)[] = []): void {
    this.publishCamera();
    if (this.streams.size === 0) return;
    const floor = this.floor();
    const updates = events.map((event) => event.kind === "speech"
      ? [event, this.house.reactionSnapshot(event.seq)] as const : [event, undefined] as const);
    for (const stream of this.streams.values()) {
      if (!this.active(stream)) continue;
      const { person } = stream.credential;
      for (const [event, snapshot] of updates) {
        if (event.kind === "approvals") {
          if (event.owner === person.subject) this.send(stream, "approvals", {});
          continue;
        }
        const update = snapshot === undefined ? event : { ...event, ...reactionStateFor(snapshot, person.subject) };
        if ("room" in update) this.send(stream, "room", update);
        else if ("dm" in update && update.dm.owner_id === person.actor.id) this.send(stream, "dm", update);
        else if ("outing" in update && update.outing.owner_id === person.actor.id) this.send(stream, "outing", update);
      }
      const snapshot = JSON.stringify(this.view(stream.credential, floor));
      if (stream.snapshot === snapshot) continue;
      stream.snapshot = snapshot;
      this.write(stream, `event: house\ndata: ${snapshot}\n\n`);
    }
  }

  publishApprovals(owner: string): void {
    for (const stream of this.streams.values()) {
      if (stream.credential.person.subject === owner && this.active(stream)) this.send(stream, "approvals", {});
    }
  }

  publishReaction({ audience, update, snapshot }: ReactionChange): void {
    for (const stream of this.streams.values()) {
      const { subject } = stream.credential.person;
      if ((audience === null || audience === subject) && this.active(stream)) {
        this.send(stream, "reaction", { ...update, ...reactionStateFor(snapshot, subject) });
      }
    }
  }

  private publishCamera(replyTo?: Stream, now = this.now()): HouseCamera | undefined {
    const demand: CameraDemand = new Map();
    let reply: HouseCamera | undefined;
    for (const stream of this.streams.values()) {
      const { camera, credential: { person } } = stream;
      if (!camera) continue;
      if (camera.until <= now || !this.active(stream)) {
        delete stream.camera;
        continue;
      }
      const candidates = this.house.cameraResidents(person, camera.conversation, now);
      for (const { subject, resident } of candidates) {
        const waiting = demand.get(subject) ?? new Set<string>();
        for (const { agent_id, pose_id } of camera.waiting) {
          if (agent_id === resident.id && resident.stand?.named_poses.some(({ pose }) => pose.id === pose_id)) waiting.add(pose_id);
        }
        demand.set(subject, waiting);
      }
      const residents = candidates.map(({ resident }) => resident);
      const snapshot = JSON.stringify(residents);
      if (stream === replyTo) reply = this.cameraSnapshot(stream, camera, residents, now);
      else if (snapshot !== camera.snapshot) this.send(stream, "camera", this.cameraSnapshot(stream, camera, residents, now));
      camera.snapshot = snapshot;
    }
    this.house.setCameraDemand(demand);
    return reply;
  }

  private cameraSnapshot(stream: Stream, camera: CameraView, residents: HouseCamera["residents"], now: number): HouseCamera {
    return { conversation: camera.conversation, view_id: camera.viewId, generation: ++stream.generation,
      checked_at: new Date(now).toISOString(), valid_until: new Date(camera.until).toISOString(), residents };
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
    for (const room of this.house.widgets.expire(now)) this.publishWidgets(room);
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

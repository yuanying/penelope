import type { HouseApnsBadgePayload, HouseApnsConversation } from "@penelope/contract";

import { ApnsClient, type ApnsSend, approvalPayload, publicKeyOf, speechPayload } from "./apns.ts";
import type { NewApproval } from "./approvals.ts";
import type { Person } from "./config.ts";
import type { PushRegistration } from "./devices.ts";
import type { House, PersonEvent } from "./house.ts";
import type { People } from "./people.ts";

type Speech = Extract<PersonEvent, { kind: "speech" }>;
type Alert = { event: Speech; conversation: HouseApnsConversation } | { approval: NewApproval; now: number };
type Notification = { priority: 5 | 10; body: (key: Buffer) => string | undefined };

export class Push {
  private readonly house: House;
  private readonly people: People;
  private readonly origin: string;
  private readonly apns: ApnsClient;
  private readonly log: (line: string) => void;
  private readonly send: ApnsSend;
  private closed = false;

  constructor(house: House, people: People, origin: string, apns: ApnsClient, log: (line: string) => void, send = apns.send) {
    this.house = house;
    this.people = people;
    this.origin = origin;
    this.apns = apns;
    this.log = log;
    this.send = send;
  }

  speech(event: PersonEvent): void {
    if (event.kind !== "speech") return;
    let conversation: HouseApnsConversation;
    let recipients: string[];
    if ("room" in event) {
      conversation = { kind: "room", room_id: event.room.id, room_name: event.room.name };
      recipients = event.to;
    } else if ("outing" in event) {
      conversation = { kind: "outing" };
      recipients = [event.outing.owner_id];
    } else {
      conversation = { kind: "dm", agent_id: event.dm.agent_id };
      recipients = [event.dm.owner_id];
    }
    for (const id of recipients) {
      if (id === event.actor.id) continue;
      const person = this.house.person(id);
      if (person) this.deliver(person, { event, conversation });
    }
  }

  approval(request: NewApproval, now: number): void {
    this.deliver(request.owner, { approval: request, now });
  }

  badge(person: Person): void {
    this.deliver(person);
  }

  close(): void {
    this.closed = true;
    this.apns.close();
  }

  private deliver(person: Person, alert?: Alert): void {
    if (this.closed) return;
    try {
      const registrations = this.house.devices.pushRegistrations(person);
      if (registrations.length === 0) return;
      const notification = this.notification(person, alert);
      for (const registration of registrations) void this.deliverTo(registration, notification);
    } catch {
      this.log("house: APNs dispatch failed");
    }
  }

  private notification(person: Person, alert?: Alert): Notification {
    const recipient_id = person.actor.id;
    if (alert && "approval" in alert) {
      const { agent, source, expires_at } = alert.approval;
      const count = this.house.approvals.pendingCount(person, alert.now);
      return { priority: 10, body: key => approvalPayload(key, { origin: this.origin, recipient_id, count, agent, source, expires_at }) };
    }
    const { badge } = this.house.unreadOf(person);
    if (!alert || this.people.isForeground(person, alert.conversation)) {
      return { priority: 5, body: () => JSON.stringify({ aps: { badge } } satisfies HouseApnsBadgePayload) };
    }
    const { event: { id, actor, text, expression, images }, conversation } = alert;
    return {
      priority: 10,
      body: key => speechPayload(key, id, badge, {
        origin: this.origin, recipient_id, speaker_id: actor.id, speaker: actor.name, text, conversation,
        ...(expression === undefined ? {} : { expression }),
        ...(images === undefined ? {} : { images: images.length }),
      }),
    };
  }

  private async deliverTo(registration: PushRegistration, notification: Notification): Promise<void> {
    const { id, environment, device_token: token, public_key } = registration;
    let result: string;
    try {
      const key = publicKeyOf(public_key);
      if (!key) {
        this.log(`house: APNs ${id}: invalid public key`);
        return;
      }
      const body = notification.body(key);
      if (body === undefined) {
        this.log(`house: APNs ${id}: payload too large`);
        return;
      }
      const { status, reason } = await this.send({ environment, token, body, priority: notification.priority });
      const gone = status === 410 || (status === 400 && (reason === "BadDeviceToken" || reason === "DeviceTokenNotForTopic"));
      if (gone && !this.closed) this.house.devices.dropPushRegistration(id);
      const outcome = reason !== undefined && /^[A-Za-z]{1,64}$/.test(reason) ? `${status} ${reason}` : String(status);
      result = gone ? `registration rejected (${outcome})` : status === 200 ? "sent" : `rejected (${outcome})`;
    } catch {
      result = "failed";
    }
    this.log(`house: APNs ${id}: ${result}`);
  }
}

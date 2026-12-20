// The payloads the house sends to the iPhone app through APNs (docs/house/people.md).

import type { Expression } from "../expression.ts";
import type { HouseConversationRef } from "./conversation.ts";

export type HouseApnsRegistrationRequest = {
  device_token: string;
  environment: "sandbox" | "production";
  public_key: string;
};
export type HouseApnsConversation = (Extract<HouseConversationRef, { kind: "room" }> & { room_name: string })
  | Exclude<HouseConversationRef, { kind: "room" }>;
export type HouseApnsSpeechPreview = {
  origin: string;
  recipient_id: string;
  speaker_id: string;
  speaker: string;
  text: string;
  expression?: Expression;
  images?: number;
  conversation: HouseApnsConversation;
};
export type HouseApnsApprovalPreview = {
  origin: string;
  recipient_id: string;
  count: number;
  agent: string;
  source: string;
  expires_at: string;
};
export type HouseApnsEnvelope = { v: 1; epk: string; nonce: string; ct: string };
export type HouseApnsBadgePayload = { aps: { badge: number } };
export type HouseApnsSpeechPayload = {
  aps: { "mutable-content": 1; sound: "default"; badge: number; alert: { title: "Penelope"; body: "新しい発言があります" } };
  messageId: string;
  kind: "speech";
  e: HouseApnsEnvelope;
};
export type HouseApnsApprovalPayload = {
  aps: { "mutable-content": 1; sound: "default"; alert: { title: "Penelope"; body: "承認待ちがあります" } };
  messageId: string;
  kind: "approval";
  e: HouseApnsEnvelope;
};

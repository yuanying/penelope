import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  type HouseDirectEvent, type HouseEvent, houseConversationKey, houseConversationOf, type HouseOutingSpeechEvent, type HouseReactionDeliveryEvent,
} from "../src/index.ts";

const actor = { id: "fern", name: "Fern", kind: "agent" } as const;
const said = { id: "e-1", occurred_at: "2026-12-07T09:00:00Z", actor, kind: "speech", text: "Hi" } as const;
const reacted = {
  id: "r-1", occurred_at: "2026-12-07T09:01:00Z", actor: { id: "lee", name: "Lee", kind: "person" }, kind: "reaction",
  reaction: "coffee", added: true, target: { id: "e-1", occurred_at: "2026-12-07T09:00:00Z", actor, excerpt: "Hi" },
} as const;

// For each kind, an event and the delivery of a reaction to it name the same conversation.
describe("the conversation of an event", () => {
  it("is the room it was said in", () => {
    const room = { id: "living", name: "Living" };
    const event: HouseEvent = { ...said, room, to: [] };
    const reaction: HouseReactionDeliveryEvent = { ...reacted, room };
    assert.deepEqual(houseConversationOf(event), { kind: "room", room_id: "living" });
    assert.deepEqual(houseConversationOf(reaction), { kind: "room", room_id: "living" });
  });

  it("is the direct conversation with the agent", () => {
    const dm = { agent_id: "fern", owner_id: "lee" };
    const event: HouseDirectEvent = { ...said, dm };
    const reaction: HouseReactionDeliveryEvent = { ...reacted, dm };
    assert.deepEqual(houseConversationOf(event), { kind: "dm", agent_id: "fern" });
    assert.deepEqual(houseConversationOf(reaction), { kind: "dm", agent_id: "fern" });
  });

  it("is the owner's outing", () => {
    const outing = { owner_id: "lee" };
    const event: HouseOutingSpeechEvent = { ...said, outing, to: [] };
    const reaction: HouseReactionDeliveryEvent = { ...reacted, outing };
    assert.deepEqual(houseConversationOf(event), { kind: "outing" });
    assert.deepEqual(houseConversationOf(reaction), { kind: "outing" });
  });
});

describe("a conversation's key", () => {
  it("differs between conversations, and between two people's outings, even when a room is named like another kind", () => {
    const keys = [
      houseConversationKey({ kind: "room", room_id: "fern" }, "lee"),
      houseConversationKey({ kind: "room", room_id: "outing" }, "lee"),
      houseConversationKey({ kind: "dm", agent_id: "fern" }, "lee"),
      houseConversationKey({ kind: "outing" }, "lee"),
      houseConversationKey({ kind: "outing" }, "sam"),
    ];
    assert.equal(new Set(keys).size, keys.length);
  });
});

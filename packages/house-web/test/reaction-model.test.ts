import assert from "node:assert/strict";
import { it } from "node:test";

import { houseConversationKey, type HouseReactionUpdate } from "@penelope/contract";

import { type ConversationLog, EMPTY_LOG } from "../src/model/log.ts";
import { type ReactionEdits, Reactions, shownReactions } from "../src/model/reactions.ts";
import { IVY, LEE, LIVING, speech } from "./fake-house.ts";

it("shows a newer stream removal after a matching echo arrives before the write response", async (t) => {
  const event = { ...speech(LIVING, IVY, "コーヒーはいかが?"), reactions: [], reaction_version: 0 };
  const conversation = { kind: "room", room_id: LIVING.id } as const;
  const key = houseConversationKey(conversation, LEE.id);
  let state: { logs: ReadonlyMap<string, ConversationLog>; reactionEdits: ReadonlyMap<string, ReactionEdits> } = {
    logs: new Map([[key, { ...EMPTY_LOG, events: [event] }]]),
    reactionEdits: new Map(),
  };
  let finish!: () => void;
  const response = new Promise<void>((resolve) => { finish = resolve; });
  const model = new Reactions({
    view: () => ({ ...state, you: LEE, connection: "one" }),
    publish: (change) => { state = { ...state, ...change }; },
    send: () => response,
    recordAdded: () => {},
  });
  t.after(() => model.clear());

  model.react(event, "coffee");
  const echo: HouseReactionUpdate = {
    kind: "reaction", id: event.id, seq: event.seq, conversation, reaction_version: 1,
    reactions: [{ emoji: "coffee", count: 1, actors: [LEE], mine: true }],
  };
  model.receive(echo, key, "one");
  model.receive({ ...echo, reaction_version: 2, reactions: [] }, key, "one");
  finish();
  await response;

  const speechOnScreen = state.logs.get(key)?.events[0];
  assert.ok(speechOnScreen?.kind === "speech");
  assert.deepEqual(shownReactions(speechOnScreen.reactions ?? [], state.reactionEdits.get(event.id), LEE), []);
});

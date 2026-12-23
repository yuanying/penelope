import assert from "node:assert/strict";
import { test } from "node:test";

import type { ConsoleSnapshot } from "@penelope/contract";
import { Transcript } from "../src/transcript.ts";

const at = "2026-12-01T10:00:00Z";
const turn = { turn_id: "first", at };
const part = { agent: "main", turn_id: "first", block: 0, n: 4, kind: "thinking", text: "one" } as const;
const snapshot: ConsoleSnapshot = {
  name: "Penelope", agents: [], messages: [], recent: [],
  status: { sleep: { state: "awake" }, mood: null, awake_seconds: 0, sleepiness: 0 },
  live: [{ agent: "main", id: 1, activity: { ...turn, kind: "turn_start" } }], partials: [part],
};

test("a snapshot continues at its last sequence and the recorded block replaces the draft", () => {
  const view = new Transcript(snapshot);
  view.receive({ event: "partial", data: { ...part, n: 5, text: " two" } });
  assert.equal(view.rows("main").at(-1)?.text, "one two");
  view.receive({ event: "activity", data: {
    agent: "main", id: 2, activity: { ...turn, kind: "thinking", block: 0, text: "final" },
  } });
  assert.deepEqual(view.rows("main").map(row => row.text), ["first", "final"]);
});

test("a gap hides the whole draft even if the missing piece arrives later", () => {
  const view = new Transcript(snapshot);
  view.receive({ event: "partial", data: { ...part, n: 6 } });
  view.receive({ event: "partial", data: { ...part, n: 5 } });
  assert.deepEqual(view.rows("main").map(row => row.text), ["first"]);
});

test("partial_discard removes only the named block", () => {
  const view = new Transcript(snapshot);
  view.receive({ event: "partial", data: { ...part, block: 1, n: 0, text: "other" } });
  view.receive({ event: "partial_discard", data: part });
  assert.deepEqual(view.rows("main").map(row => row.text), ["first", "other"]);
});

test("a new turn removes abandoned drafts even if both end events were lost", () => {
  const view = new Transcript(snapshot);
  view.receive({ event: "activity", data: {
    agent: "main", id: 2, activity: { at, kind: "turn_start", turn_id: "second" },
  } });
  assert.deepEqual(view.rows("main").map(row => row.text), ["first", "second"]);
});

test("words move from acceptance time to the last turn that received them", () => {
  const view = new Transcript({ ...snapshot, partials: [] });
  view.receive({ event: "message", data: { seq: 7, text: "hello", at: "2026-12-01T10:00:01Z", turn_id: null } });
  view.receive({ event: "activity", data: {
    agent: "main", id: 2, activity: { ...turn, at: "2026-12-01T10:00:02Z", kind: "message", text: "reply" },
  } });
  assert.deepEqual(view.rows("main").map(row => row.text), ["first", "hello", "reply"]);
  view.receive({ event: "turn_closed", data: { agent: "main", turn_id: "first", console_seqs: [7] } });
  view.receive({ event: "activity", data: {
    agent: "main", id: 3, activity: { at, kind: "turn_start", turn_id: "second" },
  } });
  view.receive({ event: "turn_closed", data: { agent: "main", turn_id: "second", console_seqs: [7] } });
  assert.deepEqual(view.rows("main").map(row => row.text), ["first", "reply", "second", "hello"]);
});

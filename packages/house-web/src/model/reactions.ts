import { HOUSE_ERRORS, HOUSE_REACTION_LIMIT_PER_USER, type HouseActor, houseConversationKey, houseConversationOf, type HouseConversationRef, type HouseReactionGroup, type HouseReactionUpdate } from "@penelope/contract";

import { type Api, Refused } from "./api.ts";
import { type ConversationLog, EMPTY_LOG, resetReactions, type Speech, withReaction } from "./log.ts";

export type ReactionFailure = { emoji: string; added: boolean; reason: "limit" | "gone" | "failed" | "offline" };
export type ReactionEdits = { desired: ReadonlyMap<string, boolean>; failure?: ReactionFailure };

type ReactionSnapshot = {
  logs: ReadonlyMap<string, ConversationLog>;
  reactionEdits: ReadonlyMap<string, ReactionEdits>;
};

type ReactionIO = {
  view: () => ReactionSnapshot & { connection: string | undefined; you: HouseActor | undefined };
  publish: (change: Partial<ReactionSnapshot>) => void;
  send: Api["react"];
  recordAdded: (emoji: string) => void;
};

type ReactionOperation = {
  wanted: boolean;
  connection: string;
  awaiting?: ReturnType<typeof setTimeout>;
  echoed: boolean;
  sent: boolean;
  unseenOpposite: boolean;
};

const REACTION_ECHO_MS = 2_000;

export class Reactions {
  private readonly pending = new Map<string, Map<string, ReactionOperation>>();
  private readonly io: ReactionIO;

  constructor(io: ReactionIO) {
    this.io = io;
  }

  readonly react = (speech: Speech, emoji: string, added?: boolean): void => {
    const { connection, you, logs, reactionEdits } = this.io.view();
    if (connection === undefined || !you) return;
    const conversation = houseConversationOf(speech);
    const key = houseConversationKey(conversation, you.id);
    const current = logs.get(key)?.events.find(({ id }) => id === speech.id);
    if (current?.kind !== "speech" || current.reactionsStale || current.reactions === undefined) return;
    const visible = shownReactions(current.reactions, reactionEdits.get(speech.id), you);
    const mine = isMine(visible, emoji);
    const wanted = added ?? !mine;
    if (wanted === mine || (wanted && visible.filter((group) => group.mine).length >= HOUSE_REACTION_LIMIT_PER_USER)) return;
    let operations = this.pending.get(speech.id);
    if (!operations) this.pending.set(speech.id, operations = new Map());
    const pending = operations.get(emoji);
    if (pending && pending.awaiting === undefined) {
      pending.wanted = wanted;
      pending.connection = connection;
      this.publishEdits(speech.id, null);
      return;
    }
    clearTimeout(pending?.awaiting);
    const operation: ReactionOperation = {
      wanted, sent: wanted, connection, echoed: false, unseenOpposite: pending?.connection === connection,
    };
    operations.set(emoji, operation);
    this.publishEdits(speech.id, null);
    void this.flush(conversation, key, speech.id, emoji, operation);
  };

  readonly dismiss = (id: string): void => this.publishEdits(id, null);

  receive(update: HouseReactionUpdate, key: string, connection: string): void {
    const { logs } = this.io.view();
    const log = logs.get(key) ?? EMPTY_LOG;
    const next = withReaction(log, update);
    if (next === log) return;
    let settled = false;
    for (const [emoji, operation] of this.pending.get(update.id) ?? []) {
      if (operation.connection !== connection) continue;
      if (operation.sent !== isMine(update.reactions, emoji)) {
        operation.unseenOpposite = false;
        continue;
      }
      if (operation.unseenOpposite) continue;
      operation.echoed = true;
      if (operation.awaiting !== undefined) {
        this.remove(update.id, emoji);
        settled = true;
      }
    }
    this.io.publish({ logs: new Map(logs).set(key, next) });
    if (settled) this.publishEdits(update.id);
  }

  reconnect(): ReactionSnapshot {
    const { logs, reactionEdits } = this.io.view();
    const refreshed = new Map([...logs].map(([key, log]) => [key, resetReactions(log)]));
    for (const [id, operations] of this.pending) {
      for (const [emoji, operation] of operations) if (operation.awaiting !== undefined) this.remove(id, emoji);
    }
    const failures = new Map<string, ReactionEdits>();
    for (const [id, { failure }] of reactionEdits) {
      if (failure) failures.set(id, { desired: new Map(), failure });
    }
    return { logs: refreshed, reactionEdits: failures };
  }

  clear(): void {
    for (const operations of this.pending.values()) {
      for (const operation of operations.values()) clearTimeout(operation.awaiting);
    }
    this.pending.clear();
  }

  private publishEdits(id: string, failure?: ReactionFailure | null): void {
    const { connection, reactionEdits } = this.io.view();
    const desired = new Map<string, boolean>();
    for (const [emoji, operation] of this.pending.get(id) ?? []) {
      if (connection === undefined || operation.connection === connection) desired.set(emoji, operation.wanted);
    }
    const edits = new Map(reactionEdits);
    const notice = failure === undefined ? reactionEdits.get(id)?.failure : failure;
    if (desired.size || notice) edits.set(id, { desired, ...(notice && { failure: notice }) });
    else edits.delete(id);
    this.io.publish({ reactionEdits: edits });
  }

  private remove(id: string, emoji: string): void {
    const operations = this.pending.get(id);
    clearTimeout(operations?.get(emoji)?.awaiting);
    operations?.delete(emoji);
    if (!operations?.size) this.pending.delete(id);
  }

  private async flush(conversation: HouseConversationRef, key: string, id: string, emoji: string, operation: ReactionOperation): Promise<void> {
    for (;;) {
      const { wanted: added, connection } = operation;
      if (this.io.view().connection !== connection) {
        this.remove(id, emoji);
        this.publishEdits(id, { emoji, added, reason: "offline" });
        return;
      }
      operation.sent = added;
      operation.echoed = false;
      let failure: ReactionFailure | undefined;
      try {
        await this.io.send(conversation, id, emoji, added);
        if (added) this.io.recordAdded(emoji);
      } catch (error) {
        const reason = error instanceof Refused && error.code === HOUSE_ERRORS.reactionLimit ? "limit"
          : error instanceof Refused && error.status === 404 ? "gone" : "failed";
        failure = { emoji, added, reason };
      }
      if (this.pending.get(id)?.get(emoji) !== operation) return;
      if (operation.wanted !== added || operation.connection !== connection) {
        operation.unseenOpposite = !failure && !operation.echoed && operation.connection === connection;
        continue;
      }
      const { connection: active, logs } = this.io.view();
      const event = logs.get(key)?.events.find((event) => event.id === id);
      const mine = event?.kind === "speech" && isMine(event.reactions, emoji);
      const reconnected = active !== undefined && active !== connection;
      if (failure || reconnected || operation.echoed || (!operation.unseenOpposite && mine === added)) this.remove(id, emoji);
      // A no-op returns 204 without a stream echo. Expire the edit so it cannot mask the house's state indefinitely.
      else operation.awaiting = setTimeout(() => {
        this.remove(id, emoji);
        this.publishEdits(id);
      }, REACTION_ECHO_MS);
      this.publishEdits(id, failure);
      return;
    }
  }
}

function isMine(reactions: readonly HouseReactionGroup[] | undefined, emoji: string): boolean {
  return reactions?.some((group) => group.emoji === emoji && group.mine) ?? false;
}

export function shownReactions(reactions: readonly HouseReactionGroup[], edits: ReactionEdits | undefined, you: HouseActor): readonly HouseReactionGroup[] {
  if (!edits?.desired.size) return reactions;
  const groups = new Map(reactions.map((group) => [group.emoji, group]));
  for (const [emoji, mine] of edits.desired) {
    const group = groups.get(emoji);
    if (mine === (group?.mine ?? false)) continue;
    const actors = mine ? [...(group?.actors ?? []), you] : group!.actors.filter(({ kind, id }) => kind !== you.kind || id !== you.id);
    if (actors.length) groups.set(emoji, { emoji, mine, count: actors.length, actors });
    else groups.delete(emoji);
  }
  return [...groups.values()];
}

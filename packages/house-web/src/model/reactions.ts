import type { HouseActor, HouseReactionGroup } from "@penelope/contract";

export type ReactionFailure = { emoji: string; added: boolean; reason: "limit" | "gone" | "failed" | "offline" };
export type ReactionEdits = { desired: ReadonlyMap<string, boolean>; failure?: ReactionFailure };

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

import { isDeepStrictEqual } from "node:util";

import {
  type Outfit, type OutfitRef, type OutfitsResponse, type PhotoStatus, type Pose, type PoseDraft, type PosesResponse, type Sampled, type WardrobeCatalog,
  type WardrobeGiftListResponse, type WardrobeGiftPayload, type WardrobeGiftRequest, type WardrobeGiftResponse,
  type WardrobeResponse, type WardrobeView, WARDROBE_NAMED_POSES_MAX, WARDROBE_OUTFITS_MAX, WARDROBE_POSES_MAX,
} from "@penelope/contract";

import { transaction } from "./db.ts";
import { HttpError } from "./http.ts";
import { MemoryGit } from "./memory-git.ts";
import type { Memory } from "./memory.ts";
import { outfitChanges } from "./outfit-changes.ts";
import { SourcesWriteError } from "./sources.ts";
import { APPEARANCE, AVATAR_YAML_MAX, digest, outfitRef, PARAMS, poseDigest, sha } from "./wardrobe-format.ts";
import { blob, type ImportBlock, migrateWardrobe } from "./wardrobe-migration.ts";
import type { WardrobeKind, WardrobeState, WardrobeStore } from "./wardrobe-store.ts";

type OutfitDraft = Pick<Outfit, "name" | "prompt">;
type OutfitWriter = { by: "self"; wear?: boolean } | { by: "owner"; trial?: () => Buffer };
type Figure = { revision: string; digest?: string };
type GiftResult = { added: boolean; outfit: WardrobeGiftResponse };
type Change<T> = { result: T; save?: (hash: string | null) => void; sample?: Buffer; removeSample?: string };
type Snapshot = {
  status: PhotoStatus;
  list: WardrobeResponse;
  catalog?: WardrobeCatalog;
  samples: Set<string>;
  itemSamples: Record<WardrobeKind, Map<string, string>>;
};
const empty = (): Snapshot => ({
  status: { avatar_revision: null, outfit: null, wardrobe_view: null },
  list: { avatar_revision: null, figure_revision: null, wearing: null, outfits: [], poses: [] },
  samples: new Set(), itemSamples: { outfits: new Map(), poses: new Map() },
});

export class Wardrobe {
  private readonly git: MemoryGit;
  private snapshot = empty();
  private figure?: Figure;
  private avatarTree: string | null = null;
  private blocked?: ImportBlock;
  private changed = () => {};
  private readonly memory: Memory;
  private readonly store: WardrobeStore;
  private readonly defaults: readonly string[];
  private readonly log: (line: string) => void;

  constructor(memory: Memory, dir: string, store: WardrobeStore, defaults: readonly string[], log: (line: string) => void) {
    this.memory = memory;
    this.store = store;
    this.defaults = defaults;
    this.log = log;
    this.git = new MemoryGit(dir);
    memory.afterCommit(() => this.refresh());
  }

  async start(): Promise<void> {
    this.store.collect();
    await this.memory.serialize(() => this.refresh());
  }

  onChange(changed: () => void): void { this.changed = changed; }

  retryMigration(): Promise<void> {
    return this.store.migration()?.memory_cleared_at ? Promise.resolve() : this.memory.serialize(() => this.refresh());
  }

  private async refresh(): Promise<void> {
    try {
      const head = await this.git.head();
      await this.refreshFigure(head);
      this.blocked = undefined;
      if (head && this.figure && !this.store.migration()?.memory_cleared_at) {
        try {
          this.blocked = await migrateWardrobe(this.memory, this.git, this.store, head, this.defaults, this.log, () => this.publish());
        } catch {
          this.log("wardrobe: could not finish migration");
        }
        await this.refreshFigure(await this.git.head());
      }
    } catch {
      this.figure = undefined;
      this.avatarTree = null;
      this.log("wardrobe: could not read the committed figure");
      this.publish();
    }
  }

  private async refreshFigure(head: string | null): Promise<void> {
    const tree = head === null ? null : await this.git.avatarTree(head);
    if (tree === this.avatarTree) return;
    let figure: Figure | undefined;
    if (head && tree) {
      const entries = await this.git.treeObjects(head, [APPEARANCE, PARAMS]);
      const appearance = entries.get(APPEARANCE);
      if (appearance?.mode === "100644" || appearance?.mode === "100755") {
        const params = entries.get(PARAMS);
        const [body, settings] = await Promise.all([blob(this.git, appearance, AVATAR_YAML_MAX), blob(this.git, params, AVATAR_YAML_MAX)]);
        figure = { revision: tree, ...(body && (!params || settings) ? { digest: digest(sha(body), settings ? sha(settings) : null) } : {}) };
      }
    }
    this.avatarTree = tree;
    this.figure = figure;
    this.publish(true);
  }

  private publish(treeChanged = false): void {
    const previous = this.snapshot.status.avatar_revision;
    const state = this.store.state();
    if (!state || !this.figure) {
      this.snapshot = empty();
    } else {
      const { wearing, outfits, poses } = state;
      const figure_revision = this.figure.revision;
      const avatar_revision = digest(figure_revision, state);
      const current = outfits.find(({ item }) => item.id === wearing);
      const outfit = current ? outfitRef(current.item) : null;
      const sampled = <T>(entry: { item: T; sample: string | null }): Sampled<T> => ({ ...entry.item, sample: entry.sample !== null });
      const list = { avatar_revision, figure_revision, wearing, outfits: outfits.map(sampled), poses: poses.map(sampled) };
      const ref = <T extends { id: string; name: string }>({ item: { id, name }, sample }: { item: T; sample: string | null }) => ({ id, name, ...(sample ? { sample } : {}) });
      const figure = this.figure.digest;
      const wardrobe_view: WardrobeView | null = figure ? {
        ...(current?.sample ? { outfit_sample: current.sample } : {}),
        named_poses: poses.filter(({ item }) => item.named).map((entry) => {
          const { full_only, faceless, moods } = entry.item;
          return { ...ref(entry), full_only, ...(faceless ? { faceless } : moods ? { moods } : {}) };
        }),
        source: {
          figure,
          outfits: Object.fromEntries(outfits.map(({ item }) => [item.id, digest(item.prompt)])),
          poses: Object.fromEntries(poses.map(({ item }) => [item.id, {
            digest: poseDigest(item), named: item.named, full_only: item.full_only,
            ...(item.faceless ? { faceless: true as const } : item.moods ? { moods: item.moods } : {}),
          }])),
        },
      } : null;
      const catalog = { avatar_revision, outfits: outfits.map(ref), poses: poses.map(({ item: { id, name } }) => ({ id, name })) };
      const samplesOf = (items: { item: { id: string }; sample: string | null }[]) =>
        new Map(items.flatMap(({ item, sample }) => sample ? [[item.id, sample]] : []));
      this.snapshot = { status: { avatar_revision, outfit, wardrobe_view }, list, catalog,
        samples: new Set([...outfits, ...poses].flatMap(({ sample }) => sample ? [sample] : [])),
        itemSamples: { outfits: samplesOf(outfits), poses: samplesOf(poses) },
      };
    }
    if (treeChanged || previous !== this.snapshot.status.avatar_revision) this.changed();
  }

  status(): PhotoStatus { return this.snapshot.status; }
  list(): WardrobeResponse { return this.snapshot.list; }
  poses(): PosesResponse { return { outfit: this.status().outfit, poses: this.list().poses }; }
  outfits(): OutfitsResponse {
    if (!this.figure) throw new HttpError(409, "no-figure");
    if (!this.snapshot.catalog) throw this.unavailable();
    return { wearing: this.status().outfit, outfits: this.list().outfits };
  }
  catalog(): WardrobeCatalog | undefined { return this.snapshot.catalog; }
  changes(query: URLSearchParams) { return outfitChanges(this.store.db, query); }

  trialSource(): { figure: string; worn?: Outfit } {
    if (!this.figure) throw new HttpError(409, "no-figure");
    if (!this.snapshot.catalog) throw this.unavailable();
    const { figure, worn } = this.source();
    if (!figure) throw new HttpError(409, "figure-unreadable");
    return { figure, worn };
  }

  source(): { figure?: string; worn?: Outfit } {
    const figure = this.status().wardrobe_view?.source.figure;
    const { outfits, wearing } = this.list();
    return { figure, worn: outfits.find(({ id }) => id === wearing) };
  }

  async sample(hash: string): Promise<Buffer | undefined> {
    if (!this.snapshot.samples.has(hash)) return;
    const bytes = await this.store.sample(hash);
    if (this.snapshot.samples.has(hash)) return bytes;
  }

  async itemSample(kind: WardrobeKind, id: string): Promise<Buffer | undefined> {
    const hash = this.snapshot.itemSamples[kind].get(id);
    if (!hash) return;
    const bytes = await this.sample(hash);
    if (this.snapshot.itemSamples[kind].get(id) === hash) return bytes;
  }

  addOutfit(input: OutfitDraft & { id?: string }, writer: OutfitWriter): Promise<Sampled<Outfit>> {
    return this.change((state) => {
      const id = newId(state.outfits, "outfit", input.id);
      if (state.outfits.length >= WARDROBE_OUTFITS_MAX) throw new HttpError(409, "full");
      const item: Outfit = { id, name: input.name, prompt: input.prompt, by: writer.by };
      const sample = writer.by === "owner" ? writer.trial?.() : undefined;
      return { result: { ...item, sample: sample !== undefined }, sample, save: (hash) => {
        this.store.insertOutfit(item, hash);
        if (writer.by === "self" && (writer.wear || state.outfits.length === 0)) this.store.wear(item);
      } };
    });
  }

  editOutfit(id: string, { name, prompt }: OutfitDraft, trial?: () => Buffer): Promise<Sampled<Outfit>> {
    return this.change((state) => {
      const entry = state.outfits.find(({ item }) => item.id === id);
      if (!entry) throw new HttpError(404, "not-found");
      const item = { ...entry.item, name, prompt };
      return edit(entry, item, item.prompt !== entry.item.prompt, trial, (hash) => this.store.updateOutfit(item, hash));
    });
  }

  async listGifts(): Promise<WardrobeGiftListResponse> {
    if (this.list().avatar_revision === null) await this.retryMigration();
    if (!this.figure) throw new HttpError(409, "no-figure");
    const { avatar_revision, wearing, outfits } = this.list();
    if (avatar_revision === null) throw new HttpError(503, "wardrobe unavailable");
    return { wearing, outfits: outfits.map(({ sample: _, ...outfit }) => outfit) };
  }

  giveOutfit(input: WardrobeGiftRequest, from: string, notify: (gift: WardrobeGiftPayload, at: string) => void): Promise<GiftResult> {
    return this.change<GiftResult>((state) => {
      const known = state.outfits.find(({ item }) => item.by === "gift" && item.from === from && item.prompt === input.prompt);
      if (known) return { result: { added: false, outfit: outfitRef(known.item) } };
      const id = newId(state.outfits, "outfit", input.id);
      if (state.outfits.length >= WARDROBE_OUTFITS_MAX) throw new HttpError(409, "full");
      const outfit = { id, name: input.name, prompt: input.prompt };
      return { result: { added: true, outfit: outfitRef(outfit) }, save: () => {
        const at = this.store.insertOutfit({ ...outfit, by: "gift", from });
        notify({ kind: "outfit_added", outfit, from }, at);
      } };
    }, "gift");
  }

  wear(id: string): Promise<{ wearing: OutfitRef }> {
    return this.change((state) => {
      const item = state.outfits.find(({ item }) => item.id === id)?.item;
      if (!item) throw new HttpError(404, "not-found");
      const result = { wearing: outfitRef(item) };
      return state.wearing === id ? { result } : { result, save: () => this.store.wear(item) };
    });
  }

  addPose(input: PoseDraft & { id?: string }, by: Pose["by"], trial?: () => Buffer): Promise<Sampled<Pose>> {
    return this.change((state) => {
      const { id: requested, named = false, full_only = false, shape = "portrait", ...rest } = input;
      const id = newId(state.poses, "pose", requested);
      if (state.poses.length >= WARDROBE_POSES_MAX || (named && state.poses.filter(({ item }) => item.named).length >= WARDROBE_NAMED_POSES_MAX)) throw new HttpError(409, "full");
      const item: Pose = { ...rest, id, named, full_only, shape, by };
      const sample = trial?.();
      return { result: { ...item, sample: sample !== undefined }, sample, save: (hash) => this.store.insertPose(item, hash) };
    });
  }

  editPose(id: string, input: PoseDraft, trial?: () => Buffer): Promise<Sampled<Pose>> {
    return this.change((state) => {
      const entry = state.poses.find(({ item }) => item.id === id);
      if (!entry) throw new HttpError(404, "not-found");
      const { named = false, full_only = false, shape = "portrait", ...rest } = input;
      if (named && !entry.item.named && state.poses.filter(({ item }) => item.named).length >= WARDROBE_NAMED_POSES_MAX) {
        throw new HttpError(409, "full");
      }
      const item: Pose = { ...rest, id, named, full_only, shape, by: entry.item.by };
      return edit(entry, item, poseDigest(item) !== poseDigest(entry.item), trial, (hash) => this.store.updatePose(item, hash));
    });
  }

  remove(kind: WardrobeKind, id: string): Promise<void> {
    return this.change((state) => {
      const entry = state[kind].find(({ item }) => item.id === id);
      if (!entry) return { result: undefined };
      if (kind === "outfits" && state.wearing === id) throw new HttpError(409, "outfit-worn");
      return { result: undefined, save: () => this.store.remove(kind, id), removeSample: entry.sample ?? undefined };
    });
  }

  putSample(kind: WardrobeKind, id: string, bytes: Buffer, drawn: string): Promise<void> {
    return this.change((state) => {
      const entry = state[kind].find(({ item }) => item.id === id);
      if (!entry) throw new HttpError(404, "not-found");
      const current = kind === "outfits" ? digest(entry.item.prompt) : poseDigest(entry.item);
      if (current !== drawn) throw new HttpError(409, "stale-source");
      return entry.sample ? { result: undefined } :
        { result: undefined, sample: bytes, save: (hash) => this.store.setSample(kind, id, hash!) };
    });
  }

  private unavailable(): HttpError {
    return this.blocked ? new HttpError(409, this.blocked) : new HttpError(500, "wardrobe unavailable");
  }

  private change<T>(plan: (state: WardrobeState) => Change<T>, caller?: "gift"): Promise<T> {
    return this.memory.serialize(async () => {
      if (!this.figure || !this.store.migration()?.memory_cleared_at) await this.refresh();
      if (!this.figure) throw new HttpError(409, "no-figure");
      const state = this.store.state();
      if (!state) throw caller === "gift" ? new HttpError(503, "wardrobe unavailable") : this.unavailable();
      const { result, save, sample, removeSample } = plan(state);
      if (!save) return result;
      let hash: string | null = null;
      try {
        if (sample) hash = this.store.putFile(sample);
        transaction(this.store.db, () => save(hash));
      } catch (error) {
        if (hash) this.store.forget(hash);
        if (error instanceof SourcesWriteError) {
          this.log("wardrobe: could not write the gift notice to sources");
          throw new HttpError(503, "wardrobe unavailable");
        }
        this.log("wardrobe: could not save an operation");
        throw new HttpError(500, "wardrobe could not be saved");
      }
      this.publish();
      if (removeSample) this.store.forget(removeSample);
      return result;
    });
  }
}

function edit<T>(entry: { item: T; sample: string | null }, item: T, redraw: boolean, trial: (() => Buffer) | undefined,
  update: (hash: string | null) => void): Change<Sampled<T>> {
  if (!redraw && trial) throw new HttpError(400, "invalid-request");
  const retained = redraw ? null : entry.sample;
  const sample = trial?.();
  const result = { ...item, sample: retained !== null || sample !== undefined };
  if (isDeepStrictEqual(item, entry.item)) return { result };
  return { result, sample, save: (hash) => update(hash ?? retained), removeSample: redraw ? entry.sample ?? undefined : undefined };
}

function newId(entries: { item: { id: string } }[], prefix: "outfit" | "pose", requested?: string): string {
  const ids = new Set(entries.map(({ item }) => item.id));
  if (requested !== undefined) {
    if (ids.has(requested)) throw new HttpError(409, "exists");
    return requested;
  }
  let n = 1;
  while (ids.has(`${prefix}-${n}`)) n++;
  return `${prefix}-${n}`;
}

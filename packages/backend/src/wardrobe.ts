import { readFile } from "node:fs/promises";
import path from "node:path";

import {
  HOUSE_WARDROBE_CATALOG_MAX_BYTES, type HousePhotoStatus, type HouseWardrobeCatalog, type HouseWardrobeView, type Outfit, type OutfitRef, type Pose, type PoseDraft, type PosesResponse,
  type Sampled, type WardrobeResponse, WARDROBE_NAMED_POSES_MAX, WARDROBE_OUTFITS_MAX, WARDROBE_POSES_MAX, WARDROBE_SAMPLE_MAX_BYTES,
} from "@penelope/contract";

import { findAvatarSource } from "./avatar.ts";
import { HttpError } from "./http.ts";
import { MemoryGit, type TreeEntry } from "./memory-git.ts";
import { type Author, type Memory, MemoryPathConflict } from "./memory.ts";
import {
  APPEARANCE, AVATAR_YAML_MAX, digest, fields, legacyWardrobe, outfitRef, outfits, PARAMS, poseDigest, POSES, poses,
  sha, WARDROBE, wearing, yaml,
} from "./wardrobe-format.ts";
import { sampleWebp } from "./wardrobe-webp.ts";

type Kind = "outfits" | "poses";
type Snapshot = {
  head: string | null;
  hasWardrobe: boolean;
  status: HousePhotoStatus;
  list: WardrobeResponse;
  catalog?: HouseWardrobeCatalog;
  sampleFiles: Map<string, { entry: TreeEntry; hash: string }>;
  samples: Map<string, TreeEntry>;
};
type Edit = { file: string; replacement: { bytes: Buffer; executable: boolean } | null };
type Plan<T> = { result: T; edits?: Edit[] };
type Source = { figure: string; outfit: string; outfitId: string };

const emptyList = (): WardrobeResponse => ({ wearing: null, outfits: [], poses: [] });
const empty = (head: string | null, avatar_revision: string | null): Snapshot => ({
  head, hasWardrobe: false, status: { avatar_revision, outfit: null, wardrobe_view: null }, list: emptyList(),
  sampleFiles: new Map(), samples: new Map(),
});
const samplePath = (kind: Kind, id: string) => `avatar/${kind === "outfits" ? "wardrobe" : "poses"}/${id}.webp`;
const write = (file: string, bytes: Buffer): Edit => ({ file, replacement: { bytes, executable: false } });

export class Wardrobe {
  readonly git: MemoryGit;
  private snapshot = empty(null, null);
  private readFailed = false;
  private readonly memory: Memory;
  private readonly owner: Author | undefined;
  private readonly log: (line: string) => void;

  constructor(memory: Memory, dir: string, owner: Author | undefined, log: (line: string) => void) {
    this.memory = memory;
    this.owner = owner;
    this.log = log;
    this.git = new MemoryGit(dir);
  }

  async migrate(defaults: readonly string[], chosen?: string): Promise<void> {
    const head = await this.git.head();
    if (!head || !(await this.git.tree(head, [APPEARANCE])).has(APPEARANCE)) return;
    // Poses can be installed even if a hand edit prevents migrating the outfit.
    for (const migration of ["outfits", "poses"] as const) {
      try {
        await this.memory.editPaths(["Avatar: wardrobe"], undefined, async ({ head, clean }) => {
          const file = migration === "outfits" ? WARDROBE : POSES;
          const entries = await this.git.tree(head, [APPEARANCE, file]);
          if (!entries.has(APPEARANCE) || entries.has(file)) return { result: undefined };
          await clean(migration === "outfits" ? [APPEARANCE, WARDROBE] : [POSES]);
          if (migration === "outfits") {
            const original = await this.blob(entries.get(APPEARANCE), AVATAR_YAML_MAX);
            if (!original) throw new Error("appearance too large");
            const source = chosen === undefined ? undefined : findAvatarSource(chosen, defaults);
            const base = source === undefined ? undefined : await readFile(path.join(source, "wardrobe.yaml")).catch(() => undefined);
            const converted = legacyWardrobe(original, base && outfits(base)?.items);
            return { result: undefined, edits: [
              write(WARDROBE, converted.wardrobe),
              ...(!converted.appearance.equals(original) ? [write(APPEARANCE, converted.appearance)] : []),
            ] };
          }
          for (const dir of defaults) {
            try {
              const bytes = await readFile(path.join(dir, "poses.yaml"));
              if (!poses(bytes)) throw new Error("invalid base poses");
              return { result: undefined, edits: [write(POSES, bytes)] };
            } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
          }
          return { result: undefined };
        }, this.log);
      } catch {
        this.log(`wardrobe: skipped ${migration} migration; the input changed, was unreadable, or could not be committed`);
      }
    }
  }

  async refresh(): Promise<boolean> {
    const previous = this.snapshot;
    let head: string | null = null;
    let revision: string | null = null;
    try {
      head = await this.git.head();
      revision = head === null ? null : await this.git.avatarTree(head);
      if (!this.readFailed && revision === previous.status.avatar_revision) {
        this.snapshot = { ...previous, head };
        return false;
      }
      this.snapshot = head && revision ? await this.read(head, revision) : empty(head, revision);
      this.readFailed = false;
    } catch {
      this.readFailed = true;
      this.log("wardrobe: could not read the committed avatar");
      this.snapshot = empty(head, revision);
    }
    return previous.status.avatar_revision !== this.snapshot.status.avatar_revision || previous.status.wardrobe_view !== this.snapshot.status.wardrobe_view;
  }

  private async read(head: string, revision: string): Promise<Snapshot> {
    const state = empty(head, revision);
    const entries = await this.git.tree(head, ["avatar"]);
    const appearance = entries.get(APPEARANCE);
    if (!appearance) return state;
    const [outfitBytes, poseBytes] = await Promise.all([this.blob(entries.get(WARDROBE), AVATAR_YAML_MAX), this.blob(entries.get(POSES), AVATAR_YAML_MAX)]);
    const wardrobe = outfitBytes && outfits(outfitBytes);
    const current = wearing(wardrobe);
    const poseList = poseBytes && poses(poseBytes);
    const files = [
      ...(wardrobe?.items.map(({ id }) => samplePath("outfits", id)) ?? []),
      ...(poseList?.items.map(({ id }) => samplePath("poses", id)) ?? []),
    ].flatMap((file) => {
      const entry = entries.get(file);
      return entry && entry.bytes <= WARDROBE_SAMPLE_MAX_BYTES ? [[file, entry] as const] : [];
    });
    for (let i = 0; i < files.length; i += 8) {
      const batch = files.slice(i, i + 8);
      const blobs = await this.git.blobs(batch.map(([, entry]) => entry));
      for (const [file, entry] of batch) {
        const bytes = blobs.get(entry.id);
        if (bytes && sampleWebp(bytes)) state.sampleFiles.set(file, { entry, hash: sha(bytes) });
      }
    }
    const hasSample = (kind: Kind, id: string) => state.sampleFiles.has(samplePath(kind, id));
    state.hasWardrobe = entries.has(WARDROBE);
    state.list = {
      wearing: current?.id ?? null,
      outfits: wardrobe?.items.map((item) => ({ ...item, sample: hasSample("outfits", item.id) })) ?? [],
      poses: poseList?.items.map((item) => ({ ...item, sample: hasSample("poses", item.id) })) ?? [],
    };
    state.status = { avatar_revision: revision, outfit: current ? outfitRef(current) : null, wardrobe_view: null };
    if (!wardrobe || (entries.has(POSES) && !poseList)) return state;
    const params = entries.get(PARAMS);
    const [figureBytes, paramsBytes] = await Promise.all([this.blob(appearance, AVATAR_YAML_MAX), this.blob(params, AVATAR_YAML_MAX)]);
    if (!figureBytes || (params && !paramsBytes)) return state;
    const sample = (kind: Kind, id: string): { sample?: string } => {
      const file = state.sampleFiles.get(samplePath(kind, id));
      if (!file) return {};
      state.samples.set(file.hash, file.entry);
      return { sample: file.hash };
    };
    const named = state.list.poses.filter((item) => item.named);
    if (wardrobe.items.length > WARDROBE_OUTFITS_MAX || state.list.poses.length > WARDROBE_POSES_MAX || named.length > WARDROBE_NAMED_POSES_MAX) return state;
    const outfitSample = current ? sample("outfits", current.id).sample : undefined;
    const view: HouseWardrobeView = {
      ...(outfitSample === undefined ? {} : { outfit_sample: outfitSample }),
      named_poses: named.map(({ id, name, full_only, faceless, moods }) => ({
        id, name, full_only, ...(faceless ? { faceless } : moods ? { moods } : {}), ...sample("poses", id),
      })),
      source: {
        figure: digest(sha(figureBytes), paramsBytes ? sha(paramsBytes) : null),
        outfits: Object.fromEntries(wardrobe.items.map((item) => [item.id, digest(item.prompt)])),
        poses: Object.fromEntries(state.list.poses.map((pose) => [pose.id, {
          digest: poseDigest(pose), named: pose.named, full_only: pose.full_only,
          ...(pose.faceless ? { faceless: true as const } : pose.moods ? { moods: pose.moods } : {}),
        }])),
      },
    };
    state.status = { avatar_revision: revision, outfit: state.status.outfit, wardrobe_view: view };
    const catalog: HouseWardrobeCatalog = {
      avatar_revision: revision,
      outfits: wardrobe.items.map(({ id, name }) => ({ id, name, ...sample("outfits", id) })),
      poses: state.list.poses.map(({ id, name }) => ({ id, name })),
    };
    if (Buffer.byteLength(JSON.stringify(catalog)) <= HOUSE_WARDROBE_CATALOG_MAX_BYTES) state.catalog = catalog;
    return state;
  }

  status(): HousePhotoStatus { return this.snapshot.status; }
  head(): string | null { return this.snapshot.head; }
  list(): WardrobeResponse { return this.snapshot.hasWardrobe ? this.snapshot.list : emptyList(); }
  poses(): PosesResponse { return { outfit: this.status().outfit, poses: this.snapshot.list.poses }; }
  catalog(): HouseWardrobeCatalog | undefined { return this.snapshot.catalog; }
  sample(hash: string): Promise<Buffer | undefined> { return this.blob(this.snapshot.samples.get(hash), WARDROBE_SAMPLE_MAX_BYTES); }

  source(): Source | undefined {
    const { outfit, wardrobe_view } = this.status();
    const digest = outfit && wardrobe_view?.source.outfits[outfit.id];
    if (outfit && wardrobe_view && digest) return { outfitId: outfit.id, outfit: digest, figure: wardrobe_view.source.figure };
  }

  poseSample(id: string): Promise<Buffer | undefined> {
    return this.blob(this.snapshot.sampleFiles.get(samplePath("poses", id))?.entry, WARDROBE_SAMPLE_MAX_BYTES);
  }

  async blob(entry: TreeEntry | undefined, max: number): Promise<Buffer | undefined> {
    return entry && entry.bytes <= max ? (await this.git.blobs([entry])).get(entry.id) : undefined;
  }

  private async hasSample(entry: TreeEntry | undefined): Promise<boolean> {
    const bytes = await this.blob(entry, WARDROBE_SAMPLE_MAX_BYTES);
    return bytes !== undefined && sampleWebp(bytes);
  }

  addOutfit(input: Omit<Outfit, "id"> & { id?: string; wear?: boolean }): Promise<Sampled<Outfit>> {
    return this.change("add outfit", "self", async (entries, clean) => {
      await clean([WARDROBE]);
      const list = await this.outfitList(entries);
      const id = newId(list.raw, "outfit", input.id);
      if (list.raw.length >= WARDROBE_OUTFITS_MAX) throw new HttpError(409, "full");
      const item = { id, name: input.name, prompt: input.prompt };
      const file = samplePath("outfits", id);
      return { result: { ...item, sample: await this.hasSample(entries.get(file)) }, edits: [write(WARDROBE, yaml({
        ...list.fields, wearing: input.wear || list.items.length === 0 ? id : list.wearing, outfits: [...list.raw, item],
      }))] };
    });
  }

  wear(id: string): Promise<{ wearing: OutfitRef }> {
    return this.change("wear", "self", async (entries, clean) => {
      await clean([WARDROBE]);
      const list = await this.outfitList(entries);
      const item = list.items.find((entry) => entry.id === id);
      if (!item) throw new HttpError(404, "not-found");
      return { result: { wearing: outfitRef(item) }, ...(list.wearing === id ? {} : { edits: [write(WARDROBE, yaml({ ...list.fields, wearing: id }))] }) };
    });
  }

  addPose(input: PoseDraft & { id?: string }, by: "self" | "owner", trial?: (source: Source | undefined) => Buffer): Promise<Sampled<Pose>> {
    return this.change("add pose", by, async (entries, clean) => {
      await clean([POSES]);
      const list = await this.poseList(entries);
      const id = newId(list.raw, "pose", input.id);
      const { named = false, full_only = false, shape = "portrait", ...rest } = input;
      if (list.raw.length >= WARDROBE_POSES_MAX || (named && list.items.filter((item) => item.named).length >= WARDROBE_NAMED_POSES_MAX)) throw new HttpError(409, "full");
      const item: Pose = { ...rest, id, named, full_only, shape, by };
      const file = samplePath("poses", id);
      const sample = trial?.(this.source());
      return { result: { ...item, sample: Boolean(sample) || await this.hasSample(entries.get(file)) }, edits: [
        write(POSES, yaml({ ...list.fields, poses: [...list.raw, item] })), ...(sample ? [write(file, sample)] : []),
      ] };
    });
  }

  remove(kind: Kind, id: string, by: "self" | "owner"): Promise<void> {
    const file = kind === "outfits" ? WARDROBE : POSES;
    const sample = samplePath(kind, id);
    return this.change(kind === "outfits" ? "remove outfit" : "remove pose", by, async (entries, clean) => {
      await clean([file, sample]);
      const list = kind === "outfits" ? await this.outfitList(entries) : await this.poseList(entries);
      if ("wearing" in list && list.wearing === id) throw new HttpError(409, "outfit-worn");
      const raw = list.raw.filter((value) => fields(value)?.id !== id);
      if (raw.length === list.raw.length) return { result: undefined };
      return { result: undefined, edits: [write(file, yaml({ ...list.fields, [kind]: raw })), ...(entries.has(sample) ? [{ file: sample, replacement: null }] : [])] };
    });
  }

  putSample(kind: Kind, id: string, bytes: Buffer): Promise<void> {
    const file = samplePath(kind, id);
    return this.change("sample", "self", async (entries, clean) => {
      const list = kind === "outfits" ? await this.outfitList(entries) : await this.poseList(entries);
      if (!list.items.some((item) => item.id === id)) throw new HttpError(404, "not-found");
      await clean([file]);
      return { result: undefined, ...(entries.has(file) ? {} : { edits: [write(file, bytes)] }) };
    });
  }

  private async outfitList(entries: Map<string, TreeEntry>) {
    if (!entries.has(WARDROBE)) return { fields: {}, raw: [], items: [], wearing: null };
    const bytes = await this.blob(entries.get(WARDROBE), AVATAR_YAML_MAX);
    const list = bytes && outfits(bytes);
    if (!list) throw new HttpError(409, "wardrobe-unreadable");
    return list;
  }

  private async poseList(entries: Map<string, TreeEntry>) {
    if (!entries.has(POSES)) return { fields: {}, raw: [], items: [] };
    const bytes = await this.blob(entries.get(POSES), AVATAR_YAML_MAX);
    const list = bytes && poses(bytes);
    if (!list) throw new HttpError(409, "wardrobe-unreadable");
    return list;
  }

  private async change<T>(operation: string, by: "self" | "owner", plan: (entries: Map<string, TreeEntry>, clean: (paths: string[]) => Promise<void>) => Promise<Plan<T>>): Promise<T> {
    if (by === "owner" && !this.owner) throw new HttpError(403, "editing_disabled");
    if (!this.head()) throw new HttpError(409, "no-figure");
    const message = by === "owner" ? [`Owner: ${operation}`] : [`Wardrobe: ${operation}`, "Agent: main"];
    try {
      return await this.memory.editPaths(message, by === "owner" ? this.owner : undefined, async ({ head, clean }) => {
        const entries = await this.git.tree(head, ["avatar"]);
        if (!entries.has(APPEARANCE)) throw new HttpError(409, "no-figure");
        return plan(entries, clean);
      }, this.log);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (error instanceof MemoryPathConflict) throw new HttpError(409, "wardrobe-dirty");
      this.log(`wardrobe: ${operation} could not be committed`);
      throw new HttpError(500, "wardrobe could not be saved");
    }
  }
}

function newId(raw: unknown[], prefix: "outfit" | "pose", requested?: string): string {
  const ids = new Set(raw.map((value) => fields(value)?.id));
  if (requested !== undefined) {
    if (ids.has(requested)) throw new HttpError(409, "exists");
    return requested;
  }
  let n = 1;
  while (ids.has(`${prefix}-${n}`)) n++;
  return `${prefix}-${n}`;
}

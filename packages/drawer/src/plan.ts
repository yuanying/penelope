import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { AVATAR_YAML_MAX, digest, mapping, OUTFIT_SAMPLE_POSE, poseDigest, sha } from "@penelope/avatar/wardrobe-format";
import {
  type DrawerWork, type Expression, EXPRESSIONS, type HouseStock, type HouseStockLabel, type HouseStockProgress, isGitObjectId,
  type Outfit, type Pose, type PoseSketch, type StandingSource, type TrialOrder, type WardrobeResponse,
} from "@penelope/contract";

const exec = promisify(execFile);
const files = ["appearance.yaml", "sdctl-params.yaml"] as const;

type Avatar = { body: string; params: Buffer; figure: string; outfit: Outfit | undefined; outfits: WardrobeResponse["outfits"]; poses: WardrobeResponse["poses"] };

export async function readAvatarTree(memory: string, wardrobe: WardrobeResponse, signal: AbortSignal): Promise<Avatar | undefined> {
  const { figure_revision: revision, outfits, poses, wearing } = wardrobe;
  if (!revision || !isGitObjectId(revision)) return;
  const root = resolve(memory);
  const git = async (...args: string[]) => (await exec("git", [
    "--no-replace-objects", "-c", `safe.directory=${root}`, `--git-dir=${resolve(root, ".git")}`, ...args,
  ], {
    cwd: root, timeout: 10_000, maxBuffer: AVATAR_YAML_MAX, encoding: "buffer", signal,
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1" },
  })).stdout;
  const entries = (await git("ls-tree", "-rltz", revision, "--", ...files)).toString().split("\0");
  const paths = new Map(entries.flatMap((line) => {
    const entry = /^100(?:644|755) blob ([0-9a-f]+) +(\d+)\t([\s\S]+)$/.exec(line);
    return entry ? [[entry[3]!, { id: entry[1]!, bytes: Number(entry[2]) }] as const] : [];
  }));
  const [appearance, params] = await Promise.all(files.map(async (file) => {
    const entry = paths.get(file);
    if (entry && entry.bytes <= AVATAR_YAML_MAX) return git("cat-file", "blob", entry.id);
  }));
  if (!appearance || !params) return;
  const body = mapping(appearance)?.body;
  if (typeof body !== "string" || !body.trim() || body.includes("\0") || !mapping(params)) return;
  return { body, params, figure: digest(sha(appearance), sha(params)), outfit: outfits.find(({ id }) => id === wearing), outfits, poses };
}

export type DrawInput = { body: string; params: Buffer; outfitPrompt: string; pose: PoseSketch; source: StandingSource; kind: "stock" | "sample" | "trial" };
type PictureTarget = HouseStockProgress["items"][number]["target"];
type PictureJob = DrawInput & { kind: "stock"; label: HouseStockLabel; target: PictureTarget; replaces?: string };
type SampleJob = DrawInput & { kind: "sample"; path: string; outfitId: string };
type TrialJob = DrawInput & { kind: "trial"; id: string };
export type Job = PictureJob | SampleJob | TrialJob;
export type Counts = { current: number; other: number; named: number; attempts: number };

type Slot<T extends PictureTarget = PictureTarget> = { target: T; visible: boolean; candidates: PictureJob[] };
export type StockPlan = { ordered: (Slot | SampleJob)[] };

const fits = (pose: PoseSketch, face: Expression) => !pose.moods || pose.moods.includes(face);
const faceFor = (pose: PoseSketch, face: Expression) => pose.faceless ? null : face;
export const sameSource = (a: StandingSource, b: StandingSource) => a.figure === b.figure && a.outfit === b.outfit && a.pose === b.pose && a.face === b.face;
export const targetKey = (target: PictureTarget) => {
  switch (target.slot) {
    case "pool": return `pool/${target.face}`;
    case "named": return `named/${target.pose_id}`;
    case "order": return `order/${target.order_id}`;
  }
};
export const jobKey = (job: Job) => job.kind === "stock" ? targetKey(job.target) : job.kind === "sample" ? job.path : job.id;

export function matchingJob(plan: StockPlan, job: PictureJob | SampleJob): PictureJob | SampleJob | undefined {
  const sameInput = (candidate: DrawInput) => sameSource(candidate.source, job.source);
  for (const item of plan.ordered) {
    if (job.kind === "sample") {
      if ("path" in item && item.path === job.path && item.outfitId === job.outfitId && sameInput(item)) return item;
      continue;
    }
    if (!("candidates" in item)) continue;
    if ((job.target.slot === "order" || item.target.slot === "order") && targetKey(item.target) !== targetKey(job.target)) continue;
    const match = item.candidates.find((candidate) => candidate.label.slot === job.label.slot && candidate.label.pose.id === job.label.pose.id &&
      candidate.label.outfit_id === job.label.outfit_id && sameInput(candidate));
    if (match) return match;
  }
}

function input(avatar: Avatar, pose: PoseSketch, face: Expression | null, outfitPrompt: string) {
  const { body, params, figure } = avatar;
  return { body, params, outfitPrompt, pose, source: { figure, outfit: digest(outfitPrompt), pose: poseDigest(pose), face } };
}

export function trialJob(avatar: Avatar | undefined, order: TrialOrder): TrialJob | undefined {
  if (!avatar) return;
  const draft = input(avatar, order.sketch, order.source.face, order.outfit_prompt);
  if (sameSource(draft.source, order.source)) return { ...draft, kind: "trial", id: order.id };
}
export const desiredKey = (work: DrawerWork, avatar: Avatar | undefined) => avatar && JSON.stringify([
  work.mood_face ?? "neutral", avatar.figure, avatar.outfit?.id, avatar.outfit?.prompt,
  avatar.poses.map((pose) => [pose.id, pose.named, poseDigest(pose)]),
]);

export function planStock(avatar: Avatar, face: Expression, stock: HouseStock, counts: Counts): StockPlan {
  const worn = avatar.outfit;
  const picture = (pose: Pose, target: PictureTarget, actualFace: Expression | null, outfit: Outfit): PictureJob => {
    const draft = input(avatar, pose, actualFace, outfit.prompt);
    const label: HouseStockLabel = { outfit_id: outfit.id, face: actualFace, pose: { id: pose.id, name: pose.name },
      slot: pose.named ? "named" : "pool", source: draft.source };
    const replacement = pose.named && stock.pictures.find((pic) => pic.used && pic.outfit_id === label.outfit_id &&
      pic.slot === label.slot && pic.pose.id === pose.id && pic.face === label.face && pic.full_only === pose.full_only && sameSource(pic.source, draft.source));
    return { ...draft, kind: "stock", pose, label, target, ...(replacement ? { replaces: replacement.id } : {}) };
  };
  const slot = <T extends PictureTarget>(target: T, limit: number, candidates: PictureJob[]): Slot<T> => {
    const matching = stock.pictures.filter((pic) => candidates.some(({ label }) => pic.outfit_id === label.outfit_id && pic.slot === label.slot &&
      pic.pose.id === label.pose.id && pic.face === label.face && sameSource(pic.source, label.source)));
    const unused = matching.filter((pic) => !pic.used);
    const count = (job: PictureJob) => unused.filter((pic) => pic.pose.id === job.label.pose.id).length;
    return { target, visible: matching.length > 0, candidates: unused.length >= limit ? [] : candidates.sort((a, b) => count(a) - count(b)) };
  };
  const pool = (mood: Expression, limit: number) => {
    const target = { slot: "pool", face: mood } as const;
    return slot(target, limit, worn ? avatar.poses.filter((p) => !p.named && fits(p, mood) && (face === mood || !p.faceless)).map((p) => picture(p, target, faceFor(p, mood), worn)) : []);
  };
  const current = pool(face, counts.current);
  const named = worn ? avatar.poses.filter((p) => p.named && fits(p, face)).map((pose) => {
    const target = { slot: "named", pose_id: pose.id } as const;
    return slot(target, counts.named, [picture(pose, target, faceFor(pose, face), worn)]);
  }) : [];
  const other = worn ? EXPRESSIONS.filter((mood) => mood !== face).map((mood) => pool(mood, counts.other)) : [];
  const orders = stock.orders.flatMap((order) => {
    const outfit = avatar.outfits.find(({ id }) => id === order.outfit_id);
    if (!outfit || order.remaining <= 0) return [];
    const target = { slot: "order", order_id: order.id } as const;
    const candidates = avatar.poses.filter((pose) => {
      if (order.pose_id === undefined ? pose.named || pose.faceless : pose.id !== order.pose_id) return false;
      return order.face === null ? pose.faceless === true : !pose.faceless && fits(pose, order.face);
    }).map((pose) => picture(pose, target, order.face, outfit));
    return candidates.length ? [slot(target, Infinity, candidates)] : [];
  });
  const sample = (path: string, pose: PoseSketch, mood: Expression, outfit: Outfit): SampleJob => ({
    ...input(avatar, pose, faceFor(pose, mood), outfit.prompt), kind: "sample", path, outfitId: outfit.id,
  });
  const outfitSample = (outfit: WardrobeResponse["outfits"][number]) => outfit.sample ? [] : [sample(`outfits/${outfit.id}`, OUTFIT_SAMPLE_POSE, "neutral", outfit)];
  const poseSamples = worn ? avatar.poses.filter((pose) => !pose.sample).map((pose) => sample(`poses/${pose.id}`, pose, face, worn)) : [];
  const nowWorn = avatar.outfits.find(({ id }) => id === worn?.id);
  const oldSamples = avatar.outfits.filter(({ id }) => id !== worn?.id).flatMap(outfitSample);
  const waiting = stock.camera.open ? named.filter(({ target }) => stock.camera.waiting_poses.includes(target.pose_id)) : [];
  return {
    ordered: [
      ...(worn && stock.camera.open && !current.visible ? [current] : []), ...waiting, ...(nowWorn ? outfitSample(nowWorn) : []),
      ...(worn ? [current] : []), ...poseSamples, ...named, ...other, ...orders, ...oldSamples,
    ],
  };
}

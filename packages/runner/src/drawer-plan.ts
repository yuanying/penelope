import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { AVATAR_YAML_MAX, digest, mapping, outfits, poseDigest, poses, sha, wearing } from "@penelope/avatar/wardrobe-format";
import {
  HOUSE_EXPRESSIONS, type DrawerWork, type HouseExpression, type HouseStock, type HouseStockLabel, type HouseStockProgressWithOrders,
  type HouseStockTarget, type HouseStockWithOrders, type Outfit, type Pose, type PoseSketch, type PoseTrialOrder, type StandingSource,
  WARDROBE_NAMED_POSES_MAX, WARDROBE_OUTFITS_MAX, WARDROBE_POSES_MAX,
} from "@penelope/contract";

const exec = promisify(execFile);
const files = ["appearance.yaml", "sdctl-params.yaml", "wardrobe.yaml", "poses.yaml"] as const;

type Avatar = { body: string; params: Buffer; figure: string; outfit: Outfit; outfits: Outfit[]; poses: Pose[]; samples: Set<string> };

export async function readAvatarTree(memory: string, revision: string, signal: AbortSignal): Promise<Avatar | undefined> {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(revision)) return;
  const root = resolve(memory);
  const git = async (...args: string[]) => (await exec("git", [
    "--no-replace-objects", "-c", `safe.directory=${root}`, `--git-dir=${resolve(root, ".git")}`, ...args,
  ], {
    cwd: root, timeout: 10_000, maxBuffer: AVATAR_YAML_MAX, encoding: "buffer", signal,
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1" },
  })).stdout;
  const entries = (await git("ls-tree", "-rltz", revision, "--", ...files, "wardrobe", "poses")).toString().split("\0");
  const paths = new Map(entries.flatMap((line) => {
    const entry = /^100(?:644|755) blob ([0-9a-f]+) +(\d+)\t([\s\S]+)$/.exec(line);
    return entry ? [[entry[3]!, { id: entry[1]!, bytes: Number(entry[2]) }] as const] : [];
  }));
  const [appearance, params, wardrobe, poseList] = await Promise.all(files.map(async (file) => {
    const entry = paths.get(file);
    if (entry && entry.bytes <= AVATAR_YAML_MAX) return git("cat-file", "blob", entry.id);
  }));
  if (!appearance || !params || !wardrobe) return;
  const body = mapping(appearance)?.body;
  const list = outfits(wardrobe);
  const outfit = wearing(list);
  const hasPoses = entries.some((entry) => entry.slice(entry.indexOf("\t") + 1) === "poses.yaml");
  const choices = poseList ? poses(poseList)?.items : hasPoses ? undefined : [];
  if (typeof body !== "string" || !body.trim() || body.includes("\0") || !mapping(params) || !list || !outfit || !choices ||
      list.items.length > WARDROBE_OUTFITS_MAX || choices.length > WARDROBE_POSES_MAX ||
      choices.filter((pose) => pose.named).length > WARDROBE_NAMED_POSES_MAX) return;
  return { body, params, figure: digest(sha(appearance), sha(params)), outfit, outfits: list.items, poses: choices, samples: new Set(paths.keys()) };
}

export type DrawInput = { body: string; params: Buffer; outfit: Outfit; pose: PoseSketch; source: StandingSource; kind: "stock" | "sample" | "trial" };
type PictureTarget = HouseStockProgressWithOrders["items"][number]["target"];
type PictureJob = DrawInput & { kind: "stock"; label: HouseStockLabel; target: PictureTarget; replaces?: string };
type SampleJob = DrawInput & { kind: "sample"; path: string };
type TrialJob = DrawInput & { kind: "trial"; id: string };
export type Job = PictureJob | SampleJob | TrialJob;
export type Counts = { current: number; other: number; named: number; attempts: number };

export type Stock = HouseStock | HouseStockWithOrders;
type Slot<T extends PictureTarget = PictureTarget> = { target: T; visible: boolean; candidates: PictureJob[] };
export type StockPlan = { slots: Slot<HouseStockTarget>[]; ordered: (Slot | SampleJob)[] };

const fits = (pose: PoseSketch, face: HouseExpression) => !pose.moods || pose.moods.includes(face);
const faceFor = (pose: PoseSketch, face: HouseExpression) => pose.faceless ? null : face;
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
  const sameInput = (candidate: Job) => candidate.outfit.id === job.outfit.id && sameSource(candidate.source, job.source);
  for (const item of plan.ordered) {
    if (job.kind === "sample") {
      if ("path" in item && item.path === job.path && sameInput(item)) return item;
      continue;
    }
    if (!("candidates" in item)) continue;
    if ((job.target.slot === "order" || item.target.slot === "order") && targetKey(item.target) !== targetKey(job.target)) continue;
    const match = item.candidates.find((candidate) => candidate.label.slot === job.label.slot && candidate.label.pose.id === job.label.pose.id && sameInput(candidate));
    if (match) return match;
  }
}

function input(avatar: Avatar, pose: PoseSketch, face: HouseExpression | null, outfit = avatar.outfit) {
  const { body, params, figure } = avatar;
  return { body, params, outfit, pose, source: { figure, outfit: digest(outfit.prompt), pose: poseDigest(pose), face } };
}

export function trialJob(avatar: Avatar | undefined, order: PoseTrialOrder): TrialJob | undefined {
  if (!avatar || avatar.outfit.id !== order.outfit.id) return;
  const draft = input(avatar, order.sketch, order.source.face);
  if (sameSource(draft.source, order.source)) return { ...draft, kind: "trial", id: order.id };
}

const outfitPose: PoseSketch = { prompt: "standing, facing viewer, arms at sides" };
export const desiredKey = (work: DrawerWork, avatar: Avatar | undefined) => avatar && JSON.stringify([
  work.mood_face ?? "neutral", avatar.figure, avatar.outfit.id, avatar.outfit.prompt,
  avatar.poses.map((pose) => [pose.id, pose.named, poseDigest(pose)]),
]);

export function planStock(avatar: Avatar, face: HouseExpression, stock: Stock, counts: Counts): StockPlan {
  const picture = (pose: Pose, target: PictureTarget, actualFace: HouseExpression | null, outfit = avatar.outfit): PictureJob => {
    const draft = input(avatar, pose, actualFace, outfit);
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
  const pool = (mood: HouseExpression, limit: number) => {
    const target = { slot: "pool", face: mood } as const;
    return slot(target, limit, avatar.poses.filter((p) => !p.named && fits(p, mood) && (face === mood || !p.faceless)).map((p) => picture(p, target, faceFor(p, mood))));
  };
  const current = pool(face, counts.current);
  const named = avatar.poses.filter((p) => p.named && fits(p, face)).map((pose) => {
    const target = { slot: "named", pose_id: pose.id } as const;
    return slot(target, counts.named, [picture(pose, target, faceFor(pose, face))]);
  });
  const other = HOUSE_EXPRESSIONS.filter((mood) => mood !== face).map((mood) => pool(mood, counts.other));
  const orders = "orders" in stock ? stock.orders.flatMap((order) => {
    const outfit = avatar.outfits.find(({ id }) => id === order.outfit_id);
    if (!outfit || order.remaining <= 0) return [];
    const target = { slot: "order", order_id: order.id } as const;
    const candidates = avatar.poses.filter((pose) => {
      if (order.pose_id === undefined ? pose.named || pose.faceless : pose.id !== order.pose_id) return false;
      return order.face === null ? pose.faceless === true : !pose.faceless && fits(pose, order.face);
    }).map((pose) => picture(pose, target, order.face, outfit));
    return candidates.length ? [slot(target, Infinity, candidates)] : [];
  }) : [];
  const sample = (path: string, pose: PoseSketch, mood: HouseExpression, outfit?: Outfit): SampleJob => ({
    ...input(avatar, pose, faceFor(pose, mood), outfit), kind: "sample", path,
  });
  const outfitSample = (outfit: Outfit) => avatar.samples.has(`wardrobe/${outfit.id}.webp`) ? [] : [sample(`outfits/${outfit.id}`, outfitPose, "neutral", outfit)];
  const poseSamples = avatar.poses.filter((pose) => !avatar.samples.has(`poses/${pose.id}.webp`)).map((pose) => sample(`poses/${pose.id}`, pose, face));
  const oldSamples = "orders" in stock ? avatar.outfits.filter(({ id }) => id !== avatar.outfit.id).flatMap(outfitSample) : [];
  const waiting = stock.camera.open ? named.filter(({ target }) => stock.camera.waiting_poses.includes(target.pose_id)) : [];
  return {
    slots: [current, ...named, ...other],
    ordered: [
      ...(stock.camera.open && !current.visible ? [current] : []), ...waiting, ...outfitSample(avatar.outfit),
      current, ...poseSamples, ...named, ...other, ...orders, ...oldSamples,
    ],
  };
}

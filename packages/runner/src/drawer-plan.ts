import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { AVATAR_YAML_MAX, digest, mapping, outfits, poseDigest, poses, sha, wearing } from "@penelope/avatar/wardrobe-format";
import {
  HOUSE_EXPRESSIONS, type DrawerWork, type HouseExpression, type HouseStock, type HouseStockLabel, type HouseStockTarget, type Outfit,
  type Pose, type PoseSketch, type PoseTrialOrder, type StandingSource, WARDROBE_NAMED_POSES_MAX, WARDROBE_OUTFITS_MAX, WARDROBE_POSES_MAX,
} from "@penelope/contract";

const exec = promisify(execFile);
const files = ["appearance.yaml", "sdctl-params.yaml", "wardrobe.yaml", "poses.yaml"] as const;

type Avatar = { body: string; params: Buffer; figure: string; outfit: Outfit; poses: Pose[]; samples: Set<string> };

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
  if (typeof body !== "string" || !body.trim() || body.includes("\0") || !mapping(params) || !outfit || !choices ||
      list!.items.length > WARDROBE_OUTFITS_MAX || choices.length > WARDROBE_POSES_MAX ||
      choices.filter((pose) => pose.named).length > WARDROBE_NAMED_POSES_MAX) return;
  return { body, params, figure: digest(sha(appearance), sha(params)), outfit, poses: choices, samples: new Set(paths.keys()) };
}

export type DrawInput = { body: string; params: Buffer; outfit: Outfit; pose: PoseSketch; source: StandingSource; kind: "stock" | "sample" | "trial" };
type PictureJob = DrawInput & { kind: "stock"; label: HouseStockLabel; target: HouseStockTarget; replaces?: string };
type SampleJob = DrawInput & { kind: "sample"; path: string };
type TrialJob = DrawInput & { kind: "trial"; id: string };
export type Job = PictureJob | SampleJob | TrialJob;
export type Counts = { current: number; other: number; named: number; attempts: number };

type Slot = { target: HouseStockTarget; visible: boolean; candidates: PictureJob[] };
export type StockPlan = { slots: Slot[]; samples: SampleJob[]; ordered: (Slot | SampleJob)[] };

const fits = (pose: PoseSketch, face: HouseExpression) => !pose.moods || pose.moods.includes(face);
const faceFor = (pose: PoseSketch, face: HouseExpression) => pose.faceless ? null : face;
export const sameSource = (a: StandingSource, b: StandingSource) => a.figure === b.figure && a.outfit === b.outfit && a.pose === b.pose && a.face === b.face;
export const targetKey = (target: HouseStockTarget) => target.slot === "pool" ? `pool/${target.face}` : `named/${target.pose_id}`;
export const jobKey = (job: Job) => job.kind === "stock" ? targetKey(job.target) : job.kind === "sample" ? job.path : job.id;

function input(avatar: Avatar, pose: PoseSketch, face: HouseExpression | null) {
  const { body, params, outfit, figure } = avatar;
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

export function planStock(avatar: Avatar, face: HouseExpression, stock: HouseStock, counts: Counts): StockPlan {
  const picture = (pose: Pose, target: HouseStockTarget, mood: HouseExpression): PictureJob => {
    const draft = input(avatar, pose, faceFor(pose, mood));
    const label = { outfit_id: avatar.outfit.id, face: draft.source.face, pose: { id: pose.id, name: pose.name }, slot: target.slot, source: draft.source };
    const replacement = target.slot === "named" && stock.pictures.find((pic) => pic.used && pic.outfit_id === label.outfit_id &&
      pic.slot === label.slot && pic.pose.id === pose.id && pic.face === label.face && pic.full_only === pose.full_only && sameSource(pic.source, draft.source));
    return { ...draft, kind: "stock", pose, label, target, ...(replacement ? { replaces: replacement.id } : {}) };
  };
  const slot = (target: HouseStockTarget, limit: number, candidates: PictureJob[]): Slot => {
    const matching = stock.pictures.filter((pic) => candidates.some(({ label }) => pic.outfit_id === label.outfit_id && pic.slot === label.slot &&
      pic.pose.id === label.pose.id && pic.face === label.face && sameSource(pic.source, label.source)));
    const unused = matching.filter((pic) => !pic.used);
    const count = (job: PictureJob) => unused.filter((pic) => pic.pose.id === job.label.pose.id).length;
    return { target, visible: matching.length > 0, candidates: unused.length >= limit ? [] : candidates.sort((a, b) => count(a) - count(b)) };
  };
  const pool = (mood: HouseExpression, limit: number) => {
    const target = { slot: "pool", face: mood } as const;
    return slot(target, limit, avatar.poses.filter((p) => !p.named && fits(p, mood) && (face === mood || !p.faceless)).map((p) => picture(p, target, mood)));
  };
  const current = pool(face, counts.current);
  const named = avatar.poses.filter((p) => p.named && fits(p, face)).map((pose) => {
    const target = { slot: "named", pose_id: pose.id } as const;
    return slot(target, counts.named, [picture(pose, target, face)]);
  });
  const other = HOUSE_EXPRESSIONS.filter((mood) => mood !== face).map((mood) => pool(mood, counts.other));
  const sample = (path: string, pose: PoseSketch, mood: HouseExpression): SampleJob => ({
    ...input(avatar, pose, faceFor(pose, mood)), kind: "sample", path,
  });
  const outfitSample = avatar.samples.has(`wardrobe/${avatar.outfit.id}.webp`) ? [] : [sample(`outfits/${avatar.outfit.id}`, outfitPose, "neutral")];
  const poseSamples = avatar.poses.filter((pose) => !avatar.samples.has(`poses/${pose.id}.webp`)).map((pose) => sample(`poses/${pose.id}`, pose, face));
  const waiting = stock.camera.open ? named.filter(({ target }) => target.slot === "named" && stock.camera.waiting_poses.includes(target.pose_id)) : [];
  return {
    slots: [current, ...named, ...other], samples: [...outfitSample, ...poseSamples],
    ordered: [
      ...(stock.camera.open && !current.visible ? [current] : []), ...waiting, ...outfitSample,
      current, ...poseSamples, ...named, ...other,
    ],
  };
}

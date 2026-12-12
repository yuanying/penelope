import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { json as readJson } from "node:stream/consumers";

import {
  FRAMINGS, type Framing, type OutfitCreateRequest, type OutfitsResponse,
  type PoseCreateRequest, poseDrawingInputJson, type PosesResponse, type Trial, type TrialRequest, type TrialSubject,
} from "@penelope/contract";

const jacket = { id: "jacket", name: "すみれ色のジャケット" };
const picture = Object.fromEntries(FRAMINGS.map((frame) => [frame, readFileSync(new URL(`./assets/pose-${frame}.webp`, import.meta.url))]));

export function mockWardrobe(unworn = false) {
  const clothes: OutfitsResponse = { wearing: unworn ? null : jacket, outfits: [
    { ...jacket, prompt: "violet jacket", by: "self", sample: true },
    { id: "coat", name: "黄色いレインコート", prompt: "yellow raincoat", by: "owner", sample: false },
    { id: "knit", name: "白いニット", prompt: "white knit", by: "gift", from: "helper", sample: true },
  ] };
  const poses: PosesResponse = { outfit: clothes.wearing, poses: [
    { id: "wave", name: "手を振る", prompt: "waving", named: true, full_only: false, shape: "portrait", by: "self", moods: ["happy", "laughing"], sample: true },
    { id: "run", name: "走り去る後ろ姿", prompt: "running, from behind", named: false, full_only: true, shape: "square", by: "owner", faceless: true, sample: false },
  ] };
  let trial: { id: string; subject: TrialSubject; request: TrialRequest; reads: number } | undefined;
  return async (req: IncomingMessage, res: ServerResponse, path: string) => {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const image = (frame: Framing) => {
      res.writeHead(200, { "content-type": "image/webp", "cache-control": "no-store" });
      res.end(picture[frame]);
    };
    if (req.method === "GET" && path === "/api/poses") return json(200, poses);
    if (req.method === "GET" && path === "/api/wardrobe/outfits") return json(200, clothes);

    const save = /^\/api\/(poses|wardrobe\/outfits)(?:\/([^/]+))?$/.exec(path);
    if (save && req.method === (save[2] === undefined ? "POST" : "PUT")) {
      const [, group, key] = save;
      if (group === "poses") {
        const old = poses.poses.find((pose) => pose.id === key);
        if (key !== undefined && !old) return json(404, { error: "not-found" });
        const { name, named = false, id = randomUUID(), trial: sample, ...sketch } = await readJson(req) as PoseCreateRequest;
        const redraw = !old || poseDrawingInputJson(old) !== poseDrawingInputJson(sketch);
        if (sample && !redraw) return json(400, { error: "invalid-request" });
        if (sample && (trial?.id !== sample || trial.reads < 2 || !trial.request.pose ||
          poseDrawingInputJson(trial.request.pose) !== poseDrawingInputJson(sketch) || trial.request.pose.moods?.[0] !== sketch.moods?.[0])) {
          return json(409, { error: "stale-trial" });
        }
        const saved = {
          ...sketch, name, id: key ?? id, named, full_only: sketch.full_only ?? false, shape: sketch.shape ?? "portrait",
          by: old?.by ?? "owner" as const, sample: redraw ? Boolean(sample) : old.sample,
        };
        if (old) poses.poses = poses.poses.map((pose) => pose.id === key ? saved : pose);
        else poses.poses.push(saved);
        if (sample) trial = undefined;
        return json(old ? 200 : 201, saved);
      }
      const old = clothes.outfits.find((outfit) => outfit.id === key);
      if (key !== undefined && !old) return json(404, { error: "not-found" });
      const { name, prompt, id = randomUUID(), trial: sample } = await readJson(req) as OutfitCreateRequest;
      const redraw = !old || old.prompt !== prompt;
      if (sample && !redraw) return json(400, { error: "invalid-request" });
      if (sample && (trial?.id !== sample || trial.reads < 2 || trial.request.outfit?.prompt !== prompt)) return json(409, { error: "stale-trial" });
      const saved = { ...(old ?? { by: "owner" as const }), name, prompt, id: key ?? id, sample: redraw ? Boolean(sample) : old.sample };
      if (old) clothes.outfits = clothes.outfits.map((outfit) => outfit.id === key ? saved : outfit);
      else clothes.outfits.push(saved);
      if (clothes.wearing?.id === saved.id) poses.outfit = clothes.wearing = { id: saved.id, name };
      if (sample) trial = undefined;
      return json(old ? 200 : 201, saved);
    }
    if (path === "/api/trials" && req.method === "POST") {
      const request = await readJson(req) as TrialRequest;
      const outfit = clothes.wearing;
      if (request.pose && !outfit) return json(409, { error: "no-outfit" });
      const subject: TrialSubject = request.pose && outfit ? { kind: "pose", outfit } : { kind: "outfit" };
      trial = { id: randomUUID(), request, subject, reads: 0 };
      return json(202, { ...subject, id: trial.id, state: "queued" } satisfies Trial);
    }
    const result = /^\/api\/trials\/([^/]+)(?:\/([^/]+))?$/.exec(path);
    if (result && trial && result[1] === trial.id && req.method === "GET") {
      const frame = result[2];
      const { faceless, moods, full_only = false } = trial.request.pose ?? {};
      if (frame === undefined) {
        const base = { ...trial.subject, id: trial.id };
        if (++trial.reads === 1) return json(200, { ...base, state: "drawing" } satisfies Trial);
        return json(200, { ...base, state: "done", seconds: 4, face: faceless ? null : moods?.[0] ?? "neutral", full_only } satisfies Trial);
      }
      if (trial.reads >= 2 && (frame === "full" || (!full_only && (frame === "knee" || frame === "bust")))) return image(frame);
    }
    const item = /^\/api\/(poses|wardrobe\/outfits)\/([^/]+)(\/sample)?$/.exec(path);
    if (item) {
      const [, group, id, sample] = item;
      const isPose = group === "poses";
      const items = isPose ? poses.poses : clothes.outfits;
      if (req.method === "GET" && sample && items.some((item) => item.id === id && item.sample)) return image("full");
      if (req.method === "DELETE" && !sample) {
        if (!isPose && clothes.wearing?.id === id) return json(409, { error: "outfit-worn" });
        if (isPose) poses.poses = poses.poses.filter((item) => item.id !== id);
        else clothes.outfits = clothes.outfits.filter((item) => item.id !== id);
        res.writeHead(204).end();
        return;
      }
    }
    return json(404, { error: "not-found" });
  };
}

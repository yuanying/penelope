import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { json as readJson } from "node:stream/consumers";

import { FRAMINGS, type Framing, type PoseCreateRequest, type PosesResponse, type PoseSketch, type PoseTrial } from "@penelope/contract";

const outfit = { id: "jacket", name: "すみれ色のジャケット" };
const picture = Object.fromEntries(FRAMINGS.map((frame) => [frame, readFileSync(new URL(`./assets/pose-${frame}.webp`, import.meta.url))]));

export function mockPoses() {
  const data: PosesResponse = { outfit, poses: [
    { id: "wave", name: "手を振る", prompt: "waving", named: true, full_only: false, shape: "portrait", by: "self", moods: ["happy", "laughing"], sample: true },
    { id: "run", name: "走り去る後ろ姿", prompt: "running, from behind", named: false, full_only: true, shape: "square", by: "owner", faceless: true, sample: false },
  ] };
  let trial: { id: string; sketch: PoseSketch; reads: number } | undefined;
  return async (req: IncomingMessage, res: ServerResponse, path: string) => {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const image = (frame: Framing) => {
      res.writeHead(200, { "content-type": "image/webp", "cache-control": "no-store" });
      res.end(picture[frame]);
    };
    if (path === "/api/poses") {
      if (req.method === "GET") return json(200, data);
      if (req.method === "POST") {
        const { name, named = false, id = randomUUID(), trial: sample, ...sketch } = await readJson(req) as PoseCreateRequest;
        if (sample && (trial?.id !== sample || trial.reads < 2)) return json(409, { error: "stale-trial" });
        const pose = {
          ...sketch, name, id, named, full_only: sketch.full_only ?? false, shape: sketch.shape ?? "portrait", by: "owner" as const, sample: Boolean(sample),
        };
        data.poses.push(pose);
        if (sample) trial = undefined;
        return json(201, pose);
      }
    }
    if (path === "/api/poses/trials" && req.method === "POST") {
      trial = { id: randomUUID(), sketch: await readJson(req) as PoseSketch, reads: 0 };
      return json(202, { id: trial.id, outfit, state: "queued" } satisfies PoseTrial);
    }
    const [, , , id, part, frame] = path.split("/");
    if (id === "trials" && trial && part === trial.id && req.method === "GET") {
      const done = trial.reads >= 2;
      if (frame === undefined) {
        const base = { id: trial.id, outfit };
        if (++trial.reads === 1) return json(200, { ...base, state: "drawing" } satisfies PoseTrial);
        const { faceless, moods, full_only = false } = trial.sketch;
        return json(200, { ...base, state: "done", seconds: 4, face: faceless ? null : moods?.[0] ?? "neutral", full_only } satisfies PoseTrial);
      }
      if (done && (frame === "full" || (!trial.sketch.full_only && (frame === "knee" || frame === "bust")))) return image(frame);
    }
    if (req.method === "GET" && part === "sample" && data.poses.some((pose) => pose.id === id && pose.sample)) return image("full");
    if (req.method === "DELETE" && part === undefined && id !== undefined) {
      data.poses = data.poses.filter((pose) => pose.id !== id);
      res.writeHead(204).end();
      return;
    }
    return json(404, { error: "not-found" });
  };
}

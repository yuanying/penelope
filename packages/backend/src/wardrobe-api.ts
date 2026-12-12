import type { IncomingMessage, ServerResponse } from "node:http";

import { FRAMINGS, type Framing, isSha256, TRIAL_REPORT_MAX_BYTES, type TrialRequest } from "@penelope/contract";

import type { Drawer } from "./drawer.ts";
import { HttpError, readJson, requireJson, sendEmpty, sendJson } from "./http.ts";
import type { Wardrobe } from "./wardrobe.ts";
import { draft, fields, id, name, prompt, sketch } from "./wardrobe-format.ts";
import { decodeWebp } from "./wardrobe-webp.ts";

export type WardrobePorts = { wardrobe: Wardrobe; drawer: Drawer };

const invalid = (): never => { throw new HttpError(400, "invalid-request"); };
const missing = (): never => { throw new HttpError(404, "not-found"); };

function outfitDraft(input: Record<string, unknown>) {
  const { name: title, prompt: tags } = input;
  return name(title) && prompt(tags) ? { name: title, prompt: tags } : invalid();
}

const outfitFields = ["name", "prompt"];
const poseFields = [...outfitFields, "moods", "faceless", "full_only", "named", "shape"];

function withoutExtra(input: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(input).some((field) => !allowed.includes(field))) invalid();
}

async function json(request: IncomingMessage, max: number, owner: boolean) {
  if (owner) requireJson(request, "expected application/json");
  const input = fields(await readJson(request, max).catch((error: unknown) => {
    if (error instanceof HttpError && error.status === 400) return invalid();
    throw error;
  }));
  if (!input || (!owner && input.agent !== "main")) return invalid();
  return input;
}

function queryAgent(url: URL): void {
  if (url.searchParams.getAll("agent").length !== 1 || url.searchParams.get("agent") !== "main") invalid();
}

function only(request: IncomingMessage, method: string): void {
  if (request.method !== method) throw new HttpError(405, `only ${method}`);
}

function pollValue(value: string | null): number | undefined {
  if (value === null) return undefined;
  const number = Number(value);
  return /^\d+$/.test(value) && Number.isSafeInteger(number) ? number : invalid();
}

export async function wardrobeSandbox(ports: WardrobePorts, url: URL, request: IncomingMessage, response: ServerResponse, max: number): Promise<void> {
  const { wardrobe, drawer } = ports;
  const body = () => json(request, max, false);
  switch (url.pathname) {
    case "/v1/wardrobe":
      only(request, "GET");
      queryAgent(url);
      await wardrobe.retryMigration();
      sendJson(response, 200, wardrobe.list());
      return;
    case "/v1/wardrobe/outfits": {
      only(request, "POST");
      const input = await body();
      const { id: key, wear } = input;
      if ((key !== undefined && !id(key)) || (wear !== undefined && typeof wear !== "boolean")) return invalid();
      sendJson(response, 201, await wardrobe.addOutfit({ ...outfitDraft(input), id: key }, { by: "self", wear }));
      return;
    }
    case "/v1/wardrobe/wearing": {
      only(request, "PUT");
      const { outfit_id } = await body();
      if (!id(outfit_id)) return invalid();
      sendJson(response, 200, await wardrobe.wear(outfit_id));
      return;
    }
    case "/v1/wardrobe/poses": {
      only(request, "POST");
      const input = await body();
      const item = draft(input);
      if (!item || (input.id !== undefined && !id(input.id))) return invalid();
      sendJson(response, 201, await wardrobe.addPose({ ...item, id: input.id }, "self"));
      return;
    }
    case "/v1/drawer/work": {
      only(request, "GET");
      queryAgent(url);
      const after = pollValue(url.searchParams.get("after"));
      const wait = Math.min(pollValue(url.searchParams.get("wait")) ?? 0, 60);
      const work = await drawer.work(after, wait, response);
      if (!response.destroyed) sendJson(response, 200, work);
      return;
    }
  }
  const item = /^\/v1\/wardrobe\/(samples\/)?(outfits|poses)\/([^/]+)$/.exec(url.pathname);
  if (item) {
    const [, sample, group, key] = item;
    if (sample) only(request, "PUT");
    else if (request.method !== "PUT" && request.method !== "DELETE") throw new HttpError(405, "only PUT or DELETE");
    if (!id(key)) return invalid();
    const kind = group === "outfits" ? "outfits" : "poses";
    if (sample) {
      const { data, digest } = await body();
      const bytes = decodeWebp(data, "sample");
      if (!bytes || typeof digest !== "string" || !isSha256(digest)) return invalid();
      await wardrobe.putSample(kind, key, bytes, digest);
    } else if (request.method === "PUT") {
      const input = await body();
      withoutExtra(input, [...(kind === "outfits" ? outfitFields : poseFields), "agent"]);
      if (Object.keys(input).length === 1) {
        await wardrobe.retryMigration();
        wardrobe.requireAvailable();
        return invalid();
      }
      const saved = kind === "outfits" ? await wardrobe.editOutfit(key, outfitDraft(input)) :
        await wardrobe.editPose(key, draft(input) ?? invalid());
      sendJson(response, 200, saved);
      return;
    } else {
      queryAgent(url);
      await wardrobe.remove(kind, key);
    }
    sendEmpty(response, 204);
    return;
  }
  const report = /^\/v1\/drawer\/trials\/([^/]+)$/.exec(url.pathname);
  if (report) {
    only(request, "PUT");
    drawer.report(report[1]!, await json(request, TRIAL_REPORT_MAX_BYTES, false));
    sendEmpty(response, 204);
    return;
  }
  missing();
}

export async function wardrobeUi(ports: WardrobePorts, url: URL, request: IncomingMessage, response: ServerResponse, max: number): Promise<void> {
  const { wardrobe, drawer } = ports;
  const body = () => json(request, max, true);
  switch (`${request.method} ${url.pathname}`) {
    case "GET /api/wardrobe/outfits":
      await wardrobe.retryMigration();
      sendJson(response, 200, wardrobe.outfits());
      return;
    case "POST /api/wardrobe/outfits":
      await saveOwnerItem(ports, "outfits", await body(), response);
      return;
    case "GET /api/poses":
      await wardrobe.retryMigration();
      sendJson(response, 200, wardrobe.poses());
      return;
    case "POST /api/poses":
      await saveOwnerItem(ports, "poses", await body(), response);
      return;
    case "POST /api/trials": {
      const input = trialRequest(await body());
      await wardrobe.retryMigration();
      sendJson(response, 202, drawer.request(input));
      return;
    }
  }
  const item = /^\/api\/(poses|wardrobe\/outfits)\/([^/]+)(\/sample)?$/.exec(url.pathname);
  if (item && (item[3] ? request.method === "GET" : request.method === "DELETE" || request.method === "PUT")) {
    const [, group, key, sample] = item;
    if (!id(key)) return invalid();
    const kind = group === "poses" ? "poses" : "outfits";
    if (sample) {
      const bytes = await wardrobe.itemSample(kind, key);
      if (!bytes) return missing();
      sendWebp(response, bytes);
    } else if (request.method === "PUT") {
      await saveOwnerItem(ports, kind, await body(), response, key);
    } else {
      await wardrobe.remove(kind, key);
      sendEmpty(response, 204);
    }
    return;
  }
  const trial = /^\/api\/trials\/([^/]+)(?:\/([^/]+))?$/.exec(url.pathname);
  if (trial && request.method === "GET") {
    const [, key, frame] = trial;
    if (frame === undefined) sendJson(response, 200, drawer.view(key!));
    else if ((FRAMINGS as readonly string[]).includes(frame)) sendWebp(response, drawer.image(key!, frame as Framing));
    else missing();
    return;
  }
  missing();
}

async function saveOwnerItem({ wardrobe, drawer }: WardrobePorts, kind: "outfits" | "poses", input: Record<string, unknown>,
  response: ServerResponse, key?: string): Promise<void> {
  const { id: requested, trial } = input;
  if (key !== undefined) withoutExtra(input, [...(kind === "outfits" ? outfitFields : poseFields), "trial"]);
  else if (kind === "outfits") withoutExtra(input, [...outfitFields, "id", "trial"]);
  if ((requested !== undefined && !id(requested)) || (trial !== undefined && typeof trial !== "string")) return invalid();
  const sampleFor = (sketch: TrialRequest) => trial === undefined ? undefined : () => drawer.sample(trial, sketch);
  let saved;
  if (kind === "outfits") {
    const outfit = outfitDraft(input);
    const sample = sampleFor({ outfit: { prompt: outfit.prompt } });
    saved = key === undefined ? await wardrobe.addOutfit({ ...outfit, id: requested }, { by: "owner", trial: sample }) :
      await wardrobe.editOutfit(key, outfit, sample);
  } else {
    const pose = draft(input) ?? invalid();
    const sample = sampleFor({ pose });
    saved = key === undefined ? await wardrobe.addPose({ ...pose, id: requested }, "owner", sample) :
      await wardrobe.editPose(key, pose, sample);
  }
  if (trial !== undefined) drawer.adopted(trial);
  sendJson(response, key === undefined ? 201 : 200, saved);
}

function trialRequest(input: Record<string, unknown>): TrialRequest {
  if (Object.keys(input).length !== 1) return invalid();
  const outfit = fields(input.outfit);
  if (outfit && Object.keys(outfit).length === 1 && prompt(outfit.prompt)) return { outfit: { prompt: outfit.prompt } };
  const proposal = fields(input.pose);
  const pose = proposal && sketch(proposal);
  return pose ? { pose } : invalid();
}

export function sendWebp(response: ServerResponse, bytes: Buffer): void {
  response.writeHead(200, { "content-type": "image/webp", "content-length": bytes.length, "cache-control": "no-store" });
  response.end(bytes);
}

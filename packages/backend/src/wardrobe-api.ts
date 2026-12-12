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
      const { name: title, prompt: tags, id: key, wear } = await body();
      if (!name(title) || !prompt(tags) || (key !== undefined && !id(key)) || (wear !== undefined && typeof wear !== "boolean")) return invalid();
      sendJson(response, 201, await wardrobe.addOutfit({ name: title, prompt: tags, id: key }, { by: "self", wear }));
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
    only(request, sample ? "PUT" : "DELETE");
    if (!id(key)) return invalid();
    const kind = group === "outfits" ? "outfits" : "poses";
    if (sample) {
      const { data, digest } = await body();
      const bytes = decodeWebp(data, "sample");
      if (!bytes || typeof digest !== "string" || !isSha256(digest)) return invalid();
      await wardrobe.putSample(kind, key, bytes, digest);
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
    case "POST /api/wardrobe/outfits": {
      const { name: title, prompt: tags, id: key, trial, ...extra } = await body();
      if (!name(title) || !prompt(tags) || (key !== undefined && !id(key)) ||
          (trial !== undefined && typeof trial !== "string") || Object.keys(extra).length) return invalid();
      const outfit = await wardrobe.addOutfit({ name: title, prompt: tags, id: key }, {
        by: "owner", trial: trial === undefined ? undefined : () => drawer.sample(trial, { outfit: { prompt: tags } }),
      });
      if (trial !== undefined) drawer.adopted(trial);
      sendJson(response, 201, outfit);
      return;
    }
    case "GET /api/poses":
      await wardrobe.retryMigration();
      sendJson(response, 200, wardrobe.poses());
      return;
    case "POST /api/poses": {
      const input = await body();
      const item = draft(input);
      const trial = input.trial;
      if (!item || (input.id !== undefined && !id(input.id)) || (trial !== undefined && typeof trial !== "string")) return invalid();
      const pose = await wardrobe.addPose({ ...item, id: input.id }, "owner", trial === undefined ? undefined : () => drawer.sample(trial, { pose: item }));
      if (trial !== undefined) drawer.adopted(trial);
      sendJson(response, 201, pose);
      return;
    }
    case "POST /api/trials": {
      const input = trialRequest(await body());
      await wardrobe.retryMigration();
      sendJson(response, 202, drawer.request(input));
      return;
    }
  }
  const item = /^\/api\/(poses|wardrobe\/outfits)\/([^/]+)(\/sample)?$/.exec(url.pathname);
  if (item && (item[3] ? request.method === "GET" : request.method === "DELETE")) {
    const [, group, key, sample] = item;
    if (!id(key)) return invalid();
    const kind = group === "poses" ? "poses" : "outfits";
    if (sample) {
      const bytes = await wardrobe.itemSample(kind, key);
      if (!bytes) return missing();
      sendWebp(response, bytes);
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

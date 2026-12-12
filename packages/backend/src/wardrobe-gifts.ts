import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { WardrobeGiftRequest } from "@penelope/contract";
import type { SenderCheck } from "@penelope/service-account-auth";

import { type Senders, whoIs } from "./a2a/senders.ts";
import { type Handler, HttpError, readBody, requireJson, sendError, sendJson } from "./http.ts";
import type { Queue } from "./queue.ts";
import type { Wardrobe } from "./wardrobe.ts";
import { fields, id, name, prompt } from "./wardrobe-format.ts";

const MAX_GIFT_BYTES = 8 * 1024;

export function wardrobeGiftsHandler({ wardrobe, queue, checks, senders, log }: {
  wardrobe: Wardrobe; queue: Queue; checks: readonly SenderCheck[]; senders: Senders; log: (line: string) => void;
}): Handler {
  return async (request, response) => {
    const { method } = request;
    if (method !== "GET" && method !== "POST") {
      sendError(response, 405, "only GET and POST", { allow: "GET, POST" });
      return;
    }
    const sender = await whoIs(checks, senders, request.headers);
    if (sender.kind !== "sender") {
      log(`wardrobe gifts: a call was not let in (${sender.reason})`);
      response.setHeader("connection", "close");
      if (sender.kind === "unavailable") sendError(response, 503, "the sender cannot be checked now");
      else sendError(response, 401, "unauthorized");
      return;
    }
    if (method === "GET") {
      sendJson(response, 200, await wardrobe.listGifts());
      return;
    }
    const input = await giftRequest(request, response);
    const { added, outfit } = await wardrobe.giveOutfit(input, sender.name, (payload, occurred_at) => {
      queue.accept({
        source: "wardrobe", stream: payload.from, id: `gift/${randomUUID()}`, occurred_at,
        summary: `${payload.from} added an outfit to your wardrobe: ${payload.outfit.name} (${payload.outfit.id})`,
        delivery: "carry", payload,
      }, { builtin: true });
    });
    sendJson(response, added ? 201 : 200, outfit);
  };
}

async function giftRequest(request: IncomingMessage, response: ServerResponse): Promise<WardrobeGiftRequest> {
  requireJson(request, "expected application/json");
  const body = await readBody(request, MAX_GIFT_BYTES).catch((error: unknown) => {
    if (error instanceof HttpError && error.status === 413) response.setHeader("connection", "close");
    throw error;
  });
  const invalid = new HttpError(400, "invalid-request");
  let input: unknown;
  try {
    input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    throw invalid;
  }
  const item = fields(input);
  if (!item || Object.keys(item).some((key) => key !== "name" && key !== "prompt" && key !== "id")) throw invalid;
  const { name: title, prompt: tags, id: key } = item;
  if (!name(title) || !prompt(tags) || (key !== undefined && !id(key))) throw invalid;
  return { name: title, prompt: tags, ...(key === undefined ? {} : { id: key }) };
}

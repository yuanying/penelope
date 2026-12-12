import { fields, id, name, prompt } from "@penelope/avatar/wardrobe-format";
import { EVENT_PATH_SEGMENT, type Outfit, WARDROBE_OUTFITS_MAX, type WardrobeGiftListResponse, type WardrobeGiftRequest, type WardrobeGiftResponse } from "@penelope/contract";

import { a2aDestination, destinationLine } from "./a2a-destinations.ts";

export type GiftCommand = { kind: "gift"; to: string; body: WardrobeGiftRequest } | { kind: "remoteList"; to: string };

const MAX_REPLY_BYTES = 512 * 1024;
const NOT_CONFIRMED = "wardrobe: could not confirm whether the outfit was added; it is safe to retry the same gift.";
const UNREADABLE = "wardrobe: could not read the recipient's wardrobe reply.";
const label = ({ id, name }: WardrobeGiftResponse) => `${id} (${name})`;

export async function remoteWardrobe(command: GiftCommand, env: Readonly<Record<string, string | undefined>>, request: typeof fetch) {
  const destination = await a2aDestination(command.to, env);
  const fail = (text: string) => ({ code: 1, stdout: "", stderr: `${text}\n` });
  if ("error" in destination) return fail(destination.error);
  const { url, token } = destination;
  const recipient = `${destinationLine(destination.label)} (${destination.name})`;
  const ok = (text: string) => ({ code: 0, stdout: `${text.replaceAll(token, "***")}\n`, stderr: "" });
  const giving = command.kind === "gift";
  const headers = { authorization: `Bearer ${token}`, ...(giving ? { "content-type": "application/json" } : {}) };
  const signal = AbortSignal.timeout(10_000);
  let response: Response;
  try {
    response = await request(new URL("/gifts/outfits", url), {
      method: giving ? "POST" : "GET", headers, signal, redirect: "manual",
      ...(giving ? { body: JSON.stringify(command.body) } : {}),
    });
  } catch {
    return fail(giving ? NOT_CONFIRMED : "wardrobe: could not reach the recipient's wardrobe.");
  }
  const { status } = response;
  if (status !== 200 && !(giving && status === 201)) {
    const error = status === 409 ? fields(await readReply(response))?.error : undefined;
    if (status !== 409) void response.body?.cancel().catch(() => {});
    return fail(refusal(status, error, giving));
  }
  const reply = await readReply(response);
  if (giving) {
    const outfit = giftRef(reply);
    if (!outfit) return fail(NOT_CONFIRMED);
    return ok(status === 201 ? `Gave ${recipient} ${label(outfit)}.` : `${recipient} already has it: ${label(outfit)}.`);
  }
  const wardrobe = giftList(reply);
  if (!wardrobe) return fail(UNREADABLE);
  if (!wardrobe.outfits.length) return ok(`${recipient} has no outfits.`);
  const rows = wardrobe.outfits.map((outfit) => {
    const worn = outfit.id === wardrobe.wearing ? "* " : "  ";
    const author = outfit.by === "gift" ? `gift from ${outfit.from}` : outfit.by;
    return `${worn}${label(outfit)} [${author}]: ${outfit.prompt}`;
  });
  return ok([`Wardrobe of ${recipient}; * marks the outfit worn now.`, ...rows].join("\n"));
}

function refusal(status: number, error: unknown, giving: boolean): string {
  switch (status) {
    case 401: return giving ? "wardrobe: the recipient did not accept the sender." : "wardrobe: the recipient did not let the sender read their wardrobe.";
    case 404: return "wardrobe: the recipient has not opened their wardrobe to gifts.";
    case 409:
      if (error === "no-figure") return "wardrobe: the recipient does not have a wardrobe.";
      if (giving && error === "full") return "wardrobe: the recipient's wardrobe is full.";
      if (giving && error === "exists") return "wardrobe: the recipient already uses that outfit ID.";
      break;
    case 503: return giving ? "wardrobe: the recipient could not take the gift now; retry later." : "wardrobe: the recipient's wardrobe is unavailable; try again later.";
  }
  return `wardrobe: the recipient refused the request (HTTP ${status}).`;
}

async function readReply(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode()) as unknown;
      bytes += value.byteLength;
      if (bytes > MAX_REPLY_BYTES) return;
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    return undefined;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

function giftRef(value: unknown): WardrobeGiftResponse | undefined {
  const item = fields(value);
  if (item && Object.keys(item).length === 2 && id(item.id) && name(item.name)) return { id: item.id, name: item.name };
}

function giftList(value: unknown): WardrobeGiftListResponse | undefined {
  const list = fields(value);
  if (!list || Object.keys(list).length !== 2 || !Array.isArray(list.outfits) || list.outfits.length > WARDROBE_OUTFITS_MAX) return;
  const ids = new Set<string>();
  const outfits: Outfit[] = [];
  const rows: unknown[] = list.outfits;
  for (const row of rows) {
    const item = fields(row);
    if (!item || !id(item.id) || !name(item.name) || !prompt(item.prompt) || ids.has(item.id)) return;
    const { id: key, name: title, prompt: tags, by, from } = item;
    const count = Object.keys(item).length;
    const outfit = { id: key, name: title, prompt: tags };
    if (by === "gift" && count === 5 && typeof from === "string" && EVENT_PATH_SEGMENT.test(from)) outfits.push({ ...outfit, by, from });
    else if ((by === "self" || by === "owner") && count === 4) outfits.push({ ...outfit, by });
    else return;
    ids.add(key);
  }
  const { wearing } = list;
  if (wearing === null || (typeof wearing === "string" && ids.has(wearing))) return { wearing, outfits };
}

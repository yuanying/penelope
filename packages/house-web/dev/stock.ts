import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { json } from "node:stream/consumers";

import { FRAMINGS, HOUSE_EXPRESSIONS, HOUSE_STOCK_ORDER_COUNT_MAX, HOUSE_STOCK_ORDERS_MAX, type Framing, type HouseExpression, type HouseOwnerStock, type HouseOwnerStockCatalog, type HouseOwnerStockPicture, type HousePersonView, type HouseStockOrderDraft, type HouseStockProgressWithOrders } from "@penelope/contract";

import { validOrder } from "../src/model/stock.ts";

export const STOCK_SCENES = ["ready", "shortage", "working", "unavailable", "full", "no-catalog", "legacy"] as const;
type Scene = typeof STOCK_SCENES[number];
const revision = "a".repeat(40);
const outfit = "knit";
const currentMood = "happy";
const targets = { current_mood: 4, other_moods: 1, named: 1 };
const date = "2026-12-01T15:00:00Z";
const seededOrder = "b4dbda52-44b4-4303-a0b2-73ff5555eaad";
const catalog: HouseOwnerStockCatalog = {
  avatar_revision: revision,
  outfits: [
    { id: outfit, name: "白いニット", sample: "1".repeat(64) },
    { id: "jacket", name: "黒のジャケット", sample: "2".repeat(64) },
    { id: "apron", name: "生成りのエプロン", sample: "3".repeat(64) },
    { id: "coat", name: "藤色のコート" },
  ],
  poses: [
    { id: "wave", name: "手を振る", named: false, full_only: false },
    { id: "walk", name: "歩く", named: false, full_only: true },
    { id: "peace", name: "ピース", named: true, full_only: false, sample: "4".repeat(64), moods: ["happy", "laughing"] },
    { id: "rear", name: "後ろ姿", named: true, full_only: true, faceless: true, sample: "5".repeat(64) },
  ],
};
const samples = new Set([...catalog.outfits, ...catalog.poses].flatMap(({ sample }) => sample ? [sample] : []));
const dimensions = { full: [248, 410], knee: [248, 323], bust: [248, 168] } as const;
const assets = Object.fromEntries(FRAMINGS.map((frame) => [frame, readFileSync(new URL(`../../web/dev/assets/pose-${frame}.webp`, import.meta.url))]));

function fixture(scene: Scene, agent: string): HouseOwnerStock {
  const pictures: HouseOwnerStockPicture[] = [];
  const add = (outfit_id: string, pose: typeof catalog.poses[number], face: HouseExpression | null, used = false) => {
    const id = `${agent}-${pictures.length}`;
    const frame = (framing: Framing) => {
      const [width, height] = dimensions[framing];
      return { id: `${id}-${framing}`, width, height };
    };
    pictures.push({
      id, outfit_id, face, pose: { id: pose.id, name: pose.name }, slot: pose.named ? "named" : "pool", used, created_at: date,
      size: 2 ** 20,
      ...(pose.full_only ? { full_only: true, images: { full: frame("full") } }
        : { full_only: false, images: { full: frame("full"), knee: frame("knee"), bust: frame("bust") } }),
    });
  };
  const [wave, walk, peace, rear] = catalog.poses as [typeof catalog.poses[number], typeof catalog.poses[number], typeof catalog.poses[number], typeof catalog.poses[number]];
  for (const face of HOUSE_EXPRESSIONS) {
    if (scene !== "ready" && (face === "worried" || face === "sleepy")) continue;
    for (let i = 0; i < (face === currentMood ? scene === "ready" ? 4 : 2 : 1); i++) add(outfit, i % 2 ? walk : wave, face);
  }
  add(outfit, peace, currentMood, scene !== "ready");
  add(outfit, rear, null);
  add(outfit, wave, "sleepy", true);
  add("jacket", walk, "happy");
  add("jacket", peace, "happy");
  add("apron", wave, "neutral");
  const items: HouseStockProgressWithOrders["items"] = scene === "working" ? [
    { target: { slot: "pool", face: "worried" }, state: "failed" },
    { target: { slot: "order", order_id: seededOrder }, state: "drawing", eta_seconds: 35 },
  ] : [];
  const orders: HouseOwnerStock["orders"] = ["working", "full", "unavailable"].includes(scene) ? [
    { id: seededOrder, outfit_id: "jacket", face: "happy", count: 3, remaining: 2, created_at: date },
    { id: "e0abba98-3673-4822-ac10-1af0d7988842", outfit_id: "coat", face: "sleepy", count: 1, remaining: 1, created_at: date },
  ] : [];
  return {
    status: { avatar_revision: revision, outfit_id: outfit, mood_face: currentMood },
    catalog: scene === "no-catalog" ? null : catalog,
    pictures, orders, ordering: "ready",
    drawer: { state: scene === "unavailable" ? "unavailable" : scene === "working" ? "working" : "idle", avatar_revision: revision, mood_face: currentMood, targets, items },
    stock_full: scene === "full", size: scene === "full" ? 512 * 2 ** 20 : pictures.length * 2 ** 20, max_size: 512 * 2 ** 20,
  };
}

export function stockScenes({ inner, origin }: { inner: string; origin: string }) {
  let scene: Scene = "shortage";
  const residents = new Map<string, HouseOwnerStock>();
  return async (url: URL, request: IncomingMessage, response: ServerResponse): Promise<boolean> => {
    const { pathname } = url;
    if (pathname.startsWith("/__dev/stock/")) {
      const next = STOCK_SCENES.find((name) => pathname === `/__dev/stock/${name}`);
      if (!next) return false;
      scene = next;
      residents.clear();
      response.writeHead(302, { location: "/" }).end();
      return true;
    }
    const route = /^\/api\/agents\/([^/]+)\/stock(?:\/(orders)(?:\/([^/]+))?)?$/.exec(pathname);
    const sample = /^\/api\/agents\/([^/]+)\/samples\/([^/]+)$/.exec(pathname);
    const camera = /^\/api\/camera\/(images|pictures|agents)\/([^/]+)(?:\/retry)?$/.exec(pathname);
    if (!route && !camera && !(sample && samples.has(sample[2]!))) return false;

    const reply = (code: number, body?: unknown) => {
      response.writeHead(code, { "cache-control": "no-store", "content-type": "application/json" }).end(body === undefined ? undefined : JSON.stringify(body));
      return true;
    };
    const webp = (frame: Framing) => {
      response.writeHead(200, { "cache-control": "no-store", "content-type": "image/webp" }).end(assets[frame]);
      return true;
    };
    const auth = await fetch(`${inner}/api/house`, { headers: { cookie: request.headers.cookie ?? "" } });
    if (!auth.ok) return reply(auth.status);
    const person = await auth.json() as HousePersonView;
    const { method } = request;
    if (method !== "GET" && request.headers.origin !== origin) return reply(403, { error: "wrong-origin" });
    const get = (agent: string) => {
      if (!residents.has(agent)) residents.set(agent, fixture(scene, agent));
      return residents.get(agent)!;
    };
    const owner = (id: string) => person.direct.some(({ agent_id }) => agent_id === id);
    if (route) {
      const [, id, orders, orderId] = route;
      if (!id || !owner(id) || scene === "legacy") return reply(404);
      const stock = get(id);
      if (!orders && method === "GET") return reply(200, stock);
      if (orders && orderId === undefined && method === "POST") {
        const draft = await json(request).catch(() => null) as HouseStockOrderDraft | null;
        if (!draft || !Number.isInteger(draft.count) || draft.count < 1 || draft.count > HOUSE_STOCK_ORDER_COUNT_MAX || !validOrder(draft, catalog)) return reply(400);
        if (stock.orders.length >= HOUSE_STOCK_ORDERS_MAX) return reply(409, { error: "order-limit" });
        const order = { ...draft, remaining: draft.count, created_at: date, id: randomUUID() };
        stock.orders.push(order);
        return reply(201, order);
      }
      if (orderId && method === "DELETE") {
        stock.orders = stock.orders.filter(({ id }) => id !== orderId);
        if (stock.drawer) stock.drawer.items = stock.drawer.items.filter(({ target }) => target.slot !== "order" || target.order_id !== orderId);
        return reply(204);
      }
      return reply(404);
    }
    if (sample) return method === "GET" && owner(sample[1]!) ? webp("full") : reply(404);
    const [, kind, key] = camera!;
    if (kind === "agents" && method === "POST") {
      if (!key || !owner(key)) return reply(404);
      const drawer = get(key).drawer;
      for (const item of drawer?.items ?? []) {
        if (item.state === "failed") item.state = "queued";
      }
      return reply(204);
    }
    const frameParam = url.searchParams.get("framing");
    if (kind === "pictures" && !FRAMINGS.some((frame) => frame === frameParam)) return reply(400);
    for (const { agent_id } of person.direct) {
      const stock = get(agent_id);
      for (const picture of stock.pictures) {
        if (kind === "pictures" && method === "DELETE" && picture.id === key) {
          if (picture.full_only && frameParam !== "full") return reply(400);
          stock.pictures = stock.pictures.filter(({ id }) => id !== key);
          stock.size -= picture.size;
          stock.stock_full = false;
          return reply(204);
        }
        if (kind === "images" && method === "GET") {
          const frame = (Object.entries(picture.images) as [Framing, { id: string }][]).find(([, image]) => image.id === key)?.[0];
          if (frame) return webp(frame);
        }
      }
    }
    return reply(kind === "pictures" && method === "DELETE" ? 204 : 404);
  };
}

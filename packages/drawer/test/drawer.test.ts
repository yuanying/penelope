import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import type { DrawerWork, HouseStock, HouseStockOrder, HouseStockProgress, HouseStockUpload, WardrobeResponse } from "@penelope/contract";

import { Drawer, type Drawing, type DrawInput } from "../src/drawer.ts";

const appearance = "body: example body\n";
const params = "steps: 20\n";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const digest = (...items: unknown[]) => hash(JSON.stringify(items));
const figure = digest(hash(appearance), hash(params));
const image = { sample: "sample", frames: { full_only: true, images: { full: "frame" } } } as const;
const coat = { id: "coat", name: "Coat", prompt: "example coat", by: "self", sample: false } as const;
const raincoat = { id: "raincoat", name: "Raincoat", prompt: "example raincoat", by: "self", sample: true } as const;
const still = { id: "still", name: "Still", prompt: "stand still", shape: "portrait", by: "self", full_only: true, named: false, sample: false } as const;
const wave = { ...still, id: "wave", name: "Wave", prompt: "wave", named: true } as const;
const back = { ...still, id: "back", name: "Back", prompt: "facing away", faceless: true, full_only: false, sample: true } as const;

function setup(t: TestContext) {
  const memory = mkdtempSync(join(tmpdir(), "drawer-test-"));
  t.after(() => rmSync(memory, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-C", memory, ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  mkdirSync(join(memory, "avatar"));
  writeFileSync(join(memory, "avatar/appearance.yaml"), appearance);
  writeFileSync(join(memory, "avatar/sdctl-params.yaml"), params);
  function commit() {
    git("add", "avatar");
    git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "avatar");
    return git("rev-parse", "HEAD:avatar");
  }
  const wardrobe: WardrobeResponse = { avatar_revision: null, figure_revision: commit(), wearing: "coat", outfits: [{ ...coat }], poses: [{ ...still }, { ...wave }] };
  const work: DrawerWork = { rev: 0, avatar_revision: null, mood_face: null, trials: [] };
  function publish() {
    const { avatar_revision: _, ...materials } = wardrobe;
    work.avatar_revision = wardrobe.avatar_revision = digest(materials);
    work.rev++;
  }
  publish();
  const stock: HouseStock = { rev: 1, retries: 0, pictures: [], camera: { open: true, waiting_poses: ["wave"] },
    size: 0, max_size: 1000, orders: [], stock_full: false };
  const stop = new AbortController();
  let now = 1_800_000_000_000;
  const requests: { path: string; body: string }[] = [];
  const draws: string[] = [];
  const delays: number[] = [];
  const backend = { url: "https://backend.example.com", token: "backend" };
  const house = { origin: new URL("https://house.example.com"), token: "house" };
  const rig = {
    work, stock, requests, draws, delays, memory, wardrobe, publish, stop, now: () => now,
    commitFigure: () => { wardrobe.figure_revision = commit(); publish(); },
    advance: (ms: number) => { now += ms; },
    deletions: [] as string[],
    sent: [] as { url: string; method: string; headers: Headers; redirect: RequestRedirect | undefined }[],
    houseGet: (_wait: number) => new Response(JSON.stringify(stock)),
    write(path: string, body: string): Response {
      if (path.includes("pictures/")) {
        const upload = JSON.parse(body) as HouseStockUpload;
        stock.pictures.push({ ...upload, id: path.split("/").at(-1)!, used: false, size: 1, created_at: "2027-01-01T00:00:00Z" });
        stock.rev++;
      }
      if (path.includes("trials/") && JSON.parse(body).state !== "drawing") work.trials = [];
      return new Response(null, { status: path.includes("pictures/") ? 201 : 204 });
    },
    draw: async (_input: DrawInput): Promise<Drawing> => image,
    onWait: (_ms: number) => {},
    async run(attempts = 2) {
      const drawer = new Drawer({ backend, house, memory, counts: { current: 2, other: 0, named: 1, attempts } }, {
        fetch: async (url, init) => {
          rig.sent.push({ url: String(url), method: init?.method ?? "GET", headers: new Headers(init?.headers), redirect: init?.redirect });
          const { pathname, searchParams } = new URL(String(url));
          if (init?.method === "DELETE") {
            rig.deletions.push(pathname);
            return new Response(null, { status: 204 });
          }
          if (init?.method === "PUT") {
            requests.push({ path: pathname, body: String(init.body) });
            return rig.write(pathname, String(init.body));
          }
          const wait = Number(searchParams.get("wait"));
          if (wait && pathname.endsWith("work")) {
            return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true }));
          }
          if (pathname === "/v1/wardrobe") return Response.json(wardrobe);
          return pathname.endsWith("work") ? Response.json(work) : rig.houseGet(wait);
        },
        draw: async (input) => {
          draws.push(input.pose.prompt);
          if (draws.length > 10) {
            stop.abort();
            throw new Error("drawer did not converge");
          }
          return rig.draw(input);
        },
        now: () => now,
        delay: async (ms, signal) => {
          if (signal.aborted) return;
          delays.push(ms);
          now += ms;
          rig.onWait(ms);
        },
        log: () => {},
      });
      await drawer.run(stop.signal);
    },
  };
  return rig;
}

const raincoatOrder: HouseStockOrder = {
  id: "b1e7fd96-3ff9-4dcc-b872-11ed005cfe1d", outfit_id: "raincoat", face: "happy", pose_id: "wave",
  count: 1, remaining: 1, created_at: "2027-01-01T00:00:00Z",
};

function withOrders(t: TestContext, orders: HouseStockOrder[], stocked = true) {
  const rig = setup(t);
  const { stock } = rig;
  stock.orders = orders;
  const houseGet = rig.houseGet;
  let polls = 0;
  rig.houseGet = (wait) => {
    if (wait && ++polls > 5) rig.stop.abort();
    return houseGet(wait);
  };
  if (stocked) {
    for (const [id, pose, prompt, slot] of [
      ["one", "still", "stand still", "pool"], ["two", "still", "stand still", "pool"], ["three", "wave", "wave", "named"],
    ] as const) {
      stock.pictures.push({ id, outfit_id: "coat", face: "neutral", pose: { id: pose, name: pose }, slot, full_only: true,
        source: { figure, outfit: digest("example coat"), pose: digest(prompt, null, false, true, "portrait"), face: "neutral" },
        used: false, size: 1, created_at: "2027-01-01T00:00:00Z" });
    }
  }
  rig.wardrobe.outfits = [{ ...coat, sample: true }, { ...raincoat }];
  for (const pose of rig.wardrobe.poses) pose.sample = true;
  rig.publish();
  const write = rig.write;
  rig.write = (path, body) => {
    if (path.includes("pictures/")) {
      const { order_id } = JSON.parse(body) as HouseStockUpload;
      const order = stock.orders.find(({ id }) => id === order_id);
      if (order && --order.remaining === 0) stock.orders = stock.orders.filter(({ id }) => id !== order_id);
    }
    return write(path, body);
  };
  return { rig, stock };
}

const trial = {
  id: "57664ce4-788c-47d1-bd2f-770798115128",
  kind: "pose",
  sketch: { prompt: "test pose", full_only: true },
  outfit_prompt: "example coat",
  outfit: { id: "coat", name: "Coat" },
  source: { figure, outfit: digest("example coat"), pose: digest("test pose", null, false, true, "portrait"), face: "happy" },
} as const;

test("draws the trial, empty camera pool, requested named pose, outfit sample, remaining pool, then pose samples", async (t) => {
  const rig = setup(t);
  rig.work.trials = [trial];
  const write = rig.write;
  rig.write = (path, body) => {
    const response = write(path, body);
    if (path.endsWith("samples/poses/wave")) rig.stop.abort();
    if (path.includes("samples/")) {
      const [, kind, id] = /samples\/(outfits|poses)\/(.+)/.exec(path)!;
      const items = kind === "outfits" ? rig.wardrobe.outfits : rig.wardrobe.poses;
      items.find((item) => item.id === id)!.sample = true;
      rig.publish();
    }
    return response;
  };
  await rig.run();
  assert.deepEqual(rig.draws, ["test pose", "stand still", "wave", "standing, facing viewer, arms at sides", "stand still", "stand still", "wave"]);
  const done = rig.requests.find(({ path, body }) => path.includes("trials/") && JSON.parse(body).state === "done");
  assert.equal(JSON.parse(done!.body).source.face, "happy");
});

test("the house gets the house token and JSON without redirects, and the backend gets the backend token", async (t) => {
  const rig = setup(t);
  rig.work.trials = [trial];
  rig.write = (path, body) => {
    if (path.includes("pictures/")) rig.stop.abort();
    return new Response(null, { status: path.includes("pictures/") ? 201 : 204 });
  };
  await rig.run();
  const house = rig.sent.filter(({ url }) => url.startsWith("https://house.example.com/v1/agent/stock"));
  const backend = rig.sent.filter(({ url }) => url.startsWith("https://backend.example.com/v1/"));
  assert.deepEqual(new Set(house.map(({ method }) => method)), new Set(["GET", "PUT"]));
  assert.deepEqual(new Set(backend.map(({ method }) => method)), new Set(["GET", "PUT"]));
  assert.equal(house.length + backend.length, rig.sent.length);
  for (const { method, headers, redirect } of house) {
    assert.equal(headers.get("authorization"), "Bearer house");
    assert.equal(headers.get("content-type"), method === "PUT" ? "application/json" : null);
    assert.equal(redirect, "error");
  }
  for (const { method, headers } of backend) {
    assert.equal(headers.get("authorization"), "Bearer backend");
    assert.equal(headers.get("content-type"), method === "PUT" ? "application/json" : null);
  }
});

test("the drawer does not follow the backend's redirects", async (t) => {
  const rig = setup(t);
  rig.work.trials = [trial];
  rig.write = (path) => {
    if (path.includes("pictures/")) rig.stop.abort();
    return new Response(null, { status: path.includes("pictures/") ? 201 : 204 });
  };
  await rig.run();
  const backend = rig.sent.filter(({ url }) => url.startsWith("https://backend.example.com/"));
  assert.ok(backend.length > 0);
  for (const { redirect } of backend) assert.equal(redirect, "error");
});

test("a refused trial result is dropped even when the refusal's body breaks off", async (t) => {
  const rig = setup(t);
  rig.work.trials = [trial];
  rig.houseGet = () => new Response(null, { status: 404 });
  rig.onWait = () => rig.stop.abort();
  const write = rig.write;
  rig.write = (path, body) => JSON.parse(body).state !== "done" ? write(path, body) : new Response(new ReadableStream({
    start(controller) { controller.error(new TypeError("response body interrupted")); },
  }), { status: 413 });
  await rig.run();
  assert.deepEqual(rig.requests.map(({ body }) => JSON.parse(body).state), ["drawing", "done", "failed"]);
});

test("a permanently rejected trial result ends the trial without redrawing", async (t) => {
  const rig = setup(t);
  rig.work.trials = [trial];
  rig.houseGet = () => new Response(null, { status: 404 });
  rig.onWait = () => rig.stop.abort();
  const write = rig.write;
  rig.write = (path, body) => JSON.parse(body).state === "done" ? new Response(null, { status: 413 }) : write(path, body);
  await rig.run();
  assert.deepEqual(rig.draws, ["test pose"]);
  assert.deepEqual(rig.requests.map(({ body }) => JSON.parse(body).state), ["drawing", "done", "failed"]);
});

test("refreshes progress within 20 seconds across consecutive drawings for the same slot", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const rig = setup(t);
  rig.stock.camera.waiting_poses = [];
  rig.wardrobe.outfits[0]!.sample = true;
  rig.publish();
  const start = rig.now();
  const progress: { at: number; body: string }[] = [];
  rig.draw = async () => {
    if (rig.draws.length === 1) {
      rig.advance(14_000);
      t.mock.timers.tick(14_000);
    } else {
      // The heartbeat fires just before the wall clock reaches the deduplication cutoff.
      rig.advance(999);
      t.mock.timers.tick(1_000);
      rig.advance(6_001);
      t.mock.timers.tick(6_001);
    }
    return image;
  };
  const write = rig.write;
  rig.write = (path, body) => {
    if (path.endsWith("progress")) progress.push({ at: rig.now(), body });
    const response = write(path, body);
    if (rig.stock.pictures.length === 2) rig.stop.abort();
    return response;
  };
  await rig.run();
  assert.deepEqual(rig.draws, ["stand still", "stand still"]);
  for (const [i, { at, body }] of progress.entries()) {
    assert.equal(body, progress[0]!.body);
    assert.ok(at - (progress[i - 1]?.at ?? start) <= 20_000, "drawing progress went quiet for more than 20 seconds");
  }
  assert.ok(rig.now() - (progress.at(-1)?.at ?? start) <= 20_000);
});

test("draws a pose trial when the wardrobe has no saved poses", async (t) => {
  const rig = setup(t);
  rig.wardrobe.poses = [];
  rig.publish();
  rig.work.trials = [trial];
  const write = rig.write;
  rig.write = (path, body) => {
    if (path.includes("trials/") && JSON.parse(body).state !== "drawing") rig.stop.abort();
    return write(path, body);
  };
  await rig.run();
  assert.deepEqual(rig.draws, ["test pose"]);
  assert.ok(rig.requests.some(({ path, body }) => path.includes("trials/") && JSON.parse(body).state === "done"));
});

test("draws the outfit trial's tags with no outfit worn", async (t) => {
  const rig = setup(t);
  rig.wardrobe.wearing = null;
  rig.work.mood_face = "happy";
  rig.publish();
  const prompt = "yellow raincoat";
  const pose = "standing, facing viewer, arms at sides";
  rig.work.trials = [{ id: trial.id, kind: "outfit", outfit_prompt: prompt, sketch: { prompt: pose },
    source: { figure, outfit: digest(prompt), pose: digest(pose, null, false, false, "portrait"), face: "neutral" } }];
  rig.draw = async ({ outfitPrompt }) => {
    assert.equal(outfitPrompt, prompt);
    return { sample: "sample", frames: { full_only: false, images: { full: "full", knee: "knee", bust: "bust" } } };
  };
  const write = rig.write;
  rig.write = (path, body) => {
    if (path.includes("trials/") && JSON.parse(body).state !== "drawing") rig.stop.abort();
    return write(path, body);
  };
  await rig.run();
  const done = rig.requests.find(({ path, body }) => path.endsWith(`/trials/${trial.id}`) && JSON.parse(body).state === "done");
  assert.deepEqual(done && JSON.parse(done.body).source, {
    figure, outfit: digest(prompt), pose: digest(pose, null, false, false, "portrait"), face: "neutral",
  });
  assert.deepEqual(rig.draws, [pose]);
});

test("a committed change during rendering discards the old drawing, but worktree edits are not drawing input", async (t) => {
  const rig = setup(t);
  writeFileSync(join(rig.memory, "avatar/appearance.yaml"), "body: new body\n");
  const used: string[] = [];
  rig.draw = async ({ body }) => {
    used.push(body);
    if (used.length === 1) {
      rig.commitFigure();
    }
    return image;
  };
  const write = rig.write;
  rig.write = (path, body) => {
    if (path.includes("pictures/")) rig.stop.abort();
    return write(path, body);
  };
  await rig.run();
  assert.deepEqual(used, ["example body", "new body"]);
  assert.equal(JSON.parse(rig.requests.find(({ path }) => path.includes("pictures/"))!.body).source.figure, digest(hash("body: new body\n"), hash(params)));
});

test("retries the same ID and body after a transport error and a stale sync, without drawing again", async (t) => {
  const rig = setup(t);
  const write = rig.write;
  const sent: [string, string][] = [];
  rig.houseGet = (wait) => {
    if (wait) rig.stock.rev++;
    return new Response(JSON.stringify(rig.stock));
  };
  rig.write = (path, body) => {
    if (!path.includes("pictures/")) return write(path, body);
    sent.push([path, body]);
    if (sent.length === 1) throw new TypeError("offline");
    if (sent.length === 2) return Response.json({ error: "stale-source" }, { status: 409 });
    rig.stop.abort();
    return write(path, body);
  };
  await rig.run();
  assert.deepEqual(rig.draws, ["stand still"]);
  assert.match(sent[0]![0], /[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  assert.deepEqual(sent, [sent[0], sent[0], sent[0]]);
});

test("507 pauses stock drawing without deleting pictures, and resumes after space is freed", async (t) => {
  const rig = setup(t);
  const write = rig.write;
  for (const item of [...rig.wardrobe.outfits, ...rig.wardrobe.poses]) item.sample = true;
  rig.publish();
  let polls = 0;
  rig.houseGet = (wait) => {
    if (wait && ++polls === 2) {
      rig.stock.stock_full = false;
      rig.stock.rev++;
    }
    return new Response(JSON.stringify(rig.stock));
  };
  let uploads = 0;
  rig.write = (path, body) => {
    if (!path.includes("pictures/")) return write(path, body);
    if (++uploads === 1) {
      rig.stock.stock_full = true;
      rig.stock.rev++;
      return Response.json({ error: "stock-full" }, { status: 507 });
    }
    assert.equal(rig.stock.stock_full, false);
    rig.stop.abort();
    return write(path, body);
  };
  await rig.run();
  assert.equal(uploads, 2);
  assert.deepEqual(rig.deletions, []);
});

test("a 404 house is checked again after 60 seconds and does not prevent backend trials", async (t) => {
  const rig = setup(t);
  rig.work.trials = [trial];
  let old = true;
  rig.houseGet = () => old ? new Response(null, { status: 404 }) : new Response(JSON.stringify(rig.stock));
  rig.onWait = (ms) => { if (ms === 60_000) old = false; };
  const write = rig.write;
  rig.write = (path, body) => {
    if (path.startsWith("/v1/agent/stock")) assert.equal(old, false);
    if (path.includes("pictures/")) rig.stop.abort();
    return write(path, body);
  };
  await rig.run();
  assert.deepEqual(rig.draws, ["test pose", "stand still"]);
  assert.deepEqual(rig.delays, [60_000]);
});

// Guards the house's backoff: each failed stock read in a row doubles the wait, and a good read starts it over.
test("failed stock reads double the wait until a good read starts it over", async (t) => {
  const { rig } = withOrders(t, []);
  const houseGet = rig.houseGet;
  let reads = 0;
  rig.houseGet = (wait) => !wait && ++reads !== 4 ? new Response(null, { status: 503 }) : houseGet(wait);
  rig.onWait = () => { if (rig.delays.length === 4) rig.stop.abort(); };
  await rig.run();
  assert.deepEqual(rig.delays, [2_000, 4_000, 8_000, 2_000]);
});

test("exhausted mask attempts report a failed target and advance to another target", async (t) => {
  const rig = setup(t);
  rig.draw = async ({ pose }) => pose.prompt === "stand still" ? { rejected: "head-edge" } : image;
  const write = rig.write;
  rig.write = (path, body) => {
    if (path.includes("pictures/")) rig.stop.abort();
    return write(path, body);
  };
  await rig.run();
  assert.deepEqual(rig.draws, ["stand still", "stand still", "wave"]);
  const progress = rig.requests.filter(({ path }) => path.endsWith("progress"));
  assert.ok(progress.some(({ body }) => JSON.parse(body).items.some((item: unknown) => JSON.stringify(item) === JSON.stringify({ target: { slot: "pool", face: "neutral" }, state: "failed" }))));
});

test("an unavailable renderer backs off and the house shows unavailable until drawing can resume", async (t) => {
  const rig = setup(t);
  const start = rig.now();
  const attempts: number[] = [];
  rig.draw = async () => {
    attempts.push(rig.now() - start);
    if (attempts.length <= 2) throw new Error("rendering unavailable");
    return image;
  };
  const write = rig.write;
  rig.write = (path, body) => {
    if (path.includes("pictures/")) rig.stop.abort();
    return write(path, body);
  };
  await rig.run();
  assert.deepEqual(attempts, [0, 30_000, 90_000]);
  assert.ok(rig.requests.some(({ path, body }) => path.endsWith("progress") && JSON.parse(body).state === "unavailable"));
});

test("a stock response without orders does not start stock work", async (t) => {
  const rig = setup(t);
  const { rev, retries, pictures, camera, size, max_size } = rig.stock;
  rig.houseGet = () => Response.json({ rev, retries, pictures, camera, size, max_size });
  rig.onWait = () => rig.stop.abort();
  await rig.run();
  assert.deepEqual(rig.draws, []);
  assert.deepEqual(rig.requests, []);
});

test("replenishes before drawing eligible orders in received order for their requested clothes and face", async (t) => {
  const second = { ...raincoatOrder, id: "c2e7fd96-3ff9-4dcc-b872-11ed005cfe1d", face: "sad" } as const;
  const { rig } = withOrders(t, [{ ...raincoatOrder, id: "d3e7fd96-3ff9-4dcc-b872-11ed005cfe1d", outfit_id: "missing" }, { ...raincoatOrder }, second], false);
  const write = rig.write;
  const uploads: [string | undefined, string, string | null][] = [];
  const inputs: [string, string | null][] = [];
  rig.draw = async ({ outfitPrompt, source }) => {
    inputs.push([outfitPrompt, source.face]);
    return image;
  };
  rig.write = (path, body) => {
    if (path.includes("pictures/")) {
      const { order_id, outfit_id, face } = JSON.parse(body) as HouseStockUpload;
      uploads.push([order_id, outfit_id, face]);
      if (order_id === second.id) rig.stop.abort();
    }
    return write(path, body);
  };
  rig.onWait = () => rig.stop.abort();
  await rig.run();
  assert.deepEqual(uploads, [
    [undefined, "coat", "neutral"], [undefined, "coat", "neutral"], [undefined, "coat", "neutral"],
    [raincoatOrder.id, "raincoat", "happy"], [second.id, "raincoat", "sad"],
  ]);
  assert.deepEqual(inputs.slice(-2), [["example raincoat", "happy"], ["example raincoat", "sad"]]);
});

test("an order without a pose uses the compatible pose with fewer unused pictures", async (t) => {
  const { pose_id: _pose, ...order } = raincoatOrder;
  const { rig, stock } = withOrders(t, [order]);
  rig.wardrobe.poses.push(back, { ...still, id: "jump", name: "Jump", prompt: "jumping", moods: ["happy"], full_only: false, sample: true });
  rig.publish();
  stock.pictures.push({ ...stock.pictures[0]!, id: "raincoat-one", outfit_id: "raincoat", face: "happy",
    source: { ...stock.pictures[0]!.source, outfit: digest("example raincoat"), face: "happy" } });
  const write = rig.write;
  rig.write = (path, body) => {
    if (path.includes("pictures/")) rig.stop.abort();
    return write(path, body);
  };
  await rig.run();
  const upload = JSON.parse(rig.requests.find(({ path }) => path.includes("pictures/"))!.body) as HouseStockUpload;
  assert.equal(upload.pose.id, "jump");
});

test("an order draws only its remaining count even if matching unused pictures already exist", async (t) => {
  const { rig, stock } = withOrders(t, [{ ...raincoatOrder, count: 3, remaining: 2 }]);
  const wave = stock.pictures.find(({ pose }) => pose.id === "wave")!;
  stock.pictures.push({ ...wave, id: "already-drawn", outfit_id: "raincoat", face: "happy",
    source: { ...wave.source, outfit: digest("example raincoat"), face: "happy" } });
  const houseGet = rig.houseGet;
  rig.houseGet = (wait) => {
    if (wait) rig.stop.abort();
    return houseGet(wait);
  };
  await rig.run();
  const orders = rig.requests.filter(({ path }) => path.includes("pictures/")).map(({ body }) => JSON.parse(body).order_id);
  assert.deepEqual(orders, [raincoatOrder.id, raincoatOrder.id]);
});

test("an order for a faceless pose draws and uploads it without a face", async (t) => {
  const { rig } = withOrders(t, [{ ...raincoatOrder, face: null, pose_id: "back" }]);
  rig.wardrobe.poses.push(back);
  rig.publish();
  let drawnFace: DrawInput["source"]["face"] | undefined;
  rig.draw = async ({ source }) => {
    drawnFace = source.face;
    return image;
  };
  const write = rig.write;
  rig.write = (path, body) => {
    if (path.includes("pictures/")) rig.stop.abort();
    return write(path, body);
  };
  await rig.run();
  const upload = JSON.parse(rig.requests.find(({ path }) => path.includes("pictures/"))!.body) as HouseStockUpload;
  assert.deepEqual([upload.pose.id, drawnFace, upload.face, upload.source.face], ["back", null, null, null]);
});

test("an order upload retried after a failed delivery keeps its ID and body", async (t) => {
  const { rig } = withOrders(t, [{ ...raincoatOrder }]);
  const write = rig.write;
  const uploads: [string, string][] = [];
  rig.write = (path, body) => {
    if (!path.includes("pictures/")) return write(path, body);
    uploads.push([path, body]);
    if (uploads.length === 1) return new Response(null, { status: 502 });
    rig.stop.abort();
    return write(path, body);
  };
  rig.onWait = (ms) => { if (ms > 2000) rig.stop.abort(); };
  await rig.run();
  assert.equal(uploads.length, 2);
  assert.equal(JSON.parse(uploads[0]![1]).order_id, raincoatOrder.id);
  assert.deepEqual(uploads[1], uploads[0]);
});

for (const cancel of ["during drawing", "after a failed upload"] as const) {
  test(`a cancellation ${cancel} discards the drawing before the next upload`, async (t) => {
    const { rig, stock } = withOrders(t, [{ ...raincoatOrder }]);
    const cancelOrder = () => { stock.orders = []; stock.rev++; };
    const write = rig.write;
    rig.draw = async () => {
      if (cancel === "during drawing") cancelOrder();
      return image;
    };
    rig.write = (path, body) => {
      if (!path.includes("pictures/")) return write(path, body);
      return new Response(null, { status: 502 });
    };
    let waits = 0;
    rig.onWait = () => {
      if (cancel === "after a failed upload" && ++waits === 1) cancelOrder();
      else rig.stop.abort();
    };
    await rig.run();
    const uploads = rig.requests.filter(({ path }) => path.includes("pictures/"));
    assert.deepEqual(uploads.map(({ body }) => JSON.parse(body).order_id), cancel === "during drawing" ? [] : [raincoatOrder.id]);
    assert.deepEqual(rig.draws, ["wave"]);
  });
}

test("changing the worn outfit and mood during drawing does not invalidate an order", async (t) => {
  const { rig } = withOrders(t, [{ ...raincoatOrder }]);
  rig.draw = async () => {
    rig.wardrobe.wearing = "raincoat";
    rig.work.mood_face = "sad";
    rig.publish();
    return image;
  };
  const write = rig.write;
  rig.write = (path, body) => {
    if (path.includes("pictures/")) rig.stop.abort();
    return write(path, body);
  };
  await rig.run();
  const upload = JSON.parse(rig.requests.find(({ path }) => path.includes("pictures/"))!.body) as HouseStockUpload;
  assert.equal(upload.order_id, raincoatOrder.id);
  assert.equal(upload.face, "happy");
});

test("a committed change to the ordered outfit replaces the pending picture before retry", async (t) => {
  const { rig } = withOrders(t, [{ ...raincoatOrder }]);
  const write = rig.write;
  const uploads: { path: string; outfit: string }[] = [];
  rig.write = (path, body) => {
    if (!path.includes("pictures/")) return write(path, body);
    uploads.push({ path, outfit: JSON.parse(body).source.outfit });
    if (uploads.length === 1) return new Response(null, { status: 502 });
    rig.stop.abort();
    return write(path, body);
  };
  rig.onWait = () => {
    rig.wardrobe.outfits.find(({ id }) => id === "raincoat")!.prompt = "new raincoat";
    rig.publish();
  };
  await rig.run();
  assert.deepEqual(uploads.map(({ outfit }) => outfit), [digest("example raincoat"), digest("new raincoat")]);
  assert.notEqual(uploads[1]!.path, uploads[0]!.path);
});

test("stale-order discards the picture without delaying another eligible attempt", async (t) => {
  const { rig } = withOrders(t, [{ ...raincoatOrder }]);
  const write = rig.write;
  const uploads: string[] = [];
  rig.write = (path, body) => {
    if (!path.includes("pictures/")) return write(path, body);
    uploads.push(path);
    if (uploads.length === 1) return Response.json({ error: "stale-order" }, { status: 409 });
    rig.stop.abort();
    return write(path, body);
  };
  rig.onWait = () => rig.stop.abort();
  await rig.run();
  assert.deepEqual(rig.draws, ["wave", "wave"]);
  assert.notEqual(uploads[1], uploads[0]);
});

for (const state of ["idle", "unavailable"] as const) {
  test(`an ${state} drawer reports its plan again while the house long poll is open`, async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const { rig } = withOrders(t, state === "idle" ? [] : [{ ...raincoatOrder }]);
    rig.draw = async () => { throw new Error("renderer offline"); };
    const houseGet = rig.houseGet;
    rig.houseGet = (wait) => {
      if (wait) {
        rig.advance(20_000);
        t.mock.timers.tick(20_000);
        rig.stop.abort();
      }
      return houseGet(wait);
    };
    await rig.run();
    const reports: HouseStockProgress[] = rig.requests.filter(({ path }) => path.endsWith("/progress")).map(({ body }) => JSON.parse(body));
    const report = { state, avatar_revision: rig.work.avatar_revision, mood_face: "neutral", targets: { current_mood: 2, other_moods: 0, named: 1 },
      items: state === "idle" ? [] : [{ target: { slot: "order", order_id: raincoatOrder.id }, state: "queued" }] };
    assert.deepEqual(reports.slice(state === "idle" ? 0 : 1), [report, report]);
  });
}

test("order progress puts drawing before queued work and failures last", async (t) => {
  const { rig } = withOrders(t, [{ ...raincoatOrder }], false);
  rig.draw = async ({ pose }) => {
    if (pose.prompt === "stand still") return { rejected: "head-edge" };
    rig.stop.abort();
    return image;
  };
  await rig.run();
  const report = JSON.parse(rig.requests.filter(({ path }) => path.endsWith("/progress")).at(-1)!.body) as HouseStockProgress;
  assert.deepEqual(report.items, [
    { target: { slot: "named", pose_id: "wave" }, state: "drawing" },
    { target: { slot: "order", order_id: raincoatOrder.id }, state: "queued" },
    { target: { slot: "pool", face: "neutral" }, state: "failed" },
  ]);
});

for (const failed of ["GET", "long poll"] as const) {
  test(`a failed stock ${failed} stops progress until a successful stock read`, async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const { rig } = withOrders(t, []);
    const houseGet = rig.houseGet;
    let phase: "online" | "polling" | "offline" | "recovered" = "online";
    let canRecover = false;
    rig.houseGet = (wait) => {
      if (wait && phase === "online") {
        if (failed === "GET") phase = "polling";
        else {
          phase = "offline";
          return new Response(null, { status: 503 });
        }
      } else if (!wait && phase === "polling") {
        phase = "offline";
        return new Response(null, { status: 503 });
      }
      if (!wait && canRecover) phase = "recovered";
      return houseGet(wait);
    };
    rig.onWait = () => {
      if (phase !== "offline") return;
      rig.advance(15_000);
      t.mock.timers.tick(15_000);
      canRecover = true;
    };
    const write = rig.write;
    const reports: string[] = [];
    rig.write = (path, body) => {
      if (path.endsWith("/progress")) {
        reports.push(phase);
        if (phase === "recovered") rig.stop.abort();
      }
      return write(path, body);
    };
    await rig.run();
    assert.deepEqual(reports, ["online", "recovered"]);
  });
}

test("reconnection retries a failed progress PUT without deduplicating against the old connection", async (t) => {
  const { rig } = withOrders(t, []);
  let disconnected = false;
  let reconnectedAt: number | undefined;
  const houseGet = rig.houseGet;
  rig.houseGet = (wait) => {
    if (wait && !disconnected) {
      disconnected = true;
      return new Response(null, { status: 503 });
    }
    if (!wait && disconnected) reconnectedAt ??= rig.now();
    return houseGet(wait);
  };
  const reports: { at: number; body: string }[] = [];
  const write = rig.write;
  rig.write = (path, body) => {
    if (path.endsWith("/progress")) {
      reports.push({ at: rig.now(), body });
      if (reports.length === 2) return new Response(null, { status: 503 });
      if (reports.length === 3) rig.stop.abort();
    }
    return write(path, body);
  };
  await rig.run();
  assert.equal(reports.length, 3);
  assert.equal(new Set(reports.map(({ body }) => body)).size, 1);
  assert.equal(reports[1]!.at, reconnectedAt);
  assert.ok(reports[2]!.at - reports[1]!.at < 15_000);
});

test("a faceless pool drawing moves to the new mood target before upload", async (t) => {
  const { rig } = withOrders(t, []);
  rig.wardrobe.poses[0] = { ...still, sample: true, faceless: true };
  rig.publish();
  rig.draw = async () => {
    rig.work.mood_face = "happy";
    rig.work.rev++;
    return image;
  };
  const write = rig.write;
  rig.write = (path, body) => {
    if (path.includes("pictures/")) rig.stop.abort();
    return write(path, body);
  };
  await rig.run();
  const report = JSON.parse(rig.requests.filter(({ path }) => path.endsWith("/progress")).at(-1)!.body) as HouseStockProgress;
  assert.deepEqual(report.items.filter(({ state }) => state === "drawing"), [{ target: { slot: "pool", face: "happy" }, state: "drawing" }]);
});

test("progress does not advertise an avatar revision without a usable plan", async (t) => {
  const { rig } = withOrders(t, []);
  rmSync(join(rig.memory, "avatar/sdctl-params.yaml"));
  rig.commitFigure();
  await rig.run();
  const report = JSON.parse(rig.requests.find(({ path }) => path.endsWith("/progress"))!.body) as HouseStockProgress;
  assert.equal(report.avatar_revision, null);
});

test("progress omits queued orders when the house reports full stock", async (t) => {
  const { rig, stock } = withOrders(t, [{ ...raincoatOrder }]);
  stock.stock_full = true;
  await rig.run();
  const report = JSON.parse(rig.requests.find(({ path }) => path.endsWith("/progress"))!.body) as HouseStockProgress;
  assert.deepEqual(report.items, []);
});

test("without a current outfit draws the specified order but not poses for the current outfit", async (t) => {
  const { rig } = withOrders(t, [{ ...raincoatOrder }], false);
  rig.wardrobe.wearing = null;
  rig.wardrobe.poses[0]!.sample = false;
  rig.publish();
  await rig.run();
  assert.deepEqual(rig.draws, ["wave"]);
  const upload = JSON.parse(rig.requests.find(({ path }) => path.includes("pictures/"))!.body) as HouseStockUpload;
  assert.equal(upload.order_id, raincoatOrder.id);
});

test("draws outfit samples without a current outfit, even while stock is full", async (t) => {
  const { rig, stock } = withOrders(t, [{ ...raincoatOrder }]);
  stock.stock_full = true;
  rig.wardrobe.wearing = null;
  rig.wardrobe.outfits.find(({ id }) => id === "raincoat")!.sample = false;
  rig.publish();
  const seen: string[] = [];
  rig.draw = async ({ outfitPrompt }) => {
    seen.push(outfitPrompt);
    return image;
  };
  const write = rig.write;
  rig.write = (path, body) => {
    if (path.endsWith("/samples/outfits/raincoat")) rig.stop.abort();
    return write(path, body);
  };
  rig.onWait = () => rig.stop.abort();
  await rig.run();
  assert.deepEqual(seen, ["example raincoat"]);
  assert.ok(rig.requests.some(({ path }) => path === "/v1/wardrobe/samples/outfits/raincoat"));
});

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import type { DrawerWork, HouseStock, HouseStockUpload } from "@penelope/contract";

import { Drawer, type DrawInput } from "../src/drawer.ts";

const appearance = "body: example body\n";
const params = "steps: 20\n";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const digest = (...items: unknown[]) => hash(JSON.stringify(items));
const figure = digest(hash(appearance), hash(params));
const image = { sample: "sample", frames: { full_only: true, images: { full: "frame" } } } as const;
const baseFiles = {
  "appearance.yaml": appearance,
  "sdctl-params.yaml": params,
  "wardrobe.yaml": "wearing: coat\noutfits: [{id: coat, name: Coat, prompt: example coat}]\n",
  "poses.yaml": `poses:
  - {id: still, name: Still, prompt: stand still, full_only: true}
  - {id: wave, name: Wave, prompt: wave, full_only: true, named: true}
`,
};

function setup(t: TestContext) {
  const memory = mkdtempSync(join(tmpdir(), "drawer-test-"));
  t.after(() => rmSync(memory, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-C", memory, ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  mkdirSync(join(memory, "avatar"));
  for (const [file, data] of Object.entries(baseFiles)) writeFileSync(join(memory, "avatar", file), data);
  function commit() {
    git("add", "avatar");
    git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "avatar");
    return git("rev-parse", "HEAD:avatar");
  }
  const work: DrawerWork = { rev: 1, avatar_revision: commit(), mood_face: null, trials: [] };
  const stock: HouseStock = { rev: 1, retries: 0, pictures: [], camera: { open: true, waiting_poses: ["wave"] }, size: 0, max_size: 1000 };
  const stop = new AbortController();
  let now = 1_800_000_000_000;
  const requests: { path: string; body: string }[] = [];
  const draws: string[] = [];
  const delays: number[] = [];
  const backend = { url: "https://backend.example.com", token: "backend" };
  const house = { origin: new URL("https://house.example.com"), token: "house" };
  const rig = {
    work, stock, requests, draws, delays, memory, commit, stop, now: () => now,
    advance: (ms: number) => { now += ms; },
    deletions: [] as string[],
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
    draw: async (_input: DrawInput) => image as typeof image | { rejected: string },
    onWait: (_ms: number) => {},
    async run(attempts = 2) {
      const drawer = new Drawer({ backend, house, memory, counts: { current: 2, other: 0, named: 1, attempts } }, {
        fetch: async (url, init) => {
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
          return pathname.endsWith("work") ? new Response(JSON.stringify(work)) : rig.houseGet(wait);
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

const trial = {
  id: "57664ce4-788c-47d1-bd2f-770798115128",
  sketch: { prompt: "test pose", full_only: true },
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
      const dir = join(rig.memory, "avatar", kind === "outfits" ? "wardrobe" : "poses");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${id}.webp`), "sample");
      rig.work.avatar_revision = rig.commit();
      rig.work.rev++;
    }
    return response;
  };
  await rig.run();
  assert.deepEqual(rig.draws, ["test pose", "stand still", "wave", "standing, facing viewer, arms at sides", "stand still", "stand still", "wave"]);
  const done = rig.requests.find(({ path, body }) => path.includes("trials/") && JSON.parse(body).state === "done");
  assert.equal(JSON.parse(done!.body).source.face, "happy");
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
  mkdirSync(join(rig.memory, "avatar/wardrobe"));
  writeFileSync(join(rig.memory, "avatar/wardrobe/coat.webp"), "sample");
  rig.work.avatar_revision = rig.commit();
  const start = rig.now();
  const progress: { at: number; body: string }[] = [];
  rig.draw = async () => {
    if (rig.draws.length === 1) {
      rig.advance(14_000);
      t.mock.timers.tick(14_000);
    } else {
      // The timer can fire before the wall clock reaches the deduplication cutoff.
      rig.advance(14_999);
      t.mock.timers.tick(15_000);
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

test("draws a trial when the committed avatar has no poses file", async (t) => {
  const rig = setup(t);
  rmSync(join(rig.memory, "avatar/poses.yaml"));
  rig.work.avatar_revision = rig.commit();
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

test("a committed change during rendering discards the old drawing, but worktree edits are not drawing input", async (t) => {
  const rig = setup(t);
  writeFileSync(join(rig.memory, "avatar/appearance.yaml"), "body: new body\n");
  const used: string[] = [];
  rig.draw = async ({ body }) => {
    used.push(body);
    if (used.length === 1) {
      rig.work.avatar_revision = rig.commit();
      rig.work.rev++;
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
  for (const [dir, ids] of [["wardrobe", ["coat"]], ["poses", ["still", "wave"]]] as const) {
    mkdirSync(join(rig.memory, "avatar", dir));
    for (const id of ids) writeFileSync(join(rig.memory, "avatar", dir, `${id}.webp`), "sample");
  }
  rig.work.avatar_revision = rig.commit();
  rig.stock.size = 900;
  let polls = 0;
  rig.houseGet = (wait) => {
    if (wait && ++polls === 2) {
      rig.stock.size = 800;
      rig.stock.rev++;
    }
    return new Response(JSON.stringify(rig.stock));
  };
  let uploads = 0;
  rig.write = (path, body) => {
    if (!path.includes("pictures/")) return write(path, body);
    if (++uploads === 1) return Response.json({ error: "stock-full" }, { status: 507 });
    assert.equal(rig.stock.size, 800);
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

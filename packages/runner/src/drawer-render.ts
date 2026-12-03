import { execFile } from "node:child_process";
import { randomInt } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { mapping } from "@penelope/avatar/wardrobe-format";
import type { HouseExpression } from "@penelope/contract";

import type { DrawInput, Drawing } from "./drawer.ts";

const exec = promisify(execFile);
const MODEL = "/opt/penelope/models/isnet-anime.onnx";
const PYTHON = "/opt/penelope/drawer-venv/bin/python";
const CUTOUT = "/opt/penelope/drawer/cutout.py";

const faces: Record<HouseExpression, string> = {
  neutral: "light smile", happy: "smile, happy", laughing: "laughing, open mouth, closed eyes",
  surprised: "surprised, open mouth, wide-eyed", thinking: "thinking, hand on own chin, looking away",
  worried: "worried, furrowed brow", sad: "sad, frown", sleepy: "sleepy, half-closed eyes", angry: "angry, pout",
};

type WebUI = { url: string; token?: string };
type SourceImage = { data: string; width: number; height: number };
type CropMode = "check" | "sample" | "frame" | "crops";
type Cut = { webp?: string; crops?: { knee: SourceImage; bust: SourceImage } } | { rejected: string };
type Cutout = (data: string, mode: CropMode, signal: AbortSignal) => Promise<Cut>;

const size8 = (n: number) => Math.ceil(Math.round(n) / 8) * 8;

export async function renderDrawing(input: DrawInput, webui: WebUI, cut: Cutout, signal: AbortSignal): Promise<Drawing> {
  const { body, outfit, pose, source, kind } = input;
  const config = mapping(input.params);
  if (!config) throw new Error("invalid render settings");
  const { sampler, ...params } = config;
  const seed = randomInt(2 ** 32);
  const tags = [body, outfit.prompt, pose.prompt, source.face === null ? "" : faces[source.face]].filter(Boolean);
  const prompt = [...tags, "full body, solo, simple background, grey background"].join(", ");
  const settings = {
    ...params, ...(sampler === undefined ? {} : { sampler_name: sampler }), prompt, seed,
    batch_size: 1, batch_count: 1, n_iter: 1, enable_hr: false, save_images: false, send_images: true,
    override_settings_restore_afterwards: true,
  };
  async function request(route: "txt2img" | "img2img", extra: Record<string, unknown>): Promise<string> {
    const response = await fetch(`${webui.url.replace(/\/+$/, "")}/sdapi/v1/${route}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(webui.token ? { authorization: `Bearer ${webui.token}` } : {}) },
      body: JSON.stringify({ ...settings, ...extra }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]), redirect: "error",
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error("render request failed");
    }
    const payload = await response.json() as { images?: unknown };
    const image: unknown = Array.isArray(payload.images) ? payload.images[0] : undefined;
    if (typeof image !== "string" || !image || image.length > 24 * 1024 * 1024) throw new Error("invalid rendered image");
    return image;
  }
  const upscale = (data: string, width: number, height: number, crop?: "knee" | "bust") => request("img2img", {
    init_images: [data], width, height, denoising_strength: config.denoising_strength ?? (crop ? 0.35 : 0.3),
    ...(crop ? { prompt: [...tags, crop === "knee" ? "from knees up" : "upper body", "solo, simple background, grey background"].join(", ") } : {}),
  });
  const webp = (image: { webp?: string }) => {
    if (!image.webp) throw new Error("missing cutout");
    return image.webp;
  };
  const [width, height] = pose.shape === "square" ? [1024, 1024] : [896, 1152];
  const base = await request("txt2img", { width, height });
  const checked = await cut(base, kind === "stock" ? "check" : "sample", signal);
  if ("rejected" in checked) return checked;
  if (kind === "sample") return { sample: webp(checked) };
  const sample = kind === "trial" ? { sample: webp(checked) } : {};
  const large = await upscale(base, size8(width * 1.5), size8(height * 1.5));
  const whole = await cut(large, pose.full_only ? "frame" : "crops", signal);
  if ("rejected" in whole) return whole;
  const full = webp(whole);
  if (pose.full_only) return { ...sample, frames: { full_only: true, images: { full } } };
  if (!whole.crops) throw new Error("missing cropped frames");
  const images = { full, knee: "", bust: "" };
  for (const frame of ["knee", "bust"] as const) {
    const crop = whole.crops[frame];
    const data = await upscale(crop.data, size8(crop.width * 1152 / crop.height), 1152, frame);
    const result = await cut(data, "frame", signal);
    if ("rejected" in result) return result;
    images[frame] = webp(result);
  }
  return { ...sample, frames: { full_only: false, images } };
}

const rejected = new Set(["missing-foreground", "missing-background", "head-edge", "side-edge", "multiple-figures", "frame-size"]);

export async function makeRenderer(home: string, webui: WebUI) {
  let cache = home;
  for (const component of [".cache", "penelope", "drawer"]) {
    cache = join(cache, component);
    await mkdir(cache, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    if (!(await lstat(cache)).isDirectory()) throw new Error("drawer cache is not a directory");
  }
  const scratch = join(cache, "scratch");
  await rm(scratch, { recursive: true, force: true });
  await mkdir(scratch, { mode: 0o700 });
  const python = (args: string[], signal: AbortSignal) => exec(PYTHON, ["-IB", CUTOUT, MODEL, ...args], {
    cwd: scratch, env: {}, signal, timeout: 30_000, killSignal: "SIGKILL", maxBuffer: 8192,
  });
  let ready = false;
  const cut: Cutout = async (data, mode, signal) => {
    const dir = await mkdtemp(join(scratch, "image-"));
    try {
      await writeFile(join(dir, "input"), Buffer.from(data.replace(/^data:image\/\w+;base64,/, ""), "base64"), { mode: 0o600, signal });
      const { stdout } = await python([mode, dir], signal);
      const result = JSON.parse(stdout) as { rejected?: string; knee?: [number, number]; bust?: [number, number] };
      if (result.rejected && rejected.has(result.rejected)) return { rejected: result.rejected };
      if (mode === "check") return {};
      const load = async (file: string) => (await readFile(join(dir, file), { signal })).toString("base64");
      const image = await load("image.webp");
      if (mode !== "crops") return { webp: image };
      if (!result.knee || !result.bust) throw new Error("invalid crop sizes");
      return { webp: image, crops: {
        knee: { data: await load("knee.png"), width: result.knee[0], height: result.knee[1] },
        bust: { data: await load("bust.png"), width: result.bust[0], height: result.bust[1] },
      } };
    } catch (error) {
      ready = false;
      throw error;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
  return async (input: DrawInput, signal: AbortSignal) => {
    if (!ready) {
      await python(["probe"], signal);
      ready = true;
    }
    return renderDrawing(input, webui, cut, signal);
  };
}

import sharp from "sharp";

import { imageTypeOf, webpDimensions } from "@penelope/avatar/image";
import { WIDGET_IMAGE_BYTES, WIDGET_IMAGES_BYTES, WIDGET_IMAGE_COUNT, WIDGET_NAME, type HouseWidgetProblem } from "@penelope/contract";

const maxSide = 2048;
export type WidgetImage = { bytes: Buffer; mime: string; width: number; height: number };
type Upload = { body: Record<string, unknown>; images: Map<string, WidgetImage>; problems: [] }
  | { body?: never; images?: never; problems: HouseWidgetProblem[] };

function stillPng(bytes: Buffer) {
  for (let i = 8; i + 12 <= bytes.length;) {
    const type = bytes.toString("latin1", i + 4, i + 8);
    if (type === "acTL") return false;
    i += 12 + bytes.readUInt32BE(i);
    if (type === "IEND") return i === bytes.length;
  }
  return false;
}

async function decode(bytes: Buffer): Promise<WidgetImage | undefined> {
  const mime = imageTypeOf(bytes);
  if (!mime || (mime === "image/png" && !stillPng(bytes))) return;
  if (mime === "image/webp" && !webpDimensions(bytes, { maxBytes: WIDGET_IMAGE_BYTES, maxSide, requireAlpha: false })) return;
  try {
    const image = sharp(bytes, { limitInputPixels: maxSide ** 2, failOn: "warning" });
    const { format, pages, autoOrient: { width, height } } = await image.metadata();
    if (mime !== `image/${format}` || (pages ?? 1) !== 1 || width > maxSide || height > maxSide) return;
    if (mime === "image/gif" && (bytes.readUInt16LE(6) !== width || bytes.readUInt16LE(8) !== height)) return;
    await image.timeout({ seconds: 2 }).raw().toBuffer();
    return { bytes, mime, width, height };
  } catch {
    return;
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export async function readWidgetUpload(input: unknown): Promise<Upload> {
  const reject = (message: string, path = "/images"): Upload => ({ problems: [{ path, message }] });
  if (!record(input)) return reject("Expected a widget object", "/");
  const { images: files = {}, ...body } = input;
  if (!record(files)) return reject("Expected an object of image names and base64 data");
  const names = Object.keys(files);
  if (names.length > WIDGET_IMAGE_COUNT) return reject("Expected at most 4 images");
  const assets = new Set<string>();
  if (Array.isArray(body.components)) {
    for (const c of body.components) {
      if (record(c) && c.component === "Image" && typeof c.asset === "string") assets.add(c.asset);
    }
  }
  if (names.length !== assets.size || names.some(name => !WIDGET_NAME.test(name) || !assets.has(name))) {
    return reject("Supply exactly the images named by Image assets");
  }
  const images = new Map<string, WidgetImage>();
  let total = 0;
  for (const name of names) {
    const data = files[name];
    const path = `/images/${name}`;
    if (typeof data !== "string" || data.length % 4 !== 0) return reject("Expected standard base64", path);
    const size = Buffer.byteLength(data, "base64");
    if (size > WIDGET_IMAGE_BYTES) return reject("Image exceeds 512 KiB", path);
    total += size;
    if (total > WIDGET_IMAGES_BYTES) return reject("Images exceed 1 MiB in total");
  }
  for (const name of names) {
    const data = files[name] as string;
    const bytes = Buffer.from(data, "base64");
    if (bytes.toString("base64") !== data) return reject("Expected standard base64", `/images/${name}`);
    const image = await decode(bytes);
    if (!image) return reject("Expected a still PNG, JPEG, GIF or WebP up to 2048 px per side", `/images/${name}`);
    images.set(name, image);
  }
  return { body, images, problems: [] };
}

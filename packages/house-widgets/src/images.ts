import { WIDGET_IMAGE_BYTES, WIDGET_IMAGES_BYTES, WIDGET_IMAGE_COUNT, WIDGET_NAME, type HouseWidgetProblem } from "@penelope/contract";

export type WidgetImage = { bytes: Buffer; mime: string; width: number; height: number };
type Upload = { body: Record<string, unknown>; images: Map<string, WidgetImage>; problems: [] }
  | { body?: never; images?: never; problems: HouseWidgetProblem[] };

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

type ImageHeader = (bytes: Buffer, maxSide: number) => Omit<WidgetImage, "bytes"> | undefined;

export function readWidgetUpload(input: unknown, header: ImageHeader): Upload {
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
    const image = header(bytes, 2048);
    if (!image) return reject("Expected a PNG, JPEG, GIF or WebP up to 2048 px per side", `/images/${name}`);
    images.set(name, { bytes, ...image });
  }
  return { body, images, problems: [] };
}

import { webpDimensions } from "@penelope/avatar/image";
import { WARDROBE_SAMPLE_MAX_BYTES } from "@penelope/contract";

const webpLimits = {
  sample: { maxBytes: WARDROBE_SAMPLE_MAX_BYTES, maxSide: 768, requireAlpha: false },
  trial: { maxBytes: 8 * 1024 * 1024, maxSide: 2048, requireAlpha: true },
};

export function sampleWebp(bytes: Buffer): boolean {
  return webpDimensions(bytes, webpLimits.sample) !== undefined;
}

export function decodeWebp(value: unknown, kind: keyof typeof webpLimits): Buffer | undefined {
  const limits = webpLimits[kind];
  if (typeof value !== "string" || value.length > Math.ceil(limits.maxBytes / 3) * 4 || value.length % 4 !== 0) return;
  const bytes = Buffer.from(value, "base64");
  if (webpDimensions(bytes, limits) && bytes.toString("base64") === value) return bytes;
}

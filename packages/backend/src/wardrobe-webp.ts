import { WARDROBE_SAMPLE_MAX_BYTES } from "@penelope/contract";

const webpLimits = {
  sample: { bytes: WARDROBE_SAMPLE_MAX_BYTES, edge: 768 },
  trial: { bytes: 8 * 1024 * 1024, edge: 2048 },
};

function validWebp(bytes: Buffer, kind: keyof typeof webpLimits): boolean {
  const limit = webpLimits[kind];
  if (bytes.length > limit.bytes || bytes.length < 26 || bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WEBP" ||
      bytes.readUInt32LE(4) + 8 !== bytes.length) return false;
  let canvas: { width: number; height: number; alpha: boolean } | undefined;
  let frame: { width: number; height: number } | undefined;
  let alpha = false;
  let alphaChunk = false;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const type = bytes.toString("latin1", offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    offset = start + size + (size % 2);
    if (offset > bytes.length) return false;
    switch (type) {
      case "VP8X":
        if (start !== 20 || size !== 10 || (bytes[start]! & 0x02)) return false;
        canvas = { width: bytes.readUIntLE(start + 4, 3) + 1, height: bytes.readUIntLE(start + 7, 3) + 1, alpha: (bytes[start]! & 0x10) !== 0 };
        break;
      case "ALPH":
        if (!canvas?.alpha || frame || alphaChunk || size < 2) return false;
        alphaChunk = true;
        break;
      case "VP8L": {
        if (frame || alphaChunk || size < 6 || bytes[start] !== 0x2f) return false;
        const bits = bytes.readUInt32LE(start + 1);
        if (bits >>> 29) return false;
        alpha = (bits & (1 << 28)) !== 0;
        frame = { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
        break;
      }
      case "VP8 ": {
        if (frame || size < 11 || bytes.readUIntLE(start + 3, 3) !== 0x2a019d || (bytes[start]! & 1)) return false;
        alpha = alphaChunk;
        frame = { width: bytes.readUInt16LE(start + 6) & 0x3fff, height: bytes.readUInt16LE(start + 8) & 0x3fff };
        break;
      }
      case "ANIM": case "ANMF": return false;
    }
  }
  return offset === bytes.length && frame !== undefined && (kind === "sample" || alpha) && frame.width > 0 && frame.height > 0 &&
    frame.width <= limit.edge && frame.height <= limit.edge && (!canvas || (frame.width === canvas.width && frame.height === canvas.height && alpha === canvas.alpha));
}

export function sampleWebp(bytes: Buffer): boolean {
  return validWebp(bytes, "sample");
}

export function decodeWebp(value: unknown, kind: keyof typeof webpLimits): Buffer | undefined {
  if (typeof value !== "string" || value.length > Math.ceil(webpLimits[kind].bytes / 3) * 4 || value.length % 4 !== 0) return;
  const bytes = Buffer.from(value, "base64");
  if (validWebp(bytes, kind) && bytes.toString("base64") === value) return bytes;
}

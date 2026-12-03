import { HOUSE_STANDING_IMAGE_MAX_BYTES, HOUSE_STANDING_IMAGE_MAX_SIDE } from "@penelope/contract";

export function standingWebp(bytes: Buffer): { width: number; height: number } | undefined {
  if (bytes.length < 26 || bytes.length > HOUSE_STANDING_IMAGE_MAX_BYTES || bytes.toString("latin1", 0, 4) !== "RIFF" ||
      bytes.toString("latin1", 8, 12) !== "WEBP" || bytes.readUInt32LE(4) + 8 !== bytes.length) return;

  let canvas: { width: number; height: number } | undefined;
  let frame: { width: number; height: number } | undefined;
  let alphaChunk = false;
  let end = 12;
  while (end + 8 <= bytes.length) {
    const kind = bytes.toString("latin1", end, end + 4);
    const size = bytes.readUInt32LE(end + 4);
    const start = end + 8;
    end = start + size + size % 2;
    if (end > bytes.length) return;
    switch (kind) {
      case "VP8X":
        if (start !== 20 || size !== 10 || (bytes[start]! & 0x12) !== 0x10) return;
        canvas = { width: bytes.readUIntLE(start + 4, 3) + 1, height: bytes.readUIntLE(start + 7, 3) + 1 };
        break;
      case "ALPH":
        if (!canvas || frame || alphaChunk || size < 2) return;
        alphaChunk = true;
        break;
      case "VP8L": {
        if (frame || alphaChunk || size < 6 || bytes[start] !== 0x2f) return;
        const bits = bytes.readUInt32LE(start + 1);
        if (bits >>> 28 !== 1) return;
        frame = { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
        break;
      }
      case "VP8 ":
        if (frame || !alphaChunk || size < 11 || bytes.readUIntLE(start + 3, 3) !== 0x2a019d || (bytes[start]! & 1)) return;
        frame = { width: bytes.readUInt16LE(start + 6) & 0x3fff, height: bytes.readUInt16LE(start + 8) & 0x3fff };
        break;
      case "ANIM": case "ANMF": return;
    }
  }
  if (end === bytes.length && frame && frame.width > 0 && frame.height > 0 &&
      frame.width <= HOUSE_STANDING_IMAGE_MAX_SIDE && frame.height <= HOUSE_STANDING_IMAGE_MAX_SIDE &&
      (!canvas || (canvas.width === frame.width && canvas.height === frame.height))) return frame;
}

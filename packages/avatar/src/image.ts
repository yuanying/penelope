const RIFF = Buffer.from("RIFF");
const WEBP = Buffer.from("WEBP");
const GIF = Buffer.from("GIF8");
const PNG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const JPEG = Uint8Array.of(0xff, 0xd8, 0xff);

function starts(bytes: Uint8Array, prefix: Uint8Array, offset = 0): boolean {
  return prefix.every((byte, i) => bytes[offset + i] === byte);
}

export function hasWebpSignature(bytes: Uint8Array): boolean {
  return starts(bytes, RIFF) && starts(bytes, WEBP, 8);
}

const SIGNATURES = [
  ["image/png", (bytes: Uint8Array) => starts(bytes, PNG)],
  ["image/jpeg", (bytes: Uint8Array) => starts(bytes, JPEG)],
  ["image/gif", (bytes: Uint8Array) => starts(bytes, GIF) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61],
  ["image/webp", hasWebpSignature],
] as const;

export function imageTypeOf(bytes: Uint8Array, { gifPrefixOnly = false } = {}) {
  if (gifPrefixOnly && starts(bytes, GIF)) return "image/gif";
  return SIGNATURES.find(([, matches]) => matches(bytes))?.[0];
}

function jpegDimensions(bytes: Buffer) {
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) return;
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset + 3 > bytes.length) return;
    const marker = bytes[offset++]!;
    if (marker === 0xda || marker === 0xd9) return;
    const size = bytes.readUInt16BE(offset);
    if (size < 2 || offset + size > bytes.length) return;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (size < 11 || size !== 8 + 3 * bytes[offset + 7]!) return;
      return { width: bytes.readUInt16BE(offset + 5), height: bytes.readUInt16BE(offset + 3) };
    }
    offset += size;
  }
}

export function imageHeader(bytes: Buffer, maxSide: number) {
  const mime = imageTypeOf(bytes);
  let size;
  switch (mime) {
    case "image/png":
      if (bytes.length < 33 || bytes.readUInt32BE(8) !== 13 || bytes.toString("latin1", 12, 16) !== "IHDR") return;
      size = { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
      break;
    case "image/gif":
      if (bytes.length < 13) return;
      size = { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
      break;
    case "image/jpeg":
      size = jpegDimensions(bytes);
      break;
    case "image/webp":
      size = webpDimensions(bytes, { maxBytes: bytes.length, maxSide, requireAlpha: false });
      break;
    default: return;
  }
  if (size && size.width > 0 && size.height > 0 && size.width <= maxSide && size.height <= maxSide) return { mime, ...size };
}

export function webpDimensions(
  bytes: Buffer, { maxBytes, maxSide, requireAlpha }: { maxBytes: number; maxSide: number; requireAlpha: boolean },
): { width: number; height: number } | undefined {
  if (bytes.length > maxBytes || bytes.length < 26 || !hasWebpSignature(bytes) || bytes.readUInt32LE(4) + 8 !== bytes.length) return;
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
    if (offset > bytes.length) return;
    switch (type) {
      case "VP8X":
        if (start !== 20 || size !== 10 || (bytes[start]! & 0x02)) return;
        canvas = { width: bytes.readUIntLE(start + 4, 3) + 1, height: bytes.readUIntLE(start + 7, 3) + 1, alpha: (bytes[start]! & 0x10) !== 0 };
        break;
      case "ALPH":
        if (!canvas?.alpha || frame || alphaChunk || size < 2) return;
        alphaChunk = true;
        break;
      case "VP8L": {
        if (frame || alphaChunk || size < 6 || bytes[start] !== 0x2f) return;
        const bits = bytes.readUInt32LE(start + 1);
        if (bits >>> 29) return;
        alpha = (bits & (1 << 28)) !== 0;
        frame = { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
        break;
      }
      case "VP8 ": {
        if (frame || size < 11 || bytes.readUIntLE(start + 3, 3) !== 0x2a019d || (bytes[start]! & 1)) return;
        alpha = alphaChunk;
        frame = { width: bytes.readUInt16LE(start + 6) & 0x3fff, height: bytes.readUInt16LE(start + 8) & 0x3fff };
        break;
      }
      case "ANIM": case "ANMF": return;
    }
  }
  if (offset === bytes.length && frame && (!requireAlpha || alpha) && frame.width > 0 && frame.height > 0 &&
      frame.width <= maxSide && frame.height <= maxSide && (!canvas || (frame.width === canvas.width && frame.height === canvas.height && alpha === canvas.alpha))) return frame;
}

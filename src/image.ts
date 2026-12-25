// Reading and cleaning picture files. Pure: bytes in, bytes out.
//
// `cleanPicture` keeps only the parts of a file that draw the picture. The
// rest (Exif with its location, XMP, comments, thumbnails, and anything
// after the end of the picture, where phones hide a second one) is dropped. It
// works from a list of what to keep, so a kind of block it has never seen is
// dropped too. The mark that says which way up a phone held the camera goes
// with the Exif, so the panel draws the photo upright before it sends it.

export type MediaType = "image/jpeg" | "image/png" | "image/webp";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function ascii(bytes: Uint8Array, at: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(at, at + length));
}

/** The file's real type, from its first bytes. What a sender claims is never believed. */
export function sniff(bytes: Uint8Array): MediaType | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (PNG_SIGNATURE.every((value, index) => bytes[index] === value)) {
    return "image/png";
  }
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    return "image/webp";
  }
  return null;
}

function join(parts: readonly Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.length;
  }
  return whole;
}

function cleanJpeg(b: Uint8Array): Uint8Array | null {
  const keep = [b.subarray(0, 2)];
  let at = 2;
  let drawn = false;
  while (at + 1 < b.length) {
    if (b[at] !== 0xff) {
      return null;
    }
    const kind = b[at + 1] ?? 0;
    if (kind === 0xff) {
      at += 1;
      continue;
    }
    if (kind === 0xd9) {
      keep.push(b.subarray(at, at + 2));
      return drawn ? join(keep) : null;
    }
    const length = ((b[at + 2] ?? 0) << 8) | (b[at + 3] ?? 0);
    const end = at + 2 + length;
    if (length < 2 || end > b.length) {
      return null;
    }
    const start = at;
    at = end;
    if (kind === 0xda) {
      // The drawing itself: it runs to the next real marker.
      drawn = true;
      for (;;) {
        at = b.indexOf(0xff, at);
        if (at === -1 || at + 1 >= b.length) {
          return null;
        }
        const next = b[at + 1] ?? 0;
        if (next !== 0x00 && !(next >= 0xd0 && next <= 0xd7) && next !== 0xff) {
          break;
        }
        at += next === 0xff ? 1 : 2;
      }
      keep.push(b.subarray(start, at));
      continue;
    }
    const wanted =
      // Frames, tables and restart intervals.
      (kind >= 0xc0 && kind <= 0xcf) ||
      kind === 0xdb ||
      kind === 0xdd ||
      // JFIF, the colour profile, and Adobe's colour transform.
      (kind === 0xe0 && ascii(b, start + 4, 5) === "JFIF\0" && length === 16) ||
      (kind === 0xe2 && ascii(b, start + 4, 12) === "ICC_PROFILE\0") ||
      (kind === 0xee && ascii(b, start + 4, 5) === "Adobe" && length === 14);
    if (wanted) {
      keep.push(b.subarray(start, end));
    }
  }
  return null;
}

const PNG_CHUNKS = new Set([
  "IHDR",
  "PLTE",
  "IDAT",
  "IEND",
  "tRNS",
  "gAMA",
  "cHRM",
  "sRGB",
  "iCCP",
  "sBIT",
  "bKGD",
  "pHYs",
  "cICP",
]);

function cleanPng(b: Uint8Array): Uint8Array | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const keep = [b.subarray(0, 8)];
  let at = 8;
  while (at + 12 <= b.length) {
    const end = at + 12 + view.getUint32(at);
    const name = ascii(b, at + 4, 4);
    if (end > b.length) {
      return null;
    }
    if (PNG_CHUNKS.has(name)) {
      keep.push(b.subarray(at, end));
    }
    if (name === "IEND") {
      return keep.length > 3 ? join(keep) : null;
    }
    at = end;
  }
  return null;
}

const WEBP_CHUNKS = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ICCP"]);

function cleanWebp(b: Uint8Array): Uint8Array | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const stop = Math.min(b.length, 8 + view.getUint32(4, true));
  const keep: Uint8Array[] = [];
  let drawn = false;
  let at = 12;
  while (at + 8 <= stop) {
    const size = view.getUint32(at + 4, true);
    const end = at + 8 + size + (size % 2);
    const name = ascii(b, at, 4);
    if (at + 8 + size > stop) {
      return null;
    }
    if (WEBP_CHUNKS.has(name)) {
      const chunk = b.slice(at, Math.min(end, stop));
      if (name === "VP8X") {
        // Take back the promise of Exif, XMP and animation blocks.
        chunk[8] = (chunk[8] ?? 0) & ~0x0e;
      }
      drawn ||= name === "VP8 " || name === "VP8L";
      keep.push(chunk);
    }
    at = end;
  }
  if (!drawn) {
    return null;
  }
  const head = b.slice(0, 12);
  new DataView(head.buffer).setUint32(4, 4 + keep.reduce((sum, part) => sum + part.length, 0), true);
  return join([head, ...keep]);
}

/** The picture without its hidden details, or null when the file is not one that can be cleaned. */
export function cleanPicture(bytes: Uint8Array): { type: MediaType; bytes: Uint8Array } | null {
  const type = sniff(bytes);
  if (type === null) {
    return null;
  }
  const clean = { "image/jpeg": cleanJpeg, "image/png": cleanPng, "image/webp": cleanWebp }[type](bytes);
  return clean === null ? null : { type, bytes: clean };
}

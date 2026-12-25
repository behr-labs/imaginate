import { describe, expect, it } from "vitest";
import { cleanPicture, sniff } from "../src/image.ts";

// Hand-made files: real structure, invented content.
const text = (value: string): number[] => [...value].map((char) => char.charCodeAt(0));
const segment = (kind: number, body: number[]): number[] => [
  0xff,
  kind,
  (body.length + 2) >> 8,
  (body.length + 2) & 255,
  ...body,
];
const JFIF = segment(0xe0, [...text("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
const SCAN = [...segment(0xda, [1, 1, 0, 0, 63, 0]), 0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56];
const FRAME = segment(0xc0, [8, 0, 1, 0, 1, 1, 1, 0x11, 0]);
const SECRET = text("GPS-SECRET");
const has = (bytes: Uint8Array | undefined): boolean =>
  new TextDecoder("latin1").decode(bytes).includes("GPS-SECRET");

const chunk = (name: string, body: number[]): number[] => [
  0,
  0,
  body.length >> 8,
  body.length & 255,
  ...text(name),
  ...body,
  0,
  0,
  0,
  0,
];
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const riff = (chunks: number[]): number[] => [
  ...text("RIFF"),
  (chunks.length + 4) & 255,
  (chunks.length + 4) >> 8,
  0,
  0,
  ...text("WEBP"),
  ...chunks,
];
const webpChunk = (name: string, body: number[]): number[] => [
  ...text(name),
  body.length,
  0,
  0,
  0,
  ...body,
  ...(body.length % 2 ? [0] : []),
];

describe("cleaning a JPEG", () => {
  const dirty = new Uint8Array([
    0xff,
    0xd8,
    ...JFIF,
    ...segment(0xe1, [...text("Exif\0\0"), ...SECRET]),
    ...segment(0xe1, [...text("http://ns.adobe.com/xap/1.0/\0"), ...SECRET]),
    ...segment(0xe2, [...text("MPF\0"), ...SECRET]),
    ...segment(0xe2, [...text("ICC_PROFILE\0"), 1, 1, 7]),
    ...segment(0xed, SECRET),
    ...segment(0xfe, SECRET),
    ...segment(0xdb, [0, 1]),
    ...FRAME,
    ...SCAN,
    ...segment(0xfe, SECRET),
    ...SCAN,
    0xff,
    0xd9,
    // A second picture behind the first, as phones leave there.
    0xff,
    0xd8,
    ...segment(0xe1, SECRET),
  ]);

  it("keeps what draws the picture and nothing else, wherever it is hidden", () => {
    const clean = cleanPicture(dirty);
    expect(clean?.type).toBe("image/jpeg");
    expect(has(clean?.bytes)).toBe(false);
    expect([...(clean?.bytes ?? [])]).toEqual([
      0xff,
      0xd8,
      ...JFIF,
      ...segment(0xe2, [...text("ICC_PROFILE\0"), 1, 1, 7]),
      ...segment(0xdb, [0, 1]),
      ...FRAME,
      ...SCAN,
      ...SCAN,
      0xff,
      0xd9,
    ]);
  });

  it("changes nothing in a file that is already clean", () => {
    const once = cleanPicture(dirty)?.bytes ?? new Uint8Array();
    expect(cleanPicture(once)?.bytes).toEqual(once);
  });

  it("refuses a file it cannot follow to the end", () => {
    for (let length = 3; length < dirty.length - 20; length += 1) {
      const result = cleanPicture(dirty.slice(0, length));
      expect(result === null || !has(result.bytes)).toBe(true);
    }
    expect(cleanPicture(dirty.slice(0, 200))).toBeNull();
  });
});

describe("cleaning a PNG and a WebP", () => {
  it("drops text, Exif and trailing data from a PNG", () => {
    const clean = cleanPicture(
      new Uint8Array([
        ...PNG_HEAD,
        ...chunk("IHDR", [1, 2, 3]),
        ...chunk("tEXt", SECRET),
        ...chunk("eXIf", SECRET),
        ...chunk("IDAT", [9]),
        ...chunk("zzZz", SECRET),
        ...chunk("IEND", []),
        ...SECRET,
      ]),
    );
    expect([...(clean?.bytes ?? [])]).toEqual([
      ...PNG_HEAD,
      ...chunk("IHDR", [1, 2, 3]),
      ...chunk("IDAT", [9]),
      ...chunk("IEND", []),
    ]);
  });

  it("drops Exif and XMP from a WebP, and corrects its flags and length", () => {
    const flags = (value: number): number[] => webpChunk("VP8X", [value, 0, 0, 0, 1, 0, 0, 1, 0, 0]);
    const clean = cleanPicture(
      new Uint8Array(
        riff([
          ...flags(0x3e),
          ...webpChunk("VP8L", [1, 2, 3]),
          ...webpChunk("EXIF", SECRET),
          ...webpChunk("XMP ", SECRET),
        ]),
      ),
    );
    expect([...(clean?.bytes ?? [])]).toEqual(riff([...flags(0x30), ...webpChunk("VP8L", [1, 2, 3])]));
  });

  it("goes by the bytes, and refuses anything else", () => {
    expect(sniff(new Uint8Array(text("<svg onload=alert(1)>")))).toBeNull();
    expect(cleanPicture(new Uint8Array(text("GIF89a......")))).toBeNull();
    expect(cleanPicture(new Uint8Array())).toBeNull();
  });
});

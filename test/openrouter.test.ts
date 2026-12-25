import { describe, expect, it } from "vitest";
import { unpackReply } from "../src/openrouter.ts";

const bytes = crypto.getRandomValues(new Uint8Array(5000));

function stream(text: string, step: number): ReadableStream<Uint8Array> {
  const all = new TextEncoder().encode(text);
  let at = 0;
  return new ReadableStream({
    pull(controller) {
      if (at >= all.length) {
        controller.close();
        return;
      }
      controller.enqueue(all.slice(at, at + step));
      at += step;
    },
  });
}

describe("unpacking a streamed reply", () => {
  it.each([1, 7, 64, 4096, 100_000])("gives the same picture in pieces of %i bytes", async (step) => {
    for (const encoded of [bytes.toBase64(), bytes.toBase64().replaceAll("/", "\\/")]) {
      const text = `{"created":1,"data":[{"b64_json" : "${encoded}","media_type":"image/png"}],"usage":{"cost":0.04}}`;
      const { picture, cost } = await unpackReply(stream(text, step));
      expect(new Uint8Array(await picture.arrayBuffer())).toEqual(bytes);
      expect(cost).toBe(0.04);
    }
  });

  it("takes the first picture of several", async () => {
    const text = `{"data":[{"b64_json":"${bytes.toBase64()}"},{"b64_json":"AAAA"}]}`;
    const { picture, cost } = await unpackReply(stream(text, 500));
    expect(picture.size).toBe(bytes.length);
    expect(cost).toBeNull();
  });

  it("stops at the size limit, and refuses a reply that breaks off", async () => {
    const text = `{"data":[{"b64_json":"${bytes.toBase64()}"}]}`;
    await expect(unpackReply(stream(text, 100), 1000)).rejects.toMatchObject({ code: "too_large" });
    await expect(unpackReply(stream(text.slice(0, 3000), 100))).rejects.toMatchObject({ code: "bad_reply" });
    await expect(unpackReply(stream("x".repeat(300_000), 1000))).rejects.toMatchObject({ code: "bad_reply" });
  });
});

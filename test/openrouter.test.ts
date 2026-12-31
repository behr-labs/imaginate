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

  // OpenAI's reply carries as much of its own encrypted data as it does picture.
  it.each([61, 4097, 65_536])(
    "takes a picture with a long text beside it, in pieces of %i bytes",
    async (step) => {
      const picture = bytes.toBase64();
      for (const long of ["-_".repeat(150_000), '\\"\\\\\\u00e9'.repeat(4000)]) {
        const text = `{"data":[{"note":"a \\"b64_json\\": \\"x\\\\","b64_json":"${picture}","image_edit_details":[{"data":"${long}"}]}],"usage":{"cost":0.03}}`;
        const reply = await unpackReply(stream(text, step));
        expect(new Uint8Array(await reply.picture.arrayBuffer())).toEqual(bytes);
        expect(reply.cost).toBe(0.03);
        expect(reply.text.length).toBeLessThan(5000);
        expect(() => JSON.parse(reply.text)).not.toThrow();
      }
    },
  );

  it("finds the end of a text whose escapes are cut in two", async () => {
    const text = `{"a\\"b":"\\\\","c":"\\\\\\"","data":[{"b64_json":"${bytes.toBase64()}"}]}`;
    const reply = await unpackReply(stream(text, 1));
    expect(reply.picture.size).toBe(bytes.length);
    expect(JSON.parse(reply.text)).toMatchObject({ 'a"b': "\\", c: '\\"' });
  });

  it.each([1000, 65_536, 200_010])("reads a very long run of escapes in pieces of %i bytes", async (step) => {
    // In the last case the first piece ends one letter after the run.
    const run = "\\".repeat(200_000);
    const text = `{"note":"${run}xx","data":[{"b64_json":"${bytes.toBase64()}"}],"usage":{"cost":0.03}}`;
    const reply = await unpackReply(stream(text, step));
    expect(new Uint8Array(await reply.picture.arrayBuffer())).toEqual(bytes);
    expect(reply.cost).toBe(0.03);
    expect(reply.text.length).toBeLessThan(5000);
  });

  it("reads a reply of very many short texts, and stops at the limit inside one piece", async () => {
    const many = (count: number) =>
      `{"notes":[${'"",'.repeat(count)}""],"data":[{"b64_json":"${bytes.toBase64()}"}]}`;
    expect((await unpackReply(stream(many(60_000), 1_000_000))).picture.size).toBe(bytes.length);
    await expect(unpackReply(stream(many(300_000), 1_000_000))).rejects.toMatchObject({
      problem: "too_long",
    });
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
    await expect(unpackReply(stream(text.slice(0, 3000), 100))).rejects.toMatchObject({
      problem: "broken_off",
    });
    await expect(unpackReply(stream("x".repeat(300_000), 1000))).rejects.toMatchObject({
      problem: "too_long",
    });
  });
});

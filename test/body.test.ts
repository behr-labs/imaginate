import { describe, expect, it } from "vitest";
import { readCappedBody } from "../src/body.ts";

const post = (body: BodyInit): Request => new Request("https://worker.example/u/x", { method: "POST", body });

describe("the cap on a body that arrives before sign-in", () => {
  it("takes a body up to the cap and refuses one byte more", async () => {
    expect((await readCappedBody(post("x".repeat(100)), 100))?.length).toBe(100);
    expect(await readCappedBody(post("x".repeat(101)), 100)).toBeNull();
  });

  it("stops reading a stream that does not say how long it is", async () => {
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        // Ends in the end, so that a missing cap fails the test and does not hang it.
        if (sent > 1000) {
          controller.close();
        } else {
          controller.enqueue(new Uint8Array(50));
        }
      },
    });
    expect(await readCappedBody(post(endless), 100)).toBeNull();
    expect(sent).toBeLessThan(20);
  });
});

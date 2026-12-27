import { describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { call, makeWorld, signedIn } from "./helpers.ts";

describe("GET /health", () => {
  it("tells a signed-in owner the name, version and commit, and nothing else", async () => {
    for (const path of ["/health", "/health?x=1"]) {
      const response = await call(makeWorld(), path, {}, signedIn());
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ name: pkg.name, version: pkg.version, commit: "test-commit" });
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.getSetCookie()).toEqual([]);
    }
  });

  it("tells nobody else which version runs here", async () => {
    const response = await call(makeWorld(), "/health");
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain(pkg.version);
  });
});

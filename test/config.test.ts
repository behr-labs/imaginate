import { describe, expect, it } from "vitest";
import example from "../config.example.json" with { type: "json" };
import { ConfigError, parseUserConfig } from "../src/config/schema.ts";
import { allowedModels, zeroRetention } from "../src/models.ts";

const EXTRA = {
  id: "example/painter-1",
  provider: "example-host",
  name: "Example Painter",
  good_for: "invented tests",
  ratios: ["1:1"],
};

describe("USER_CONFIG parsing", () => {
  it("uses every default when the value is missing or blank", () => {
    for (const raw of [undefined, "", "  \n"]) {
      const config = parseUserConfig(raw);
      expect(config.allowed_github_ids).toEqual([]);
      expect(config.require_zero_retention).toBe(true);
      expect([...allowedModels(config).keys()]).toEqual(["nano-banana", "nano-banana-2", "mai"]);
    }
  });

  it("leaves GPT Image out until its retention is accepted, and excepts nothing else", () => {
    const keys = (value: object) => [...allowedModels(parseUserConfig(JSON.stringify(value))).keys()];
    expect(keys({ allowed_models: ["mai", "gpt-image"] })).toEqual(["mai"]);
    expect(keys({ allow_safety_retention: ["mai"] })).not.toContain("gpt-image");
    expect(keys({ allow_safety_retention: ["gpt-image"], allowed_models: ["mai"] })).toEqual(["mai"]);
    expect(keys({ require_zero_retention: false })).toContain("gpt-image");

    const config = parseUserConfig(JSON.stringify({ allow_safety_retention: ["gpt-image"] }));
    expect(allowedModels(config).has("gpt-image")).toBe(true);
    expect([...allowedModels(config).keys()].filter((key) => !zeroRetention(config, key))).toEqual([
      "gpt-image",
    ]);
  });

  // An example uploaded unchanged must not let anyone sign in.
  it("refuses the committed example until its placeholder ID is replaced", () => {
    expect(() => parseUserConfig(JSON.stringify(example))).toThrow(ConfigError);
    expect(() => parseUserConfig(JSON.stringify({ ...example, allowed_github_ids: [42] }))).not.toThrow();
  });

  it("allows only the models it names, and can add one", () => {
    const config = parseUserConfig(
      JSON.stringify({ allowed_models: ["mai", "painter", "constructor"], extra_models: { painter: EXTRA } }),
    );
    expect([...allowedModels(config).keys()]).toEqual(["mai", "painter"]);
    expect(allowedModels(config).get("painter")?.provider).toBe("example-host");
  });

  it.each([
    ["malformed JSON", "{not json"],
    ["a non-object", "[1,2]"],
    ["an unknown key", JSON.stringify({ allow_everyone: true })],
    ["a login name instead of a numeric ID", JSON.stringify({ allowed_github_ids: ["someone"] })],
    ["a negative ID", JSON.stringify({ allowed_github_ids: [-1] })],
    ["an empty model list", JSON.stringify({ allowed_models: [] })],
    [
      "a model without a provider",
      JSON.stringify({ extra_models: { x: { ...EXTRA, provider: undefined } } }),
    ],
    ["a time limit past what a job is given", JSON.stringify({ timeout_s: 900 })],
  ])("fails closed on %s", (_label, raw) => {
    expect(() => parseUserConfig(raw)).toThrow(ConfigError);
  });

  it("never echoes configured values in the error", () => {
    try {
      parseUserConfig(
        JSON.stringify({ extra_models: { "zebra-plan": { name: "zebra-plan" } }, max_running: "zebra-plan" }),
      );
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as Error).message).not.toContain("zebra-plan");
    }
  });
});

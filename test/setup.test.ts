import { describe, expect, it } from "vitest";
import example from "../access.example.json" with { type: "json" };
import {
  alreadyDeployed,
  DEFAULT_OWNER,
  firstAccessText,
  missingSecrets,
  nodeIsNewEnough,
  PUBLIC_PATHS,
  REQUIRED_SECRETS,
  readDeployRecord,
  readYesNo,
  secretNames,
} from "../scripts/lib/setup-plan.ts";
import { parseAccessConfig } from "../src/config/access.ts";
import { ConfigError } from "../src/config/schema.ts";
import { isFileRoute } from "../src/files.ts";
import { AUD, EMAIL } from "./access-helpers.ts";

// Every tag, name and address here is invented.

describe("the Node version check", () => {
  it("accepts 24 and later and refuses anything older or unreadable", () => {
    expect(nodeIsNewEnough("24.0.0")).toBe(true);
    expect(nodeIsNewEnough("26.1.3")).toBe(true);
    expect(nodeIsNewEnough("22.19.0")).toBe(false);
    expect(nodeIsNewEnough("")).toBe(false);
    expect(nodeIsNewEnough("next")).toBe(false);
  });
});

describe("which secrets are still to set", () => {
  it("reads the names from Wrangler's list", () => {
    const output = JSON.stringify([
      { name: "OPENROUTER_API_KEY", type: "secret_text" },
      { name: "USER_CONFIG", type: "secret_text" },
    ]);
    expect(secretNames(output)).toEqual(["OPENROUTER_API_KEY", "USER_CONFIG"]);
    expect(missingSecrets(secretNames(output))).toEqual(["LINK_KEY", "ACCESS_CONFIG"]);
  });

  it("finds nothing missing when all three are there", () => {
    expect(missingSecrets([...REQUIRED_SECRETS, "USER_CONFIG"])).toEqual([]);
  });

  it("treats a list it cannot read as everything missing, so the person is asked", () => {
    for (const output of ["", "not json", "{}", '[{"type":"secret_text"}]', "[1]", "[null]"]) {
      expect(secretNames(output)).toBeUndefined();
    }
    expect(missingSecrets(undefined)).toEqual([...REQUIRED_SECRETS]);
  });
});

describe("the first access file", () => {
  it("is one the Worker accepts, for exactly that person", () => {
    const text = firstAccessText(` ${AUD.toUpperCase()} `, ` ${EMAIL} `, "") ?? "";
    expect(parseAccessConfig(text)).toEqual({ aud: AUD, accounts: [{ email: EMAIL, owner: DEFAULT_OWNER }] });
    expect(parseAccessConfig(firstAccessText(AUD, EMAIL, "4242")).accounts[0]?.owner).toBe("4242");
  });

  it("is never written for something the Worker would refuse", () => {
    for (const [aud, email, owner] of [
      ["", EMAIL, "me"],
      ["a1", EMAIL, "me"],
      [AUD, "", "me"],
      [AUD, "*@example.org", "me"],
      [AUD, "example.org", "me"],
      [AUD, EMAIL, "../me"],
      [AUD, EMAIL, "me/you"],
    ] as const) {
      expect(firstAccessText(aud, email, owner)).toBeUndefined();
    }
  });

  // An example uploaded unchanged must not let anyone sign in.
  it("is not the committed example until its placeholder is replaced", () => {
    expect(() => parseAccessConfig(JSON.stringify(example))).toThrow(ConfigError);
    expect(() => parseAccessConfig(JSON.stringify({ ...example, aud: AUD }))).not.toThrow();
  });
});

describe("the paths Access is told to let through", () => {
  it("are the file routes and nothing else", () => {
    expect([...PUBLIC_PATHS].sort()).toEqual(["/p/*", "/s/*", "/t/*", "/u/*"]);
    for (const path of PUBLIC_PATHS) {
      expect(isFileRoute(path.replace("*", "x"))).toBe(true);
    }
    for (const path of ["/", "/mcp", "/health", "/authorize", "/token"]) {
      expect(isFileRoute(path)).toBe(false);
    }
  });
});

describe("a yes-or-no answer", () => {
  it("takes the default when empty, and asks again when unclear", () => {
    expect(readYesNo("", true)).toBe(true);
    expect(readYesNo("  ", false)).toBe(false);
    expect(readYesNo("Y", false)).toBe(true);
    expect(readYesNo("yes", false)).toBe(true);
    expect(readYesNo("n", true)).toBe(false);
    expect(readYesNo("NO", true)).toBe(false);
    expect(readYesNo("maybe", true)).toBeUndefined();
  });
});

describe("the record a deploy leaves", () => {
  const record = {
    commit: "abc123",
    worker_url: "https://example-worker.invalid",
    connector_url: "https://example-worker.invalid/mcp",
  };

  it("is read into the values the next steps print", () => {
    expect(readDeployRecord(JSON.stringify(record))).toEqual({
      commit: "abc123",
      workerUrl: "https://example-worker.invalid",
      connectorUrl: "https://example-worker.invalid/mcp",
    });
  });

  it("is refused when a value is missing, empty or not an https address", () => {
    const { connector_url: _url, ...noConnector } = record;
    for (const bad of [
      "",
      "[]",
      "null",
      JSON.stringify(noConnector),
      JSON.stringify({ ...record, commit: "" }),
      JSON.stringify({ ...record, connector_url: 7 }),
      JSON.stringify({ ...record, worker_url: "http://example-worker.invalid" }),
    ]) {
      expect(readDeployRecord(bad)).toBeUndefined();
    }
  });

  it("skips the deploy only for the commit that is checked out", () => {
    const read = readDeployRecord(JSON.stringify(record));
    expect(alreadyDeployed(read, "abc123")).toBe(true);
    expect(alreadyDeployed(read, "def456")).toBe(false);
    expect(alreadyDeployed(read, "")).toBe(false);
    expect(alreadyDeployed(undefined, "abc123")).toBe(false);
  });
});

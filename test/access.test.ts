import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };
import type { AccessSession } from "../src/access.ts";
import { parseAccessConfig } from "../src/config/access.ts";
import { ConfigError } from "../src/config/schema.ts";
import { signPermit } from "../src/links.ts";
import { AUD, call, EMAIL, makeWorld, OTHER_EMAIL, OWNER, rpc, signedIn } from "./access-helpers.ts";
import { accessToken, makeWorld as makeGitHubWorld, migrate } from "./helpers.ts";

async function refusedWith(session: AccessSession | undefined, accessConfig?: unknown): Promise<unknown> {
  const { response, message } = await rpc(makeWorld(accessConfig), session, "tools/list");
  expect(response.status).toBe(403);
  expect(response.headers.get("cache-control")).toBe("no-store");
  for (const held of ["@", AUD, OWNER]) {
    expect(JSON.stringify(message)).not.toContain(held);
  }
  return message?.error;
}

/** Its first letter is the Kelvin sign, which lower case turns into a plain k. */
const KELVIN = "\u212Aim@example.org";

describe("the sign-in check", () => {
  it("lets the owner in, however the address is capitalised", async () => {
    expect((await rpc(makeWorld(), signedIn(), "tools/list")).response.status).toBe(200);
    expect((await rpc(makeWorld(), signedIn("Someone@Example.ORG"), "tools/list")).response.status).toBe(200);
    const listed = { aud: AUD, accounts: [{ email: "Someone@Example.org", owner: OWNER }] };
    expect((await rpc(makeWorld(listed), signedIn(), "tools/list")).response.status).toBe(200);
  });

  it("refuses everyone when Access is not in front, whatever the headers claim", async () => {
    expect(await refusedWith(undefined)).toBe("no_access_session");
    const headers = {
      "cf-access-authenticated-user-email": EMAIL,
      "cf-access-jwt-assertion": "made.up.token",
      cookie: "CF_Authorization=made.up.token",
      authorization: "Bearer made-up-token",
    };
    const { response } = await rpc(makeWorld(), undefined, "tools/list", {}, headers);
    expect(response.status).toBe(403);
  });

  it("refuses a sign-in for another Access application", async () => {
    for (const aud of ["b2".repeat(32), AUD.toUpperCase(), null, undefined, [AUD]]) {
      expect(await refusedWith({ ...signedIn(), aud })).toBe("wrong_application");
    }
  });

  // What Access hands over on a path it was told to let through.
  it("refuses when Access does not say who it is", async () => {
    for (const email of [undefined, null, "", 7, [EMAIL]]) {
      expect(await refusedWith({ aud: AUD, getIdentity: async () => ({ email }) })).toBe("no_identity");
    }
    expect(await refusedWith({ aud: AUD, getIdentity: async () => undefined })).toBe("no_identity");
    expect(await refusedWith({ aud: AUD, getIdentity: () => Promise.reject(new Error(EMAIL)) })).toBe(
      "no_identity",
    );
  });

  it("refuses anyone Access lets through who is not on the list, look-alikes included", async () => {
    for (const email of [
      OTHER_EMAIL,
      `x${EMAIL}`,
      `${EMAIL}.evil.example`,
      ` ${EMAIL}`,
      "example.org",
      KELVIN,
    ]) {
      expect(await refusedWith(signedIn(email))).toBe("not_allowed");
    }
  });

  it("does not take a foreign letter for a plain one", async () => {
    const listed = { aud: AUD, accounts: [{ email: "kim@example.org", owner: OWNER }] };
    expect((await rpc(makeWorld(listed), signedIn("Kim@example.org"), "tools/list")).response.status).toBe(
      200,
    );
    expect(await refusedWith(signedIn(KELVIN), listed)).toBe("not_allowed");
  });

  it("covers every address but the four file routes, and serves nothing beside /mcp and /health", async () => {
    const paths = [
      "/",
      "/mcp/",
      "/mcp/x",
      "/authorize",
      "/token",
      "/callback",
      "/register",
      "/.well-known/oauth-protected-resource",
      "/healthz",
      "/HEALTH",
      "/p",
      "/shared",
      "/S/x",
      "//s/x",
      "/%73/x",
    ];
    for (const path of paths) {
      expect((await call(makeWorld(), path)).status, path).toBe(403);
      expect((await call(makeWorld(), path, {}, signedIn())).status, path).toBe(404);
    }
    expect((await call(makeWorld(), "/health", { method: "POST" }, signedIn())).status).toBe(404);
  });

  // Access may keep a cookie in the browser, so another site's page could send a request that is signed in.
  it("lets no other site's page call a tool or read an answer", async () => {
    const evil = { origin: "https://evil.example" };
    const { response } = await rpc(makeWorld(), signedIn(), "tools/list", {}, evil);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    const preflight = await call(
      makeWorld(),
      "/mcp",
      { method: "OPTIONS", headers: { ...evil, "access-control-request-method": "POST" } },
      signedIn(),
    );
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
    // The types a page may send without asking first.
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data"]) {
      const simple = await rpc(makeWorld(), signedIn(), "tools/list", {}, { ...evil, "content-type": type });
      expect(simple.response.status, type).toBe(415);
    }
  });

  it("serves nothing without a link key, before anything is paid for", async () => {
    for (const key of [undefined, "", "too-short"]) {
      const world = makeWorld();
      world.env = { ...world.env, LINK_KEY: key as string };
      expect((await rpc(world, signedIn(), "tools/list")).response.status).toBe(500);
    }
  });

  // The switch: a token from the GitHub sign-in is worth nothing once Access is set up.
  it("switches the GitHub sign-in off", async () => {
    const world = makeGitHubWorld();
    const token = await accessToken(world);
    const bearer = { authorization: `Bearer ${token}` };
    expect((await rpc(world, undefined, "tools/list", {}, bearer)).response.status).toBe(200);
    const { ACCESS_CONFIG = "", LINK_KEY } = makeWorld().env;
    const moved = { ...world, env: { ...world.env, ACCESS_CONFIG, LINK_KEY } };
    expect((await rpc(moved, undefined, "tools/list", {}, bearer)).message?.error).toBe("no_access_session");
    expect((await rpc(moved, signedIn(), "tools/list")).response.status).toBe(200);
  });

  it("tells a signed-in owner the version at /health, and nobody else", async () => {
    const response = await call(makeWorld(), "/health", {}, signedIn());
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ name: pkg.name, version: pkg.version, commit: "test-commit" });
    const refused = await call(makeWorld(), "/health");
    expect(refused.status).toBe(403);
    expect(await refused.text()).not.toContain(pkg.version);
  });
});

describe("the file routes", () => {
  it("answer without a sign-in, and with one that names nobody", async () => {
    for (const session of [undefined, { aud: AUD, getIdentity: async () => undefined }]) {
      for (const path of ["/p/x", "/t/x", "/s/x"]) {
        expect((await call(makeWorld(), path, {}, session)).status, path).toBe(404);
      }
      expect((await call(makeWorld(), "/u/x", { method: "POST", body: "x" }, session)).status).toBe(404);
    }
  });
});

describe("the panel's addresses", () => {
  it("take one photo under the configured owner, and are signed with LINK_KEY alone", async () => {
    await migrate(env.DB);
    const world = makeWorld();
    const { message } = await rpc(world, signedIn(), "tools/call", {
      name: "panel_open_upload",
      arguments: { title: "Garden" },
    });
    const result = message?.result as { content: { text: string }[] };
    const opened = JSON.parse(result.content[0]?.text ?? "{}") as { url: string; picture_id: string };
    const path = new URL(opened.url).pathname;
    const row = await env.DB.prepare("SELECT owner FROM pictures WHERE id = ?")
      .bind(opened.picture_id)
      .first();
    expect(row?.owner).toBe(OWNER);
    expect((await call(world, path)).status).toBe(200);
    const permit = {
      use: "upload",
      owner: OWNER,
      id: opened.picture_id,
      expires: Date.now() + 1000,
    } as const;
    const old = await signPermit(permit, world.env.GITHUB_CLIENT_SECRET);
    expect((await call(world, `/u/${old}`)).status).toBe(404);
    // Someone taken off the list.
    const gone = makeWorld({ aud: AUD, accounts: [{ email: EMAIL, owner: "someone-else" }] });
    expect((await call(gone, path)).status).toBe(404);
  });
});

describe("ACCESS_CONFIG", () => {
  const account = { email: EMAIL, owner: OWNER };
  it.each([
    ["blank", "  "],
    ["nothing", ""],
    ["not JSON", "{broken"],
    ["empty", "{}"],
    ["an empty list", JSON.stringify({ aud: AUD, accounts: [] })],
    ["a wildcard", JSON.stringify({ aud: AUD, accounts: [{ ...account, email: "*@example.org" }] })],
    ["a bare domain", JSON.stringify({ aud: AUD, accounts: [{ ...account, email: "example.org" }] })],
    [
      "an address with a foreign letter",
      JSON.stringify({ aud: AUD, accounts: [{ ...account, email: KELVIN }] }),
    ],
    ["without an owner", JSON.stringify({ aud: AUD, accounts: [{ email: EMAIL }] })],
    ["an owner that is a path", JSON.stringify({ aud: AUD, accounts: [{ ...account, owner: "a/../b" }] })],
    [
      "one address with two owners",
      JSON.stringify({ aud: AUD, accounts: [account, { email: EMAIL.toUpperCase(), owner: "777" }] }),
    ],
    ["a short audience", JSON.stringify({ aud: "a1", accounts: [account] })],
    ["an unknown key", JSON.stringify({ aud: AUD, accounts: [account], everyone: true })],
  ])("that is %s serves nobody and says nothing it holds", async (_name, raw) => {
    expect(() => parseAccessConfig(raw)).toThrow(ConfigError);
    const world = makeWorld();
    world.env = { ...world.env, ACCESS_CONFIG: raw };
    const { response, message } = await rpc(world, signedIn(), "tools/list");
    expect(response.status).toBe(500);
    expect(message?.error).toBe("server_misconfigured");
    expect(JSON.stringify(message)).not.toContain("example.org");
    expect((await call(world, "/s/x")).status).toBe(500);
  });
});

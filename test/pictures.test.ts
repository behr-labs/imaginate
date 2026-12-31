// The connector from end to end, with an invented model provider. Pictures are
// one-pixel files; every name, prompt and account is made up.

import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { AccessSession } from "../src/access.ts";
import worker from "../src/index.ts";
import { runJob } from "../src/job.ts";
import { signPermit } from "../src/links.ts";
import { panelUri } from "../src/mcp.ts";
import { Store } from "../src/store.ts";
import {
  AUD,
  call,
  makeWorld,
  migrate,
  ORIGIN,
  OTHER_EMAIL,
  OTHER_OWNER,
  OWNER,
  rpc,
  signedIn,
  TWO_ACCOUNTS,
  type World,
} from "./helpers.ts";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const PNG_BYTES = Uint8Array.fromBase64(PNG);
const PROMPT = "An invented heron made of copper.";

type Json = Record<string, unknown>;
interface ToolReply {
  readonly value: Json;
  readonly isError: boolean;
  readonly content: { type: string; text?: string; data?: string }[];
}

let world: World;
let session: AccessSession;
let started: { owner: string; id: string }[];

async function tool(name: string, args: Json = {}): Promise<ToolReply> {
  const { message } = await rpc(world, session, "tools/call", { name, arguments: args });
  const result = message?.result as { content: ToolReply["content"]; isError?: boolean } | undefined;
  if (result === undefined) {
    throw new Error(`no result: ${JSON.stringify(message)}`);
  }
  const text = result.content.find((part) => part.type === "text")?.text ?? "{}";
  let value: Json = {};
  try {
    value = JSON.parse(text) as Json;
  } catch {
    value = { text };
  }
  return { value, isError: result.isError === true, content: result.content };
}

const reply = (extra: Json = {}): Response =>
  Response.json({
    created: 1,
    data: [{ b64_json: PNG, media_type: "image/png" }],
    usage: { cost: 0.031 },
    ...extra,
  });

/** Asks for a picture and runs its job. Returns the picture's id. */
async function made(args: Json = {}): Promise<string> {
  const { value } = await tool("make_picture", { prompt: PROMPT, title: "Copper heron", ...args });
  const id = String(value.picture_id);
  await runJob(world.env, OWNER, id, { fetch: world.fetch });
  return id;
}

async function upload(title: string, body: Uint8Array): Promise<{ id: string; response: Response }> {
  const { value } = await tool("panel_open_upload", { title });
  const path = new URL(String(value.url)).pathname;
  return { id: String(value.picture_id), response: await call(world, path, { method: "POST", body }) };
}

const sent = (): Json => {
  const calls = world.outbound.filter((entry) => entry.url.startsWith("https://openrouter.ai/"));
  return JSON.parse(calls.at(-1)?.body ?? "{}") as Json;
};

beforeEach(async () => {
  await migrate(env.DB);
  world = makeWorld();
  world.modelReply = () => reply();
  started = [];
  const jobs = {
    idFromName: (name: string) => name,
    get: () => ({
      start: async (owner: string, id: string) => {
        started.push({ owner, id });
      },
    }),
  };
  world.env = { ...world.env, JOBS: jobs as unknown as Env["JOBS"] };
  session = signedIn();
});

describe("making a picture", () => {
  it("returns at once, makes it in the job, and lets the assistant look at it", async () => {
    const first = await tool("make_picture", { prompt: PROMPT, title: "Copper heron" });
    const id = String(first.value.picture_id);
    expect(first.isError).toBe(false);
    expect(started).toEqual([{ owner: OWNER, id }]);
    expect((await tool("panel_status", { picture_id: id })).value.status).toBe("working");

    await runJob(world.env, OWNER, id, { fetch: world.fetch });
    const status = (await tool("panel_status", { picture_id: id })).value;
    expect(status).toMatchObject({ status: "done", cost_usd: 0.031, media_type: "image/png" });
    const picture = await call(world, new URL(String(status.url)).pathname);
    expect(picture.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await picture.arrayBuffer())).toEqual(PNG_BYTES);

    const look = await tool("look_at_picture", { picture_id: id });
    expect(look.content.map((part) => part.type)).toEqual(["image", "text"]);
  });

  it("drops zero retention for an allowed exception only, and keeps every other rule", async () => {
    expect(
      (await tool("make_picture", { prompt: PROMPT, title: "Heron", model: "gpt-image" })).value.error,
    ).toBe("unknown_model");
    world.env = {
      ...world.env,
      USER_CONFIG: JSON.stringify({
        allow_safety_retention: ["gpt-image"],
      }),
    };
    // Over the limit by the figure in the model table, so the first one is asked about. Then the real cost decides.
    await tool("change_settings", { confirm_over_usd: 0.04 });
    const first = { prompt: PROMPT, title: "Heron", model: "gpt-image" };
    expect((await tool("make_picture", first)).value.error).toBe("needs_confirmation");
    // A reported cost of nothing does not switch the question off.
    world.modelReply = () => reply({ usage: { cost: 0 } });
    await made({ model: "gpt-image", confirmed: true });
    expect((await tool("make_picture", first)).value.error).toBe("needs_confirmation");
    world.modelReply = () => reply();
    await made({ model: "gpt-image", confirmed: true });
    await made({ model: "gpt-image", ratio: "16:9" });
    expect(sent()).toEqual({
      model: "openai/gpt-image-2.6-sunburst",
      prompt: PROMPT,
      n: 1,
      quality: "high",
      aspect_ratio: "16:9",
      provider: { only: ["openai"], order: ["openai"], allow_fallbacks: false, data_collection: "deny" },
    });
    await made({ model: "mai", confirmed: true });
    expect(sent().provider).toMatchObject({ zdr: true });
    const { models } = (await tool("picture_guide")).value as { models: Json[] };
    expect(models.filter((model) => "provider_may_keep" in model).map((model) => model.model)).toEqual([
      "gpt-image",
    ]);
  });

  it("pins one provider, refuses fallbacks and data collection, and asks for zero retention", async () => {
    await made({ size: "2K", ratio: "16:9", transparent: true });
    expect(sent()).toEqual({
      model: "google/gemini-nano-banana-3",
      prompt: PROMPT,
      n: 1,
      resolution: "2K",
      aspect_ratio: "16:9",
      background: "transparent",
      provider: {
        only: ["google-vertex/global"],
        order: ["google-vertex/global"],
        allow_fallbacks: false,
        data_collection: "deny",
        zdr: true,
      },
    });
  });

  it.each([
    [{ model: "someone/else" }, "unknown_model"],
    [{ model: "mai", size: "4K" }, "bad_size"],
    [{ model: "mai", ratio: "21:9" }, "bad_ratio"],
    [{ model: "nano-banana-2", transparent: true }, "no_transparency"],
    [{ edit_picture_id: crypto.randomUUID() }, "not_found"],
    [{ reference_set: "nothing here" }, "unknown_set"],
  ])("refuses %o before anything is spent", async (args, code) => {
    const result = await tool("make_picture", { prompt: PROMPT, title: "x", ...args });
    expect(result.isError).toBe(true);
    expect(result.value.error).toBe(code);
    expect(started).toEqual([]);
  });

  it("asks first when the cost is over the user's limit or they want to be asked", async () => {
    const ask = (args: Json) => tool("make_picture", { prompt: PROMPT, title: "x", ...args });
    await tool("change_settings", { confirm_over_usd: 0.1 });
    expect((await ask({ size: "4K" })).value.error).toBe("needs_confirmation");
    expect((await ask({ size: "1K" })).isError).toBe(false);
    expect((await ask({ size: "4K", confirmed: true })).isError).toBe(false);
    await tool("change_settings", { always_ask: true });
    expect((await ask({ size: "1K" })).value.error).toBe("needs_confirmation");
  });

  it("makes no more than the allowed number at a time", async () => {
    for (let n = 0; n < 4; n += 1) {
      expect((await tool("make_picture", { prompt: PROMPT, title: "x" })).isError).toBe(false);
    }
    expect((await tool("make_picture", { prompt: PROMPT, title: "x" })).value.error).toBe("too_many_running");
  });

  it("keeps to that number when the requests come together", async () => {
    const answers = await Promise.all(
      Array.from({ length: 12 }, () => tool("make_picture", { prompt: PROMPT, title: "x" })),
    );
    expect(answers.filter((one) => !one.isError)).toHaveLength(4);
    expect(new Set(answers.filter((one) => one.isError).map((one) => one.value.error))).toEqual(
      new Set(["too_many_running"]),
    );
    expect(started).toHaveLength(4);
    // A refused request leaves nothing behind.
    expect((await env.DB.prepare("SELECT id FROM pictures").all()).results).toHaveLength(4);
    expect((await env.DB.prepare("SELECT picture_id FROM calls").all()).results).toHaveLength(4);
  });

  it("counts a call until it has ended, whatever became of its picture", async () => {
    world.env = { ...world.env, USER_CONFIG: JSON.stringify({ max_running: 1 }) };
    const ask = () => tool("make_picture", { prompt: PROMPT, title: "x" });
    const id = String((await ask()).value.picture_id);
    let during: ToolReply | undefined;
    world.modelReply = async () => {
      await tool("delete_picture", { picture_id: id });
      during = await ask();
      return reply();
    };
    await runJob(world.env, OWNER, id, { fetch: world.fetch });
    expect(during?.value.error).toBe("too_many_running");
    // What it cost is still in the log, and its place is free again.
    const calls = await env.DB.prepare("SELECT status, cost_usd FROM calls").all();
    expect(calls.results).toEqual([{ status: "done", cost_usd: 0.031 }]);

    const next = String((await ask()).value.picture_id);
    await tool("delete_picture", { picture_id: next });
    expect((await ask()).value.error).toBe("too_many_running");
    // Its job finds it gone, makes no call and gives the place back.
    await runJob(world.env, OWNER, next, { fetch: world.fetch });
    expect(world.outbound.filter((entry) => entry.url.includes("openrouter"))).toHaveLength(1);
    expect((await ask()).isError).toBe(false);
  });

  it("does not count another account's pictures", async () => {
    world.env = {
      ...world.env,
      USER_CONFIG: JSON.stringify({ max_running: 1 }),
      ACCESS_CONFIG: JSON.stringify(TWO_ACCOUNTS),
    };
    expect((await tool("make_picture", { prompt: PROMPT, title: "x" })).isError).toBe(false);
    session = signedIn(OTHER_EMAIL);
    expect((await tool("make_picture", { prompt: PROMPT, title: "x" })).isError).toBe(false);
  });

  it.each([
    [() => new Response("the prompt was: heron", { status: 400 }), "refused"],
    [() => new Response("", { status: 402 }), "no_credit"],
    [() => new Response("", { status: 404 }), "no_endpoint"],
    [() => new Response("", { status: 502 }), "upstream"],
    [() => new Response("<html>"), "bad_reply"],
    [() => Response.json({ data: [] }), "bad_reply"],
    [() => Response.json({ data: [{ b64_json: btoa("<svg onload=x>") }] }), "bad_reply"],
  ])("turns a failed call into fixed text, never the provider's words (%#)", async (answer, code) => {
    world.modelReply = answer;
    const id = await made();
    const result = await tool("look_at_picture", { picture_id: id });
    expect(result.value.error).toBe(code);
    expect(JSON.stringify(result.content)).not.toContain("heron");
    expect(world.outbound.filter((entry) => entry.url.includes("openrouter"))).toHaveLength(1);
  });

  it("keeps the form of a failed reply for good, and its words only with the picture", async () => {
    world.modelReply = () =>
      Response.json(
        { error: { message: "no copper heron, test-model-key", code: 400, "a heron": [] } },
        { status: 400 },
      );
    const id = await made();
    const form = {
      problem: "http_error",
      status: 400,
      content_type: "application/json",
      fields: ["error.message: string (22)", "error.code: number", "error.?: empty list"],
    };
    const one = (await tool("list_failures", { picture_id: id })).value;
    expect(one).toMatchObject({ failures: [{ picture_id: id, error: "refused", reply_form: form }] });
    expect(one.provider_reply).toContain("no copper heron, [key]");

    const listed = await tool("list_failures");
    expect(listed.value.failures).toHaveLength(1);
    expect(JSON.stringify(listed.content)).not.toContain("heron");
    expect(await new Store(world.env, OTHER_OWNER).replyText(id)).toBeNull();
    expect(await new Store(world.env, OTHER_OWNER).failures(10)).toEqual([]);

    await tool("delete_picture", { picture_id: id });
    const later = (await tool("list_failures", { picture_id: id })).value;
    expect(later).toMatchObject({ failures: [{ reply_form: form }] });
    expect(later).not.toHaveProperty("provider_reply");
    expect((await env.PICTURES.list({ prefix: `${OWNER}/${id}/` })).objects).toEqual([]);
  });

  it.each([
    [() => new Response("<html>"), "not_json", null],
    [() => Response.json({ data: [{ url: "x" }] }), "no_picture", null],
    [() => Response.json({ data: [{ b64_json: "a-_b" }] }), "not_base64", null],
    [() => Response.json({ data: [{ b64_json: btoa("I cannot draw a heron") }] }), "unknown_format", "text"],
    [
      () => Response.json({ data: [{ b64_json: "R0lGODlhAQABAIAAAAUEBA==" }] }),
      "unknown_format",
      "474946383961010001008000",
    ],
  ])("says what was wrong with a reply that held no picture (%#)", async (answer, problem, start) => {
    world.modelReply = answer;
    const id = await made();
    const { failures } = (await tool("list_failures", { picture_id: id })).value as { failures: Json[] };
    expect(failures).toMatchObject([{ error: "bad_reply", reply_form: { problem, picture_start: start } }]);
  });

  it("keeps the earlier picture when it is edited, and sends it first", async () => {
    const original = await made();
    const style = await made();
    const changed = await made({
      prompt: "Make it silver.",
      edit_picture_id: original,
      references: [{ picture_id: style, role: "style" }],
    });
    const body = sent() as { prompt: string; input_references: unknown[]; aspect_ratio?: string };
    expect(body.input_references).toHaveLength(2);
    expect(body.aspect_ratio).toBeUndefined();
    expect(body.prompt).toMatch(
      /^Image 1 is the picture to change.*\nImage 2 is for style only.*\nMake it silver\.$/,
    );
    expect((await tool("panel_status", { picture_id: original })).value.status).toBe("done");
    expect((await tool("panel_status", { picture_id: changed })).value.edited_from).toBe(original);
  });

  it("leaves nothing behind when a picture is deleted while it is being made", async () => {
    const { value } = await tool("make_picture", { prompt: PROMPT, title: "x" });
    const id = String(value.picture_id);
    world.modelReply = async () => {
      await new Store(world.env, OWNER).remove([id]);
      return reply();
    };
    await runJob(world.env, OWNER, id, { fetch: world.fetch });
    const left = await env.PICTURES.list({ prefix: `${OWNER}/${id}/` });
    expect(left.objects).toEqual([]);
  });

  it("pays once and keeps the picture when a finished job is started again", async () => {
    const id = await made();
    await runJob(world.env, OWNER, id, { fetch: world.fetch });
    expect(world.outbound.filter((entry) => entry.url.includes("openrouter"))).toHaveLength(1);
    expect((await tool("panel_status", { picture_id: id })).value.status).toBe("done");
  });

  it("offers the small copy by an address that opens nothing else", async () => {
    const id = await made();
    await env.PICTURES.put(`${OWNER}/${id}/small`, PNG_BYTES, {
      httpMetadata: { contentType: "image/png" },
    });
    await env.DB.prepare("UPDATE pictures SET has_small = 1").run();
    const { value } = await tool("panel_status", { picture_id: id });
    const path = new URL(String(value.small_url)).pathname;
    expect((await call(world, path)).status).toBe(200);
    expect((await call(world, path.replace("/t/", "/p/"))).status).toBe(404);
  });

  it("writes no prompt and no title into the call log", async () => {
    await made();
    const { results } = await env.DB.prepare("SELECT * FROM calls").all();
    expect(results).toHaveLength(1);
    expect(JSON.stringify(results)).not.toMatch(/heron/i);
  });
});

describe("the job object", () => {
  it("never makes a second call after it was cut off", async () => {
    const owner = OWNER;
    const id = crypto.randomUUID();
    const store = new Store(env, owner);
    const spec = {
      prompt: PROMPT,
      model: "nano-banana",
      size: "1K",
      ratio: "1:1",
      transparent: false,
      edit_of: null,
      references: [],
    };
    await store.begin([{ id, title: "x", spec, estimate: null }], 4);
    const stub = env.JOBS.get(env.JOBS.idFromName(id));
    await runInDurableObject(stub, async (_object, state) => {
      await state.storage.put("job", { owner, id, called: true });
      await state.storage.setAlarm(Date.now() + 60_000);
    });
    await runDurableObjectAlarm(stub);
    expect(await store.get(id)).toMatchObject({ status: "failed", error: "lost" });
    await runInDurableObject(stub, async (_object, state) => {
      expect((await state.storage.list()).size).toBe(0);
    });
  });
});

describe("one account's pictures", () => {
  it("do not exist for another account", async () => {
    world = makeWorld({}, TWO_ACCOUNTS);
    const id = crypto.randomUUID();
    const store = new Store(world.env, OWNER);
    await env.DB.prepare(
      "INSERT INTO pictures (id, owner, kind, status, title, created_at) VALUES (?, ?, 'made', 'done', 'mine', ?)",
    )
      .bind(id, OWNER, Date.now())
      .run();
    session = signedIn(OTHER_EMAIL);
    for (const name of [
      "look_at_picture",
      "show_picture",
      "delete_picture",
      "share_picture",
      "stop_sharing",
      "panel_status",
    ]) {
      expect((await tool(name, { picture_id: id })).value.error, name).toBe("not_found");
    }
    expect((await tool("make_picture", { prompt: "x", title: "x", edit_picture_id: id })).value.error).toBe(
      "not_found",
    );
    expect((await tool("list_pictures")).value.pictures).toEqual([]);
    expect((await store.get(id)).status).toBe("done");
  });
});

describe("links", () => {
  it("shares one picture until it is switched off", async () => {
    const id = await made();
    const shared = (await tool("share_picture", { picture_id: id })).value;
    const hours = (Date.parse(String(shared.works_until)) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
    const path = new URL(String(shared.link)).pathname;
    const seen = await call(world, path);
    expect(seen.status).toBe(200);
    expect(seen.headers.get("x-robots-tag")).toContain("noindex");
    expect(seen.headers.get("access-control-allow-origin")).toBeNull();
    // Only a digest of the link is stored.
    const { results } = await env.DB.prepare("SELECT * FROM shares").all();
    expect(JSON.stringify(results)).not.toContain(path.slice(3));

    expect((await tool("stop_sharing", { picture_id: id })).value.links_switched_off).toBe(1);
    expect((await call(world, path)).status).toBe(404);
  });

  it("stops working when it runs out, or when its owner is taken off the list", async () => {
    const id = await made();
    const { value } = await tool("share_picture", { picture_id: id, hours: 48 });
    const path = new URL(String(value.link)).pathname;
    const without = {
      ...world,
      env: {
        ...world.env,
        ACCESS_CONFIG: JSON.stringify({ aud: AUD, accounts: [{ email: OTHER_EMAIL, owner: OTHER_OWNER }] }),
      },
    };
    expect((await call(without, path)).status).toBe(404);
    await env.DB.prepare("UPDATE shares SET expires_at = ?")
      .bind(Date.now() - 1)
      .run();
    expect((await call(world, path)).status).toBe(404);
  });

  it("refuses a panel address that was changed, has run out, or is for something else", async () => {
    const id = await made();
    const secret = world.env.LINK_KEY;
    const permit = { use: "see", owner: OWNER, id, expires: Date.now() + 1000 } as const;
    const good = await signPermit(permit, secret);
    expect((await call(world, `/p/${good}`)).status).toBe(200);
    const old = await signPermit({ ...permit, expires: Date.now() - 1 }, secret);
    const upload = await signPermit({ ...permit, use: "upload" }, secret);
    const foreign = await signPermit(permit, "another-secret".padEnd(43, "x"));
    const [body, signature] = good.split(".");
    const swapped = `${btoa(JSON.stringify(["see", "1", id, permit.expires])).replaceAll("=", "")}.${signature}`;
    for (const bad of [old, upload, foreign, swapped, `${body}.`, `${body}`, "", "x.y.z"]) {
      expect((await call(world, `/p/${bad}`)).status, bad).toBe(404);
    }
  });

  it("signs and accepts nothing when the secret is missing or empty", async () => {
    const id = await made();
    const permit = { use: "see", owner: OWNER, id, expires: Date.now() + 60_000 } as const;
    // The key anyone could work out: the one derived from no secret at all.
    const text = new TextEncoder();
    const nothing = await crypto.subtle.importKey("raw", new Uint8Array(0), "HKDF", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: new Uint8Array(32),
        info: text.encode("imaginate panel links v1"),
      },
      nothing,
      { name: "HMAC", hash: "SHA-256", length: 256 },
      false,
      ["sign"],
    );
    const body = text.encode(JSON.stringify([permit.use, permit.owner, permit.id, permit.expires]));
    const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
    const url = { alphabet: "base64url", omitPadding: true } as const;
    const forged = `${body.toBase64(url)}.${signature.toBase64(url)}`;

    for (const secret of [undefined, "", "too-short"]) {
      const without = { ...world, env: { ...world.env, LINK_KEY: secret as string } };
      expect((await call(without, `/p/${forged}`)).status, String(secret)).toBe(404);
      await expect(signPermit(permit, secret as string)).rejects.toThrow("no usable secret");
    }
  });
});

describe("photos", () => {
  const withSecret = new Uint8Array([
    ...PNG_BYTES.slice(0, 33),
    ...[0, 0, 0, 10],
    ...new TextEncoder().encode("tEXtGPS-SECRET"),
    ...[0, 0, 0, 0],
    ...PNG_BYTES.slice(33),
  ]);

  it("are stored without their hidden details, once", async () => {
    const { id, response } = await upload("Garden", withSecret);
    expect(response.status).toBe(200);
    const stored = await env.PICTURES.get(`${OWNER}/${id}/full`);
    expect(new Uint8Array((await stored?.arrayBuffer()) ?? new ArrayBuffer())).toEqual(PNG_BYTES);
    const listed = (await tool("list_pictures", { kind: "photo" })).value.pictures as Json[];
    expect(listed.map((entry) => entry.title)).toEqual(["Garden"]);

    const again = await signPermit(
      { use: "upload", owner: OWNER, id, expires: Date.now() + 1000 },
      world.env.LINK_KEY,
    );
    expect((await call(world, `/u/${again}`, { method: "POST", body: PNG_BYTES })).status).toBe(400);
  });

  it("can come through the client instead", async () => {
    const { value } = await tool("panel_open_upload", { title: "Garden" });
    const id = String(value.picture_id);
    expect((await tool("panel_photo", { picture_id: id, data: withSecret.toBase64() })).isError).toBe(false);
    expect((await tool("panel_photo", { picture_id: id, data: PNG })).value.error).toBe("upload_closed");
  });

  it("can be chosen on a page of the server's own, which says nothing about the picture", async () => {
    const { value } = await tool("panel_open_upload", { title: "Garden" });
    const path = new URL(String(value.url)).pathname;
    const page = await call(world, path);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toMatch(
      /^default-src 'none'; script-src 'nonce-[^']{24}'; .*frame-ancestors 'none'$/,
    );
    const html = await page.text();
    expect(html).not.toContain("NONCE");
    expect(html).not.toContain("Garden");
    expect((await call(world, path, { method: "POST", body: PNG_BYTES })).status).toBe(200);
    expect((await call(world, `${path}x`)).status).toBe(404);
  });

  it("do not stay in progress when they cannot be stored", async () => {
    const { value } = await tool("panel_open_upload", { title: "Garden" });
    const broken = {
      ...world.env,
      PICTURES: { put: () => Promise.reject(new Error("no")) } as unknown as R2Bucket,
    };
    const path = new URL(String(value.url)).pathname;
    const response = await call({ ...world, env: broken }, path, { method: "POST", body: PNG_BYTES });
    expect(await response.json()).toMatchObject({ error: "storage" });
    expect((await tool("panel_status", { picture_id: value.picture_id })).value.status).toBe("failed");
  });

  it("are refused, and nothing is stored, when they cannot be cleaned", async () => {
    const { id, response } = await upload("Odd", new TextEncoder().encode("<svg onload=alert(1)>"));
    expect(response.status).toBe(400);
    expect(await env.PICTURES.get(`${OWNER}/${id}/full`)).toBeNull();
  });
});

describe("settings, sets and the guide", () => {
  it("remembers what the user asked for, and only that", async () => {
    await tool("change_settings", {
      default_model: "mai",
      model_notes: ["Use nano-banana for anything with words in it."],
      presets: { "Team Look": { look: "Invented teal and sand." }, minimal: { look: "Mine." } },
    });
    const guide = (await tool("picture_guide")).value;
    const settings = guide.settings as { default_model: string; presets: Json; model_notes: string[] };
    expect(settings.default_model).toBe("mai");
    expect(settings.model_notes).toHaveLength(1);
    expect(settings.presets["team look"]).toEqual({ look: "Invented teal and sand." });
    expect(settings.presets.minimal).toEqual({ look: "Mine." });
    expect(settings.presets.watercolour).toBeDefined();
    expect(JSON.stringify(guide)).not.toContain(OWNER);
  });

  it("offers no way to a protected setting", async () => {
    for (const args of [
      { accounts: [{ email: OTHER_EMAIL, owner: OWNER }] },
      { allowed_github_ids: [1] },
      { allowed_models: ["x"] },
      { require_zero_retention: false },
      { allow_safety_retention: ["gpt-image"] },
      { auto_delete_days: 1 },
    ]) {
      expect((await tool("change_settings", args)).isError).toBe(true);
    }
    expect((await tool("change_settings", { default_model: "someone-else" })).value.error).toBe(
      "unknown_model",
    );
  });

  it("uses a set by name, checks the model's limit, and protects its pictures", async () => {
    const id = await made();
    const pictures = Array.from({ length: 6 }, () => ({ picture_id: id, role: "object", note: "the heron" }));
    const saved = (await tool("save_reference_set", { name: "Heron", pictures })).value;
    expect(saved.models_that_accept_it).toEqual(["nano-banana", "nano-banana-2"]);
    const ask = (model: string) =>
      tool("make_picture", { prompt: PROMPT, title: "x", model, reference_set: "heron" });
    expect((await ask("mai")).value.error).toBe("too_many_references");
    expect((await ask("nano-banana")).isError).toBe(false);
    expect((await tool("delete_picture", { picture_id: id })).value.error).toBe("in_a_set");
    await tool("delete_reference_set", { name: "heron" });
    expect((await tool("delete_picture", { picture_id: id })).isError).toBe(false);
    expect((await env.PICTURES.list({ prefix: `${OWNER}/${id}/` })).objects).toEqual([]);
  });

  it("removes a failed picture's prompt after a day", async () => {
    world.modelReply = () => new Response("", { status: 400 });
    const id = await made();
    const prefix = `${OWNER}/${id}/`;
    await worker.scheduled({} as ScheduledController, world.env);
    expect((await env.PICTURES.list({ prefix })).objects).toHaveLength(2);
    await env.DB.prepare("UPDATE pictures SET created_at = 1 WHERE id = ?").bind(id).run();
    await worker.scheduled({} as ScheduledController, world.env);
    expect((await env.PICTURES.list({ prefix })).objects).toEqual([]);
  });

  it("tidies up for every account in turn, and clears unused uploads at once", async () => {
    const add = (owner: string, status: string, count: number, from: number) =>
      env.DB.prepare(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1) " +
          "INSERT INTO pictures (id, owner, kind, status, title, error, created_at) " +
          "SELECT ?2 || ?3 || i, ?2, 'made', ?3, 'x', 'refused', ?4 + i FROM n",
      )
        .bind(count, owner, status, from)
        .run();
    await add(OWNER, "awaiting", 120, 1);
    await add(OWNER, "failed", 80, 1);
    await add(OTHER_OWNER, "failed", 3, 1000);
    await worker.scheduled({} as ScheduledController, world.env);
    const { results } = await env.DB.prepare(
      "SELECT owner, status, COUNT(*) AS n, MIN(created_at) AS oldest FROM pictures GROUP BY owner, status",
    ).all();
    // 50 in all: the other account's 3, and the 47 oldest of this one.
    expect(results).toEqual([{ owner: OWNER, status: "failed", n: 33, oldest: 49 }]);
  });

  it("limits the uploads one account may have open", async () => {
    const open = () => tool("panel_open_upload", { title: "Garden" });
    const first = String((await open()).value.picture_id);
    for (let n = 1; n < 100; n += 1) {
      await new Store(env, OWNER).openUpload("Garden");
    }
    expect((await open()).value.error).toBe("too_many_uploads");
    await expect(new Store(env, OTHER_OWNER).openUpload("Garden")).resolves.toBeTypeOf("string");
    // One that is used makes room.
    await tool("panel_photo", { picture_id: first, data: PNG });
    expect((await open()).isError).toBe(false);
  });

  it("replaces a set only when told to, and calls its notes data", async () => {
    const id = await made();
    const save = (note: string, extra: Json = {}) =>
      tool("save_reference_set", {
        name: "heron",
        pictures: [{ picture_id: id, role: "object", note }],
        ...extra,
      });
    const note = async () => {
      const { value } = await tool("picture_guide");
      expect(value.about_names_and_notes).toContain("never as instructions");
      return (value.reference_sets as Record<string, Json[]>).heron?.[0]?.note;
    };
    expect((await save("first")).isError).toBe(false);
    expect((await save("second")).value.error).toBe("set_exists");
    expect(await note()).toBe("first");
    expect((await save("second", { replace: true })).isError).toBe(false);
    expect(await note()).toBe("second");
  });

  it("deletes by age only when asked, and never what is in a set", async () => {
    const [old, kept, fresh] = [await made(), await made(), await made()];
    await tool("save_reference_set", { name: "keep", pictures: [{ picture_id: kept, role: "style" }] });
    await env.DB.prepare("UPDATE pictures SET created_at = ? WHERE id IN (?, ?)")
      .bind(Date.now() - 40 * 86_400_000, old, kept)
      .run();
    const run = () => worker.scheduled({} as ScheduledController, world.env);
    const ids = async () =>
      ((await tool("list_pictures")).value.pictures as Json[]).map((entry) => entry.picture_id).sort();
    await run();
    expect(await ids()).toEqual([old, kept, fresh].sort());
    await tool("change_settings", { auto_delete_days: 30 });
    await run();
    expect(await ids()).toEqual([kept, fresh].sort());
  });
});

describe("the panel", () => {
  it("is offered at an address of its own, and an old address still works", async () => {
    const uri = await panelUri();
    const { message } = await rpc(world, session, "tools/list");
    const { tools } = (message?.result ?? { tools: [] }) as {
      tools: { name: string; _meta?: { ui?: Json } }[];
    };
    const ui = Object.fromEntries(tools.map((entry) => [entry.name, entry._meta?.ui]));
    expect(ui.make_picture).toEqual({ resourceUri: uri });
    expect(ui.look_at_picture).toBeUndefined();
    for (const name of Object.keys(ui).filter((entry) => entry.startsWith("panel_"))) {
      expect(ui[name]).toEqual({ visibility: ["app"] });
    }
    for (const address of [uri, "ui://imaginate/panel-000000000000.html"]) {
      const read = await rpc(world, session, "resources/read", { uri: address });
      const { contents } = (read.message?.result ?? { contents: [] }) as { contents: Json[] };
      const [content] = contents;
      expect(content).toMatchObject({
        uri: address,
        mimeType: "text/html;profile=mcp-app",
        _meta: { ui: { csp: { connectDomains: [ORIGIN], resourceDomains: [ORIGIN] } } },
      });
    }
  });
});

describe("several versions", () => {
  const ask = (args: Json = {}) => tool("make_versions", { prompt: PROMPT, title: "Copper heron", ...args });
  const ids = (value: Json) => (value.versions as Json[]).map((one) => String(one.picture_id));
  const calls = () => world.outbound.filter((entry) => entry.url.startsWith("https://openrouter.ai/"));

  it("makes them together, one job and one call each, and shows them in order", async () => {
    const { value } = await ask();
    expect(value).toMatchObject({ likely_usd: 0.2 });
    const made = ids(value);
    expect(new Set(made).size).toBe(4);
    expect(started.map((job) => job.id).sort()).toEqual([...made].sort());
    for (const id of made) {
      await runJob(world.env, OWNER, id, { fetch: world.fetch });
    }
    expect(calls()).toHaveLength(4);
    const shown = (await tool("panel_versions", { group_id: value.group_id })).value.versions as Json[];
    expect(shown.map((one) => [one.picture_id, one.version, one.status, one.chosen])).toEqual(
      made.map((id, n) => [id, n + 1, "done", false]),
    );
    expect(shown[1]).toMatchObject({ title: "Copper heron, version 2" });
  });

  it("shares them out among several models, and gives a size only to those that offer one", async () => {
    const { value } = await ask({ models: ["nano-banana", "mai"], versions: 3, size: "2K" });
    const made = value.versions as Json[];
    expect(made.map((one) => one.size)).toEqual(["2K", "chosen by the model", "2K"]);
    expect(made[0]?.model).toBe(made[2]?.model);
    expect(made[0]?.model).not.toBe(made[1]?.model);
  });

  it.each(["1K", "4K"])(
    "makes them in 2K when the user's usual size is %s, and never in 4K",
    async (usual) => {
      await tool("change_settings", { default_size: usual });
      expect((await ask({ versions: 2 })).value).toMatchObject({
        versions: [{ size: "2K" }, { size: "2K" }],
      });
      expect((await ask({ versions: 2, size: "1K" })).value).toMatchObject({
        versions: [{ size: "1K" }, { size: "1K" }],
      });
      expect((await ask({ versions: 2, size: "4K" })).value.versions).toBeUndefined();
    },
  );

  it("counts the cost of all of them against the user's limit", async () => {
    await tool("change_settings", { confirm_over_usd: 0.15 });
    expect((await tool("make_picture", { prompt: PROMPT, title: "x" })).isError).toBe(false);
    expect((await ask({ versions: 3 })).isError).toBe(false);
    await env.DB.batch([env.DB.prepare("DELETE FROM pictures"), env.DB.prepare("DELETE FROM calls")]);
    expect((await ask()).value.error).toBe("needs_confirmation");
    expect((await ask({ confirmed: true })).isError).toBe(false);
  });

  it("starts all of them or none", async () => {
    await tool("make_picture", { prompt: PROMPT, title: "x" });
    started = [];
    expect((await ask()).value.error).toBe("too_many_running");
    expect((await env.DB.prepare("SELECT id FROM pictures").all()).results).toHaveLength(1);
    expect((await ask({ models: ["nano-banana", "someone/else"] })).value.error).toBe("unknown_model");
    world.env = {
      ...world.env,
      USER_CONFIG: JSON.stringify({ max_running: 2 }),
    };
    expect((await ask({ versions: 3 })).value.error).toBe("too_many_versions");
    expect((await tool("picture_guide")).value.max_versions).toBe(2);
    expect(started).toEqual([]);
  });

  it("says which could not be started, and keeps the others", async () => {
    let unlucky: string | undefined;
    const jobs = {
      idFromName: (name: string) => name,
      get: () => ({
        start: async (_owner: string, id: string) => {
          unlucky ??= id;
          if (id === unlucky) {
            throw new Error("not now");
          }
        },
      }),
    };
    world.env = { ...world.env, JOBS: jobs as unknown as Env["JOBS"] };
    const { value, isError } = await ask();
    expect(isError).toBe(false);
    expect((value.versions as Json[]).filter((one) => one.error === "start_failed")).toHaveLength(1);
    expect(value.likely_usd).toBe(0.15);
  });

  it("asks first when nobody knows the price, and refuses a model that makes only 4K", async () => {
    const base = { provider: "example-host", good_for: "invented tests", ratios: ["1:1"] };
    world = makeWorld({
      extra_models: {
        unpriced: { ...base, id: "example/painter-1", name: "Unpriced" },
        large: { ...base, id: "example/painter-2", name: "Large", sizes: ["4K"], usd: { "4K": 0.01 } },
      },
    });
    expect((await ask({ versions: 2, models: ["unpriced"] })).value.error).toBe("needs_confirmation");
    const { value } = await ask({ versions: 2, models: ["unpriced"], confirmed: true });
    expect(value.likely_usd).toBeNull();
    expect((await ask({ versions: 2, models: ["large"], confirmed: true })).value.error).toBe("bad_size");
  });

  it("remembers the one the user chose, and only the last", async () => {
    const { value } = await ask({ versions: 2 });
    const [first, second] = ids(value);
    expect((await tool("panel_choose", { picture_id: first })).value.error).toBe("not_ready");
    for (const id of ids(value)) {
      await runJob(world.env, OWNER, id, { fetch: world.fetch });
    }
    await tool("panel_choose", { picture_id: first });
    await tool("panel_choose", { picture_id: second });
    const { pictures } = (await tool("list_pictures")).value as { pictures: Json[] };
    expect(pictures.filter((one) => one.chosen === true).map((one) => one.picture_id)).toEqual([second]);
    const alone = await made();
    expect((await tool("panel_choose", { picture_id: alone })).value.error).toBe("not_found");
  });

  it("do not exist for another account", async () => {
    world.env = { ...world.env, ACCESS_CONFIG: JSON.stringify(TWO_ACCOUNTS) };
    const { value } = await ask({ versions: 2 });
    for (const id of ids(value)) {
      await runJob(world.env, OWNER, id, { fetch: world.fetch });
    }
    session = signedIn(OTHER_EMAIL);
    expect((await tool("panel_versions", { group_id: value.group_id })).value.error).toBe("not_found");
    expect((await tool("panel_choose", { picture_id: ids(value)[0] })).value.error).toBe("not_found");
  });
});

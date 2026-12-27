// Shared test helpers. Everything here is invented: accounts, keys, tags.

import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { AccessSession } from "../src/access.ts";
import worker from "../src/index.ts";

export const ORIGIN = "https://worker.example";
export const AUD = "a1".repeat(32);
export const EMAIL = "someone@example.org";
export const OTHER_EMAIL = "other@example.org";
export const OWNER = "4242";
export const OTHER_OWNER = "777";
export const ONE_ACCOUNT = { aud: AUD, accounts: [{ email: EMAIL, owner: OWNER }] };
export const TWO_ACCOUNTS = {
  aud: AUD,
  accounts: [...ONE_ACCOUNT.accounts, { email: OTHER_EMAIL, owner: OTHER_OWNER }],
};

/** What the platform hands over once Access has signed someone in. */
export function signedIn(email: unknown = EMAIL, aud: unknown = AUD): AccessSession {
  return { aud, getIdentity: async () => ({ email }) };
}

export interface Outbound {
  url: string;
  method: string;
  headers: Headers;
  body: string;
}

export interface World {
  env: Env;
  outbound: Outbound[];
  /** What the fake model provider answers. It is given the request, so a slow model can wait on its signal. */
  modelReply: (init?: RequestInit) => Response | Promise<Response>;
  fetch: typeof fetch;
}

export function makeWorld(userConfig: unknown = {}, accessConfig: unknown = ONE_ACCOUNT): World {
  const world: World = {
    env: {
      ...env,
      COMMIT: "test-commit",
      USER_CONFIG: typeof userConfig === "string" ? userConfig : JSON.stringify(userConfig),
      ACCESS_CONFIG: JSON.stringify(accessConfig),
      LINK_KEY: "test-link-key-".padEnd(43, "x"),
      OPENROUTER_API_KEY: "test-model-key",
    } as Env,
    outbound: [],
    modelReply: () => Response.json({ error: { code: 500 } }, { status: 500 }),
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      // The runtime refuses options it does not support here, as it would on a real call.
      new Request(input, init);
      const seen = {
        url: String(input),
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers),
        body: typeof init?.body === "string" ? init.body : "",
      };
      world.outbound.push(seen);
      if (seen.url.startsWith("https://openrouter.ai/")) {
        return world.modelReply(init);
      }
      throw new Error(`unexpected outbound request in a test: ${seen.url}`);
    }) as typeof fetch,
  };
  return world;
}

/** A model that never answers: the call ends only when its time limit fires. */
export function neverReplies(init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const signal = init?.signal;
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

/** One request, through the Worker's own entry point. Without a session it is a request that did not come through a sign-in. */
export async function call(
  world: World,
  path: string,
  init: RequestInit = {},
  session?: AccessSession,
): Promise<Response> {
  const ctx = createExecutionContext();
  Object.defineProperty(ctx, "access", { value: session });
  const response = await worker.fetch(
    new Request<unknown, IncomingRequestCfProperties>(`${ORIGIN}${path}`, {
      redirect: "manual",
      ...(init as RequestInit<IncomingRequestCfProperties>),
    }),
    world.env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return response;
}

/** Sends one JSON-RPC request to /mcp and returns the HTTP response and the JSON-RPC reply. */
export async function rpc(
  world: World,
  session: AccessSession | undefined,
  method: string,
  params: Record<string, unknown> = {},
  extraHeaders: Record<string, string> = {},
): Promise<{ response: Response; message: Record<string, unknown> | undefined }> {
  const response = await call(
    world,
    "/mcp",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...extraHeaders,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    },
    session,
  );
  const text = await response.text();
  let message: Record<string, unknown> | undefined;
  if ((response.headers.get("content-type") ?? "").includes("text/event-stream")) {
    for (const line of text.split("\n")) {
      if (line.startsWith("data:")) {
        const candidate = JSON.parse(line.slice(5)) as Record<string, unknown>;
        if (candidate.id === 1) {
          message = candidate;
        }
      }
    }
  } else if (text.trim().startsWith("{")) {
    message = JSON.parse(text) as Record<string, unknown>;
  }
  return { response, message };
}

/** Gives a test an empty index, built from the real migration files. */
export async function migrate(db: D1Database): Promise<void> {
  for (const table of ["pictures", "shares", "settings", "reference_sets", "calls"]) {
    await db.prepare(`DROP TABLE IF EXISTS ${table}`).run();
  }
  const files = [
    await import("../migrations/0001_index.sql?raw"),
    await import("../migrations/0002_failed_replies.sql?raw"),
    await import("../migrations/0003_versions.sql?raw"),
  ];
  const statements = files
    .map((file) => file.default)
    .join("\n")
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");
  for (const statement of statements) {
    await db.prepare(statement).run();
  }
}

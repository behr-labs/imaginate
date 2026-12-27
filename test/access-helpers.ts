// Test helpers for a deployment behind Cloudflare Access. They go through the
// Worker's entry point, so every test here also checks that an ACCESS_CONFIG
// alone switches the GitHub sign-in off. Everything is invented.

import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import type { AccessSession } from "../src/access.ts";
import worker from "../src/index.ts";
import { makeWorld as makeGitHubWorld, ORIGIN, type World } from "./helpers.ts";

export const AUD = "a1".repeat(32);
export const EMAIL = "someone@example.org";
export const OTHER_EMAIL = "other@example.org";
export const OWNER = "4242";
export const ONE_ACCOUNT = { aud: AUD, accounts: [{ email: EMAIL, owner: OWNER }] };
/** What the platform hands over once Access has signed someone in. */
export function signedIn(email: unknown = EMAIL, aud: unknown = AUD): AccessSession {
  return { aud, getIdentity: async () => ({ email }) };
}

/** The shared world, set up for Access. Its GitHub list still names an account, which must open nothing. */
export function makeWorld(accessConfig: unknown = ONE_ACCOUNT): World {
  const world = makeGitHubWorld();
  world.env = {
    ...world.env,
    ACCESS_CONFIG: JSON.stringify(accessConfig),
    LINK_KEY: "test-link-key-".padEnd(43, "x"),
  };
  return world;
}

/** One request. Without a session it is a request that did not come through a sign-in. */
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

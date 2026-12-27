// Request routing for a deployment behind Cloudflare Access: one that has an
// ACCESS_CONFIG (index.ts chooses).
//
// The four addresses in files.ts (/p, /t, /u and /s) carry their own
// permission, because a panel and the holder of a share link cannot sign in.
// Everything else needs a Cloudflare Access sign-in by an account on this
// Worker's own list (access.ts), `/health` included.
//
// Access answers the sign-in itself, on Cloudflare's side: the OAuth
// addresses, the tokens and the sign-in page never reach this Worker, and it
// stores nothing about them.
//
// Security invariants (see README.md): no request or response body is ever
// logged, and no content travels in a URL. This file and everything it calls
// is free of console output.

import { identify, isOwner, type Refusal } from "./access.ts";
import { type AccessConfig, parseAccessConfig } from "./config/access.ts";
import { NAME, VERSION } from "./config/meta.ts";
import { ConfigError, parseUserConfig, type UserConfig } from "./config/schema.ts";
import { handleFile, isFileRoute } from "./files.ts";
import { canSign } from "./links.ts";
import { handleMcp } from "./mcp.ts";
import { Store } from "./store.ts";

const NO_STORE = { "cache-control": "no-store" } as const;

const REFUSALS: Readonly<Record<Refusal, string>> = {
  no_access_session: "This request did not come through the Cloudflare Access sign-in.",
  wrong_application: "The sign-in is for another Access application.",
  no_identity: "Cloudflare Access did not say who signed in.",
  not_allowed: "This account is not on the server's list.",
};

function json(status: number, body: object): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

function misconfigured(message: string): Response {
  return json(500, { error: "server_misconfigured", message });
}

export async function handleAccessRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const { pathname, origin } = new URL(request.url);

  // Fail closed: with a bad configuration nothing is served.
  let access: AccessConfig;
  let config: UserConfig;
  try {
    access = parseAccessConfig(env.ACCESS_CONFIG);
    config = parseUserConfig(env.USER_CONFIG);
  } catch (error) {
    if (error instanceof ConfigError) {
      return misconfigured(error.message);
    }
    throw error;
  }

  if (isFileRoute(pathname)) {
    return handleFile(request, env, {
      linkKey: env.LINK_KEY,
      isOwner: (owner) => isOwner(owner, access),
    });
  }

  const caller = await identify(ctx.access, access);
  if ("refused" in caller) {
    return json(403, { error: caller.refused, message: REFUSALS[caller.refused] });
  }
  if (request.method === "GET" && pathname === "/health") {
    return json(200, { name: NAME, version: VERSION, commit: env.COMMIT });
  }
  if (pathname !== "/mcp") {
    return json(404, { error: "not_found" });
  }
  if (typeof env.OPENROUTER_API_KEY !== "string" || env.OPENROUTER_API_KEY === "") {
    return misconfigured("OPENROUTER_API_KEY is not set.");
  }
  // Without it no panel could show a picture, and one would already have been paid for.
  if (!canSign(env.LINK_KEY)) {
    return misconfigured("LINK_KEY is not set, or is too short.");
  }
  return handleMcp(request, {
    env,
    config,
    store: new Store(env, caller.owner),
    linkKey: env.LINK_KEY,
    origin,
  });
}

// The routes that serve a picture or take a photo without a sign-in. They are
// the only paths that Cloudflare Access must let through (INSTALL.md), so each
// checks its own permission and does nothing without it.
//
//   GET  /p/<permit>   one picture, for ten minutes, for the panel
//   GET  /t/<permit>   its small copy, the same way
//   GET  /u/<permit>   a page to choose one photo on, for an app whose panel cannot
//   POST /u/<permit>   one photo, once, from the panel or that page
//   GET  /s/<token>    one picture, while its share link lasts
//
// A stored file is served only as one of three picture types, with sniffing
// off and a policy that lets it run nothing.

import { readCappedBody } from "./body.ts";
import { PictureError } from "./errors.ts";
import { readPermit, shareHash } from "./links.ts";
import { findShare, Store } from "./store.ts";
import { MAX_PHOTO_BYTES, storePhoto } from "./tools.ts";
import UPLOAD_PAGE from "./upload.html";

const HEADERS = {
  "cache-control": "private, no-store",
  "content-security-policy": "default-src 'none'; sandbox",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow, noarchive",
} as const;

// A panel runs at an address of its own that is not known in advance. The permit is what lets it in,
// and no cookie is ever read here.
const PANEL_HEADERS = {
  ...HEADERS,
  "access-control-allow-origin": "*",
  "cross-origin-resource-policy": "cross-origin",
} as const;

const TYPES: ReadonlySet<string> = new Set(["image/jpeg", "image/png", "image/webp"]);

export function isFileRoute(pathname: string): boolean {
  return /^\/[pstu]\//.test(pathname);
}

function gone(headers: HeadersInit): Response {
  return new Response("This link has run out or was switched off.", { status: 404, headers });
}

function serveFull(store: Store, id: string, headers: HeadersInit): Promise<Response> {
  return store.full(id).then((file) => serve(file, headers));
}

function serve(file: R2ObjectBody | null, headers: HeadersInit): Response {
  const type = file?.httpMetadata?.contentType;
  if (file === null || type === undefined || !TYPES.has(type)) {
    return gone(headers);
  }
  const all = new Headers(headers);
  all.set("content-type", type);
  all.set("content-length", String(file.size));
  all.set("content-disposition", `inline; filename="picture.${type.slice(6).replace("jpeg", "jpg")}"`);
  return new Response(file.body, { headers: all });
}

/** The page is the same for everyone and names nothing. Its address is the permit, so it is kept from every other site. */
function uploadPage(): Response {
  const nonce = crypto.getRandomValues(new Uint8Array(16)).toBase64();
  return new Response(UPLOAD_PAGE.replaceAll("NONCE", nonce), {
    headers: {
      ...HEADERS,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy":
        `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; ` +
        "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}

export interface FileRules {
  /** The secret that signed the panel's addresses. */
  readonly linkKey: string;
  /** True while someone on the sign-in list files their pictures under this name. */
  readonly isOwner: (owner: string) => boolean;
}

export async function handleFile(request: Request, env: Env, rules: FileRules): Promise<Response> {
  const { pathname } = new URL(request.url);
  const route = pathname[1];
  const token = pathname.slice(3);

  if (route === "s") {
    if (request.method !== "GET") {
      return new Response(null, { status: 405, headers: { ...HEADERS, allow: "GET" } });
    }
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      return gone(HEADERS);
    }
    const found = await findShare(env.DB, await shareHash(token));
    // A link of someone taken off the list stops working at once.
    if (found === null || !rules.isOwner(found.owner)) {
      return gone(HEADERS);
    }
    return serveFull(new Store(env, found.owner), found.picture_id, HEADERS);
  }

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...PANEL_HEADERS,
        "access-control-allow-methods": route === "u" ? "POST" : "GET",
        "access-control-allow-headers": "content-type",
      },
    });
  }
  const allow = route === "u" ? ["GET", "POST"] : ["GET"];
  if (!allow.includes(request.method)) {
    return new Response(null, { status: 405, headers: { ...PANEL_HEADERS, allow: allow.join(", ") } });
  }
  const use = route === "u" ? "upload" : route === "t" ? "small" : "see";
  const permit = await readPermit(token, use, rules.linkKey, Date.now());
  if (permit === null || !rules.isOwner(permit.owner)) {
    return gone(PANEL_HEADERS);
  }
  const store = new Store(env, permit.owner);
  if (route === "p") {
    return serveFull(store, permit.id, PANEL_HEADERS);
  }
  if (route === "t") {
    return serve(await store.small(permit.id), PANEL_HEADERS);
  }
  if (request.method === "GET") {
    return uploadPage();
  }
  const bytes = await readCappedBody(request, MAX_PHOTO_BYTES);
  try {
    if (bytes === null) {
      throw new PictureError("too_large");
    }
    await storePhoto(env, store, permit.id, bytes);
    return Response.json({ stored: true }, { headers: PANEL_HEADERS });
  } catch (error) {
    const known = error instanceof PictureError ? error : new PictureError("storage");
    return Response.json(
      { error: known.code, message: known.message },
      { status: 400, headers: PANEL_HEADERS },
    );
  }
}

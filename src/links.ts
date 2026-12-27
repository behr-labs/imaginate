// The addresses that work without a sign-in.
//
// A panel cannot sign in, so it is given addresses that carry their own
// permission: one picture or one upload, for one account, for ten minutes,
// signed so that nobody can make or change one. A share link is different: a
// long random value that means something only while its row exists, so it can
// be switched off. Only a digest of it is stored.

export const PANEL_LINK_MS = 10 * 60_000;

export interface Permit {
  /** What it allows: to see a picture, to see its small copy, or to fill an upload. */
  readonly use: "see" | "small" | "upload";
  readonly owner: string;
  readonly id: string;
  readonly expires: number;
}

const encoder = new TextEncoder();

const MIN_SECRET_CHARS = 32;

/** True if `secret` can sign. One that was never set arrives as undefined, whatever its type says. */
export function canSign(secret: string | undefined): boolean {
  return typeof secret === "string" && secret.length >= MIN_SECRET_CHARS;
}

/** The signing key, derived from the LINK_KEY secret for this one use. */
async function signingKey(secret: string): Promise<CryptoKey> {
  // A missing secret would encode to an empty key, which anyone could work out.
  if (!canSign(secret)) {
    throw new Error("no usable secret to derive the link key from");
  }
  const base = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(32),
      info: encoder.encode("imaginate panel links v1"),
    },
    base,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign", "verify"],
  );
}

const url = { alphabet: "base64url", omitPadding: true } as const;

export async function signPermit(permit: Permit, secret: string): Promise<string> {
  const body = encoder.encode(JSON.stringify([permit.use, permit.owner, permit.id, permit.expires]));
  const signature = await crypto.subtle.sign("HMAC", await signingKey(secret), body);
  return `${body.toBase64(url)}.${new Uint8Array(signature).toBase64(url)}`;
}

/** The permit in `token`, or null unless it was signed here, is for `use`, and has not run out. */
export async function readPermit(
  token: string,
  use: Permit["use"],
  secret: string,
  now: number,
): Promise<Permit | null> {
  try {
    const [body, signature, ...more] = token.split(".");
    if (body === undefined || signature === undefined || more.length > 0 || token.length > 500) {
      return null;
    }
    const bytes = Uint8Array.fromBase64(body, url);
    const good = await crypto.subtle.verify(
      "HMAC",
      await signingKey(secret),
      Uint8Array.fromBase64(signature, url),
      bytes,
    );
    if (!good) {
      return null;
    }
    const [what, owner, id, expires] = JSON.parse(new TextDecoder().decode(bytes)) as unknown[];
    if (what !== use || typeof owner !== "string" || typeof id !== "string" || typeof expires !== "number") {
      return null;
    }
    return expires > now ? { use, owner, id, expires } : null;
  } catch {
    return null;
  }
}

export function newShareToken(): string {
  return crypto.getRandomValues(new Uint8Array(32)).toBase64(url);
}

export async function shareHash(token: string): Promise<string> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(token))).toHex();
}

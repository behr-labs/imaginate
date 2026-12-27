// Who is asking. Cloudflare Access signs the caller in before a request reaches
// this Worker, and the platform then hands over who that was in `ctx.access`. A
// caller cannot set it: it is not a header.
//
// Access has a rule of its own. This is a second check, so that a rule that is
// missing, switched off or set too wide still lets in only the accounts on this
// Worker's own list.
//
// Each refusal has a code of its own, so that a fault in the setup can be told
// apart from a wrong account. No refusal repeats an address or a setting.

import type { AccessConfig } from "./config/access.ts";

export type Refusal = "no_access_session" | "wrong_application" | "no_identity" | "not_allowed";

/** What the platform gives in `ctx.access`. Typed loosely: nothing in it is taken on trust. */
export interface AccessSession {
  readonly aud?: unknown;
  getIdentity(): Promise<{ readonly email?: unknown } | null | undefined>;
}

export type Caller = { readonly owner: string } | { readonly refused: Refusal };

/** The name the caller's pictures are filed under, or why they may not go on. */
export async function identify(session: AccessSession | undefined, config: AccessConfig): Promise<Caller> {
  if (session === undefined || session === null) {
    return { refused: "no_access_session" };
  }
  if (session.aud !== config.aud) {
    return { refused: "wrong_application" };
  }
  let email: unknown;
  try {
    email = (await session.getIdentity())?.email;
  } catch {
    return { refused: "no_identity" };
  }
  // A path that Access lets through without a sign-in has a session with no person in it.
  if (typeof email !== "string" || email === "") {
    return { refused: "no_identity" };
  }
  // Lower case turns a few foreign letters into plain ones, so an address with any other letter is nobody's here.
  if (!/^[\x21-\x7e]+$/.test(email)) {
    return { refused: "not_allowed" };
  }
  const address = email.toLowerCase();
  const account = config.accounts.find((one) => one.email === address);
  return account === undefined ? { refused: "not_allowed" } : { owner: account.owner };
}

/** True while an account on the list still files its pictures under this name. */
export function isOwner(owner: string, config: AccessConfig): boolean {
  return config.accounts.some((account) => account.owner === owner);
}

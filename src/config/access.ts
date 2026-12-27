// Schema for the ACCESS_CONFIG secret: which Cloudflare Access application
// guards this Worker, whose sign-in it accepts, and the name each person's
// pictures are filed under. It changes only through a file uploaded from the
// deployer's computer (`scripts/access.ts`). No tool can read or change it.
//
// Fail closed: a missing or blank value, an unknown key, a wrong type or
// malformed JSON is an error, and the Worker refuses to serve.

import { z } from "zod";
import { ConfigError, problemsOf } from "./schema.ts";

const account = z.strictObject({
  /** The address Access reports for this person. Plain letters only; compared in lower case, as a whole. */
  email: z
    .string()
    .max(254)
    .regex(/^[\x21-\x7e]+$/)
    .regex(/^[^@*]+@[^@*]+$/)
    .toLowerCase(),
  /**
   * The name this person's pictures, settings and links are stored under. It
   * must never change once there are pictures: a new name starts empty.
   */
  owner: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
});

export const accessConfigSchema = z.strictObject({
  /** The application's audience tag: 64 hexadecimal characters. */
  aud: z.string().regex(/^[0-9a-f]{64}$/),
  accounts: z
    .array(account)
    .min(1)
    .max(100)
    // Two addresses may share an owner: one person with two. One address with two owners is a mistake.
    .refine((accounts) => new Set(accounts.map((one) => one.email)).size === accounts.length),
});

export type AccessConfig = z.infer<typeof accessConfigSchema>;

export function parseAccessConfig(raw: string | undefined): AccessConfig {
  if (raw === undefined || raw.trim() === "") {
    throw new ConfigError("ACCESS_CONFIG is not set");
  }
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch {
    throw new ConfigError("ACCESS_CONFIG is not valid JSON");
  }
  const result = accessConfigSchema.safeParse(input);
  if (!result.success) {
    throw new ConfigError(`ACCESS_CONFIG is invalid: ${problemsOf(result.error)}`);
  }
  return result.data;
}

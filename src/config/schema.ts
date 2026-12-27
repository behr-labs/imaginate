// Schema for the USER_CONFIG secret: the protected settings. They decide
// which models and providers may be called, and the retention rule, so they
// change only through a file uploaded from the deployer's computer
// (`scripts/config.ts`). No tool can read or change them. Who may sign in is in
// access.ts. Everyday settings, which a tool can change, are in src/settings.ts.
//
// Fail closed: an unknown key, a wrong type or malformed JSON is an error, and
// the Worker refuses to serve. A missing or empty value means "all defaults".

import { z } from "zod";

const key = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "lower-case letters, digits and hyphens");
const usd = z.number().min(0).max(100);

const model = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:-]*$/i, "must look like vendor/model"),
  provider: z.string().regex(/^[a-z0-9][a-z0-9-]*(\/[a-z0-9-]+)*$/, "an OpenRouter provider tag"),
  name: z.string().trim().min(1).max(80),
  good_for: z.string().trim().min(1).max(300),
  weak_at: z.string().trim().max(300).default(""),
  sizes: z.array(z.enum(["1K", "2K", "4K"])).default([]),
  ratios: z
    .array(z.string().regex(/^[1-9][0-9]?:[1-9][0-9]?$/))
    .min(1)
    .max(20),
  max_references: z.number().int().min(0).max(14).default(0),
  transparent: z.boolean().default(false),
  quality: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
  usd: z
    .strictObject({ "1K": usd, "2K": usd, "4K": usd, any: usd })
    .partial()
    // A missing price is left out, not present and undefined.
    .transform((prices) => prices as Partial<Record<"1K" | "2K" | "4K" | "any", number>>)
    .default({}),
});

export const userConfigSchema = z.strictObject({
  // Not read any more: the version that signed in through GitHub kept its list
  // here. It is still accepted, so that one uploaded file serves both versions
  // while going back is possible. It lets nobody in.
  allowed_github_ids: z.unknown().optional(),
  // Keys from src/models.ts or `extra_models`. Left out: all of them.
  allowed_models: z.array(key).min(1).max(30).optional(),
  extra_models: z.record(key, model).default({}),
  // True asks OpenRouter for an endpoint that keeps nothing. False still
  // denies data collection and still pins the provider.
  require_zero_retention: z.boolean().default(true),
  // The exceptions, by model key: the zero-retention rule is not asked for on
  // these, so their provider may keep prompts and pictures for its own safety
  // checks. Data collection is still denied, and the provider still pinned.
  allow_safety_retention: z.array(key).max(30).default([]),
  max_running: z.number().int().min(1).max(10).default(4),
  timeout_s: z.number().int().min(30).max(600).default(300),
});

export type UserConfig = z.infer<typeof userConfigSchema>;

/** Raised when a configuration secret cannot be used. The message never contains configured values. */
export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

/** What is wrong, as paths and rule names only: never a configured value. */
export function problemsOf(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      // The deployer chooses the names of extra models, so they count as values too.
      const safe = issue.path[0] === "extra_models" ? issue.path.slice(0, 1) : issue.path;
      return `${safe.length > 0 ? safe.join(".") : "(root)"}: ${issue.code}`;
    })
    .join("; ");
}

/**
 * Parses the raw USER_CONFIG value. Undefined or blank means all defaults.
 * Anything else must be valid JSON that satisfies the schema.
 */
export function parseUserConfig(raw: string | undefined): UserConfig {
  let input: unknown = {};
  if (raw !== undefined && raw.trim() !== "") {
    try {
      input = JSON.parse(raw);
    } catch {
      throw new ConfigError("USER_CONFIG is not valid JSON");
    }
  }
  const result = userConfigSchema.safeParse(input);
  if (!result.success) {
    throw new ConfigError(`USER_CONFIG is invalid: ${problemsOf(result.error)}`);
  }
  return result.data;
}

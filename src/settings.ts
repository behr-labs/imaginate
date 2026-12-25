// Everyday settings: the ones the assistant may change when the user asks.
// None of them can widen who signs in, which models may be called or how long
// a provider keeps data; those are in src/config/schema.ts.

import { z } from "zod";
import { SIZES } from "./models.ts";

const name = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9 -]{0,39}$/, "letters, digits, spaces and hyphens");

export const presetSchema = z.strictObject({
  look: z.string().trim().min(1).max(1000).describe("The look, in plain sentences."),
  model: z.string().max(40).optional().describe("The model that suits it, by its key."),
});
export type Preset = z.infer<typeof presetSchema>;

/** Deleting pictures by age is the one setting that destroys something, so it cannot be set very short. */
export const MIN_AUTO_DELETE_DAYS = 7;
export const MAX_SHARE_HOURS = 24 * 365;

const fields = {
  default_model: z.string().max(40),
  default_size: z.enum(SIZES),
  confirm_over_usd: z.number().min(0).max(100),
  always_ask: z.boolean(),
  share_hours: z.number().int().min(1).max(MAX_SHARE_HOURS),
  auto_delete_days: z.number().int().min(MIN_AUTO_DELETE_DAYS).max(3650).nullable(),
  model_notes: z.array(z.string().trim().min(1).max(200)).max(20),
};

export const DEFAULT_SETTINGS = {
  default_model: "nano-banana",
  default_size: "1K",
  confirm_over_usd: 0.25,
  always_ask: false,
  share_hours: 24,
  auto_delete_days: null,
  model_notes: [],
  presets: {},
} as const;

const settingsSchema = z.object({
  default_model: fields.default_model.catch(DEFAULT_SETTINGS.default_model),
  default_size: fields.default_size.catch(DEFAULT_SETTINGS.default_size),
  confirm_over_usd: fields.confirm_over_usd.catch(DEFAULT_SETTINGS.confirm_over_usd),
  always_ask: fields.always_ask.catch(DEFAULT_SETTINGS.always_ask),
  share_hours: fields.share_hours.catch(DEFAULT_SETTINGS.share_hours),
  // Anything unreadable means "keep everything".
  auto_delete_days: fields.auto_delete_days.catch(null),
  model_notes: fields.model_notes.catch([]),
  presets: z.record(name, presetSchema).catch({}),
});
export type Settings = z.infer<typeof settingsSchema>;

/** The tool's input: only what changes. A preset set to null is removed. */
export const settingsPatch = z.strictObject({
  default_model: fields.default_model
    .optional()
    .describe("Used when nothing about the job points elsewhere."),
  default_size: fields.default_size.optional(),
  confirm_over_usd: fields.confirm_over_usd
    .optional()
    .describe("Ask the user first when a picture is likely to cost more than this, in US dollars."),
  always_ask: fields.always_ask.optional().describe("Ask the user before every picture."),
  share_hours: fields.share_hours.optional().describe("How long a new share link lasts by default."),
  auto_delete_days: fields.auto_delete_days
    .optional()
    .describe(
      "Delete pictures this many days after they were made, except those in a reference set. null keeps them. Confirm with the user first: it applies to pictures that exist already.",
    ),
  model_notes: fields.model_notes
    .optional()
    .describe("The user's preferences about which model to use when. Replaces the whole list."),
  presets: z
    .record(name, presetSchema.nullable())
    .optional()
    .describe("Style presets to add or replace, by name. null removes one."),
});

export const MAX_PRESETS = 30;

export function readSettings(raw: string | null): Settings {
  let value: unknown = {};
  try {
    value = raw === null ? {} : JSON.parse(raw);
  } catch {
    // Unreadable settings read as the defaults.
  }
  return settingsSchema.parse(typeof value === "object" && value !== null ? value : {});
}

export function applyPatch(current: Settings, patch: z.infer<typeof settingsPatch>): Settings {
  const { presets, ...plain } = patch;
  const next: Settings = { ...current, presets: { ...current.presets } };
  Object.assign(next, Object.fromEntries(Object.entries(plain).filter(([, value]) => value !== undefined)));
  for (const [key, preset] of Object.entries(presets ?? {})) {
    if (preset === null) {
      delete next.presets[key];
    } else {
      next.presets[key] = preset;
    }
  }
  return next;
}

/** A neutral starting set. A user's own preset with the same name replaces one. */
export const BUILT_IN_PRESETS: Readonly<Record<string, Preset>> = {
  "clean business": {
    look: "Uncluttered and balanced, soft neutral light, whites and greys with one accent colour, sharp focus.",
    model: "nano-banana",
  },
  "editorial photo": {
    look: "Magazine photograph in natural light with deliberate shadows, shallow depth of field, fine film grain.",
    model: "nano-banana",
  },
  photorealistic: {
    look: "A real photograph taken with an 85mm lens, natural light, true skin and material texture.",
    model: "nano-banana",
  },
  cinematic: {
    look: "A widescreen film still: strong directional light, haze in the air, restrained colour grading.",
    model: "nano-banana",
  },
  "flat vector": {
    look: "Flat vector illustration, bold simple shapes, four to six solid colours, no gradients.",
    model: "nano-banana",
  },
  isometric: {
    look: "Isometric illustration at a thirty-degree angle, clean geometric forms, soft shadows.",
    model: "nano-banana",
  },
  minimal: {
    look: "One subject, plenty of empty space, two or three colours, clean lines.",
    model: "nano-banana",
  },
  watercolour: {
    look: "Loose watercolour on visible paper, wet edges, translucent washes, white space left unpainted.",
    model: "nano-banana-2",
  },
  "concept art": {
    look: "Painterly concept art with atmospheric depth, detailed at the focal point and loose at the edges.",
    model: "nano-banana-2",
  },
};

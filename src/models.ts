// The models this server may call, and what it knows about each.
//
// A model is called only through the one provider named here, with fallbacks
// off, so a picture never goes to a provider nobody chose. A model that is not
// in this table, or not in `allowed_models`, cannot be called.
//
// `good_for`, `weak_at` and the prices are guidance for the assistant. The
// real cost of each picture comes from OpenRouter and is shown afterwards.

import type { UserConfig } from "./config/schema.ts";

export const SIZES = ["1K", "2K", "4K"] as const;
export type Size = (typeof SIZES)[number];

export type Quality = "low" | "medium" | "high" | "xhigh" | "max";

export interface Model {
  /** OpenRouter's name for the model. */
  readonly id: string;
  /** The only OpenRouter endpoint that may serve it. */
  readonly provider: string;
  readonly name: string;
  readonly good_for: string;
  readonly weak_at: string;
  /** Empty when the model takes no size. */
  readonly sizes: readonly Size[];
  readonly ratios: readonly string[];
  readonly max_references: number;
  readonly transparent: boolean;
  /** Sent as it is, for a model that is asked for a quality instead of a size. */
  readonly quality?: Quality | undefined;
  /**
   * True when OpenRouter has no zero-retention endpoint for it. It is then left
   * out until the deployer names it in `allow_safety_retention`.
   */
  readonly keeps_for_safety?: boolean;
  /** Rough US dollars for one picture. `any` is for a model that takes no size. */
  readonly usd: Readonly<Partial<Record<Size | "any", number>>>;
}

const GOOGLE_RATIOS = [
  "1:1",
  "16:9",
  "9:16",
  "4:3",
  "3:4",
  "3:2",
  "2:3",
  "4:5",
  "5:4",
  "21:9",
  "4:1",
  "1:4",
  "8:1",
  "1:8",
] as const;

export const BUILT_IN_MODELS: Readonly<Record<string, Model>> = {
  "nano-banana": {
    id: "google/gemini-nano-banana-3",
    provider: "google-vertex/global",
    name: "Google Nano Banana 3",
    good_for: "photos, people, words inside the picture, diagrams, logos, business pictures, edits",
    weak_at: "strongly painterly styles; small lettering can blur at 1K",
    sizes: SIZES,
    ratios: GOOGLE_RATIOS,
    max_references: 14,
    transparent: true,
    usd: { "1K": 0.03, "2K": 0.05, "4K": 0.11 },
  },
  "nano-banana-2": {
    id: "google/gemini-nano-banana-2.1",
    provider: "google-vertex/global",
    name: "Google Nano Banana 2.1",
    good_for: "painting, illustration, concept art and other strongly stylised pictures",
    weak_at: "transparent backgrounds, which it cannot make; long passages of lettering",
    sizes: SIZES,
    ratios: GOOGLE_RATIOS,
    max_references: 14,
    transparent: false,
    usd: { "1K": 0.03, "2K": 0.05, "4K": 0.11 },
  },
  mai: {
    id: "microsoft/mai-image-2.7",
    provider: "azure",
    name: "Microsoft MAI-Image-2.7",
    good_for:
      "new pictures from a description, photos and illustration; a strong second try from another lab",
    weak_at: "size, which it does not let you choose; more than five reference pictures",
    sizes: [],
    ratios: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"],
    max_references: 5,
    transparent: true,
    usd: { any: 0.05 },
  },
  "gpt-image": {
    id: "openai/gpt-image-2.6-sunburst",
    provider: "openai",
    name: "OpenAI GPT Image 2.6 Sunburst",
    good_for:
      "the best result when quality matters most: demanding new pictures, exact edits, complicated briefs",
    weak_at: "size, which it does not let you choose, so not for 4K or large print; it costs more",
    sizes: [],
    ratios: [
      "1:1",
      "16:9",
      "9:16",
      "4:3",
      "3:4",
      "3:2",
      "2:3",
      "4:5",
      "5:4",
      "21:9",
      "2:1",
      "1:2",
      "3:1",
      "1:3",
    ],
    max_references: 14,
    transparent: true,
    quality: "high",
    keeps_for_safety: true,
    // OpenAI charges by the token and publishes no price for a picture. This is a guess, set above the default
    // limit for asking first; once a picture has been made here, the most one has cost is used instead.
    usd: { any: 0.3 },
  },
};

/** Whether a call to this model must ask for an endpoint that keeps nothing. */
export function zeroRetention(config: UserConfig, key: string): boolean {
  return config.require_zero_retention && !config.allow_safety_retention.includes(key);
}

/** The models this deployment allows, by the short key that callers use. */
export function allowedModels(config: UserConfig): ReadonlyMap<string, Model> {
  const known: Record<string, Model> = { ...BUILT_IN_MODELS, ...config.extra_models };
  const keys = config.allowed_models ?? Object.keys(known);
  const allowed = new Map<string, Model>();
  for (const key of keys) {
    const model = Object.hasOwn(known, key) ? known[key] : undefined;
    if (model !== undefined && !(model.keeps_for_safety === true && zeroRetention(config, key))) {
      allowed.set(key, model);
    }
  }
  return allowed;
}

export function estimate(model: Model, size: Size | null): number | null {
  return (size === null ? model.usd.any : model.usd[size]) ?? null;
}

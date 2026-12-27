// Bindings that Wrangler's generated types do not know about.

declare global {
  interface Env {
    /** Worker secrets, set with `wrangler secret put`. */
    OPENROUTER_API_KEY: string;
    /** A random value that signs the panel's ten-minute addresses. scripts/secrets.ts makes it. */
    LINK_KEY: string;
    /** JSON: the Access application and who may sign in. Without it nothing is served. */
    ACCESS_CONFIG?: string;
    /** Optional JSON settings. Missing or blank means all defaults. */
    USER_CONFIG?: string;
  }
}

export {};

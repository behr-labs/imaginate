// Uploads a checked JSON file as one Worker secret. Prints nothing but success
// or the validation error: the file's contents are never printed.

import { existsSync, readFileSync } from "node:fs";
import { ConfigError } from "../../src/config/schema.ts";
import { capture, fail, WRANGLER } from "./run.ts";

// Cloudflare limits one secret to 5 KiB (checked against the Workers limits
// documentation).
const MAX_SECRET_BYTES = 5 * 1024;

export interface ConfigUpload {
  /** The script's name, for its messages. */
  readonly script: string;
  readonly secret: string;
  readonly file: string;
  readonly example: string;
  /** The Worker's own parser. Throws a ConfigError on anything the Worker would refuse. */
  readonly parse: (raw: string) => unknown;
}

/** Returns the settings as they stand in the file. */
export function uploadConfig({ script, secret, file, example, parse }: ConfigUpload): unknown {
  if (!existsSync(file)) {
    fail(`${script}: ${file} does not exist. Copy ${example} and edit it.`);
  }
  const raw = readFileSync(file, "utf8");
  // The Worker takes a blank value as "all defaults"; a blank file is a mistake.
  if (raw.trim() === "") {
    fail(`${script}: ${file} is empty.`);
  }
  try {
    parse(raw);
  } catch (error) {
    if (error instanceof ConfigError) {
      fail(`${script}: ${error.message}`);
    }
    throw error;
  }

  // Upload the file's own settings, compacted. Defaults stay in the code, so a
  // later change to a default reaches deployments that did not override it.
  const settings: unknown = JSON.parse(raw);
  const compact = JSON.stringify(settings);
  const bytes = Buffer.byteLength(compact, "utf8");
  if (bytes > MAX_SECRET_BYTES) {
    fail(
      `${script}: the file is ${bytes} bytes once compacted; the limit for one secret is ${MAX_SECRET_BYTES}.`,
    );
  }
  if (capture([...WRANGLER, "secret", "put", secret], compact).status !== 0) {
    fail(`${script}: wrangler could not set ${secret}. Run \`wrangler login\` and deploy the Worker first.`);
  }
  console.log(`${script}: ${secret} is valid and has been set.`);
  return settings;
}

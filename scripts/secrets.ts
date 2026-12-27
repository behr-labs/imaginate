// Sets the Worker secrets. Prints only the name of a secret it sets.
//
// Usage: node scripts/secrets.ts [name]     (default: both)
//
// OPENROUTER_API_KEY: if secrets.json in the private folder maps the name to a
// reference of the form op://vault/item/field, the value is read with the
// 1Password CLI (`op read`) and piped straight into Wrangler. Otherwise
// Wrangler's own hidden prompt asks for it.
//
// LINK_KEY: always made here at random, so there is nothing to choose or keep
// and a reference to one is not read. It
// signs the panel's ten-minute addresses. A new one ends the addresses that
// are open now, and nothing else: share links and pictures are not signed.
//
// A value is never printed, logged or written to disk by this script.

import { randomBytes } from "node:crypto";
import { loadReferences, readReference } from "./lib/references.ts";
import { capture, fail, interactive, WRANGLER } from "./lib/run.ts";

function put(name: string, value: string): void {
  const result = capture([...WRANGLER, "secret", "put", name], value);
  if (result.status !== 0) {
    fail(`secrets: wrangler could not set ${name}. Run \`wrangler login\` and deploy the Worker first.`);
  }
  console.log(`secrets: ${name} has been set.`);
}

function provide(name: string): void {
  const reference = loadReferences()[name];
  if (reference !== undefined) {
    put(name, readReference(name, reference));
    return;
  }
  // No reference: let Wrangler ask, with its own hidden prompt, which does not say for what.
  console.log(`\nNow paste ${name}:`);
  if (interactive([...WRANGLER, "secret", "put", name]) !== 0) {
    fail(`secrets: wrangler could not set ${name}.`);
  }
}

const SECRETS: Readonly<Record<string, () => void>> = {
  OPENROUTER_API_KEY: () => provide("OPENROUTER_API_KEY"),
  LINK_KEY: () => put("LINK_KEY", randomBytes(32).toString("base64url")),
};

const asked = process.argv[2];
if (asked && !Object.hasOwn(SECRETS, asked)) {
  fail(`secrets: the names are ${Object.keys(SECRETS).join(" and ")}.`);
}
for (const [name, set] of Object.entries(SECRETS)) {
  if (!asked || asked === name) {
    set();
  }
}

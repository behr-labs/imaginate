// The decisions `just setup` makes, apart from the commands it runs. Pure, so
// they can be tested without a terminal, a network or a Cloudflare account.

import { parseAccessConfig } from "../../src/config/access.ts";
import { ConfigError } from "../../src/config/schema.ts";

/** The secrets a deployment cannot work without. scripts/access.ts sets the last, scripts/secrets.ts the others. */
export const REQUIRED_SECRETS = ["OPENROUTER_API_KEY", "LINK_KEY", "ACCESS_CONFIG"] as const;

export const MIN_NODE_MAJOR = 24;

/** True if `version` (process.versions.node, such as "24.3.0") is new enough to run the scripts. */
export function nodeIsNewEnough(version: string): boolean {
  const major = Number.parseInt(version.split(".")[0] ?? "", 10);
  return Number.isInteger(major) && major >= MIN_NODE_MAJOR;
}

/**
 * The names in the output of `wrangler secret list --format json`, or undefined
 * when the output is not that list. Only names are read: Cloudflare never
 * returns a secret's value.
 */
export function secretNames(output: string): readonly string[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) {
    return undefined;
  }
  const names: string[] = [];
  for (const entry of parsed as unknown[]) {
    if (typeof entry !== "object" || entry === null || !("name" in entry) || typeof entry.name !== "string") {
      return undefined;
    }
    names.push(entry.name);
  }
  return names;
}

/** The required secrets that `present` does not hold. An unreadable list counts as all of them missing. */
export function missingSecrets(present: readonly string[] | undefined): readonly string[] {
  if (present === undefined) {
    return [...REQUIRED_SECRETS];
  }
  return REQUIRED_SECRETS.filter((name) => !present.includes(name));
}

/** The addresses claude.ai comes back to after a sign-in. The only ones the Access application may allow. */
export const CLAUDE_REDIRECTS = [
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
] as const;

/** The paths Access must let through: a panel and the holder of a share link cannot sign in. See src/files.ts. */
export const PUBLIC_PATHS = ["/p/*", "/t/*", "/u/*", "/s/*"] as const;

/** The name a first person's pictures are filed under, unless they choose another. */
export const DEFAULT_OWNER = "me";

/**
 * The smallest access file that lets one person in, or undefined when the
 * Worker would refuse what was typed.
 */
export function firstAccessText(aud: string, email: string, owner: string): string | undefined {
  const access = {
    aud: aud.trim().toLowerCase(),
    accounts: [{ email: email.trim(), owner: owner.trim() || DEFAULT_OWNER }],
  };
  try {
    parseAccessConfig(JSON.stringify(access));
  } catch (error) {
    if (error instanceof ConfigError) {
      return undefined;
    }
    throw error;
  }
  return `${JSON.stringify(access, null, 2)}\n`;
}

/** A yes-or-no answer. Empty takes the default; anything unclear is undefined, so the question is asked again. */
export function readYesNo(typed: string, fallback: boolean): boolean | undefined {
  const text = typed.trim().toLowerCase();
  if (text === "") {
    return fallback;
  }
  if (text === "y" || text === "yes") {
    return true;
  }
  if (text === "n" || text === "no") {
    return false;
  }
  return undefined;
}

export interface DeployRecord {
  readonly commit: string;
  readonly workerUrl: string;
  readonly connectorUrl: string;
}

/** What scripts/deploy.ts wrote to deploy.json, or undefined if the text is not that. */
export function readDeployRecord(text: string): DeployRecord | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) {
    return undefined;
  }
  const { commit, worker_url: workerUrl, connector_url: connectorUrl } = parsed as Record<string, unknown>;
  if (typeof commit !== "string" || typeof workerUrl !== "string" || typeof connectorUrl !== "string") {
    return undefined;
  }
  if (commit === "" || !workerUrl.startsWith("https://") || !connectorUrl.startsWith("https://")) {
    return undefined;
  }
  return { commit, workerUrl, connectorUrl };
}

/** True if `record` is a deploy of `commit`, so the deploy step has nothing to do. */
export function alreadyDeployed(record: DeployRecord | undefined, commit: string): boolean {
  return record !== undefined && commit !== "" && record.commit === commit;
}

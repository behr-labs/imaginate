// A first deployment from start to finish, one question at a time.
//
// It runs the same scripts the numbered steps of INSTALL.md run by hand
// (deploy, secrets, access, config), in order, and stops to explain the two
// steps no script can do: making the Cloudflare Access application, and adding
// the connector in claude.ai. It holds no logic of its own about the deployment.
//
// Safe to run again: a step that is already done is skipped or asked about,
// never repeated blindly. So a run that stopped halfway is continued by
// running it again.
//
// It never sees a secret. The OpenRouter key is typed into Wrangler's hidden
// prompt by scripts/secrets.ts and goes straight to Cloudflare. The one file it
// writes is the access file in the private folder, and only when there is none:
// it holds the address you sign in with.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface, type Interface } from "node:readline/promises";
import { ACCESS_FILE, CONFIG_FILE, PRIVATE_DIR } from "./lib/private-files.ts";
import { capture, fail, interactive, outDir, WRANGLER } from "./lib/run.ts";
import {
  alreadyDeployed,
  CLAUDE_REDIRECTS,
  DEFAULT_OWNER,
  type DeployRecord,
  firstAccessText,
  MIN_NODE_MAJOR,
  missingSecrets,
  nodeIsNewEnough,
  PUBLIC_PATHS,
  readDeployRecord,
  readYesNo,
  secretNames,
} from "./lib/setup-plan.ts";

const STEPS = 6;
const began = Date.now();

function step(n: number, title: string): void {
  const elapsed = Math.round((Date.now() - began) / 1000);
  console.log("");
  console.log(`Step ${n} of ${STEPS}: ${title}  (${elapsed}s so far)`);
}

function node(script: string, args: readonly string[] = []): number {
  return interactive([process.execPath, script, ...args]);
}

async function ask(terminal: Interface, question: string): Promise<string> {
  return (await terminal.question(`${question} `)).trim();
}

async function confirm(terminal: Interface, question: string, fallback: boolean): Promise<boolean> {
  const hint = fallback ? "[Y/n]" : "[y/N]";
  for (;;) {
    const answer = readYesNo(await ask(terminal, `${question} ${hint}`), fallback);
    if (answer !== undefined) {
      return answer;
    }
  }
}

function signedIn(): boolean {
  const result = capture([...WRANGLER, "whoami"]);
  return result.status === 0 && !/not authenticated/i.test(result.stdout + result.stderr);
}

function deployRecord(): DeployRecord | undefined {
  const file = join(outDir(), "deploy.json");
  return existsSync(file) ? readDeployRecord(readFileSync(file, "utf8")) : undefined;
}

function headCommit(): string {
  const result = capture(["git", "rev-parse", "HEAD"]);
  return result.status === 0 ? result.stdout.trim() : "";
}

async function askForAccess(terminal: Interface): Promise<string> {
  for (;;) {
    const aud = await ask(terminal, "The application's audience tag (AUD), 64 characters:");
    const email = await ask(terminal, "The email address you sign in to Cloudflare with:");
    console.log(
      "Your pictures are filed under a short name, which must never change later. If this deployment",
    );
    console.log(
      "used to sign in through GitHub, type your numeric GitHub user ID, or your pictures won't show.",
    );
    const owner = await ask(terminal, `The name [${DEFAULT_OWNER}]:`);
    const text = firstAccessText(aud, email, owner);
    if (text !== undefined) {
      return text;
    }
    console.log(
      "One of those is not right: the tag is 64 characters of 0-9 and a-f, the address a whole one,",
    );
    console.log("and the name letters, digits, - and _ only. Try again.");
  }
}

if (!nodeIsNewEnough(process.versions.node)) {
  fail(`setup: this needs Node ${MIN_NODE_MAJOR} or later; this is Node ${process.versions.node}.`);
}
if (!process.stdin.isTTY || !process.stdout.isTTY) {
  fail("setup: run this in a terminal. It asks questions and cannot run unattended.");
}
// Every step reads and writes paths relative to the repository, wherever this was started from.
process.chdir(join(import.meta.dirname, ".."));
if (!existsSync("node_modules/wrangler")) {
  fail("setup: the dependencies are not installed. Run `npm ci` first, then this again.");
}

console.log("This sets up your own deployment of imaginate. It takes about fifteen minutes.");
console.log(
  "You need a Cloudflare account with R2 and Zero Trust switched on (the free plans are enough) and an",
  "OpenRouter API key with a credit limit.",
);
console.log(
  "Nothing you type here is written into this folder. Stop at any time with Ctrl-C and run it again later.",
);

const terminal = createInterface({ input: process.stdin, output: process.stdout });
// Each child step takes the terminal for itself, so the prompt is paused around it.
function run(action: () => number): number {
  terminal.pause();
  try {
    return action();
  } finally {
    terminal.resume();
  }
}

try {
  step(1, "sign in to Cloudflare");
  if (signedIn()) {
    console.log("Already signed in.");
  } else {
    console.log("A browser window opens. Sign in to Cloudflare and allow Wrangler.");
    if (run(() => interactive([...WRANGLER, "login"])) !== 0 || !signedIn()) {
      fail("setup: the Cloudflare sign-in did not finish. Run this again when you are ready.");
    }
  }

  step(2, "deploy the Worker");
  let deployed = deployRecord();
  if (alreadyDeployed(deployed, headCommit())) {
    console.log("This commit is already deployed.");
  } else {
    console.log("This takes about a minute.");
    if (run(() => node("scripts/deploy.ts")) !== 0) {
      fail("setup: the deploy failed. Fix what it reported above, then run this again.");
    }
    deployed = deployRecord();
  }
  if (deployed === undefined) {
    fail(
      "setup: the deploy left no record of its addresses. Run `node scripts/deploy.ts` and read its output.",
    );
  }

  const listed = capture([...WRANGLER, "secret", "list", "--format", "json"]);
  const missing = missingSecrets(listed.status === 0 ? secretNames(listed.stdout) : undefined);

  step(3, "put Cloudflare Access in front (by hand, in your browser)");
  if (
    missing.includes("ACCESS_CONFIG") ||
    !(await confirm(terminal, "An Access application is already set. Skip this step?", true))
  ) {
    console.log("This is how people sign in to your deployment. Until it is done, a new one lets nobody in.");
    console.log('INSTALL.md, "Put Cloudflare Access in front", lists every setting. In short, at');
    console.log("  https://one.dash.cloudflare.com  >  Access controls  >  Applications");
    console.log("make a self-hosted application:");
    console.log(`  Public hostname:   ${new URL(deployed.workerUrl).hostname}  (and the Worker itself)`);
    console.log(
      "  Policy:            Allow, your own email address only. Never everyone, never a whole domain.",
    );
    console.log("  Sign-in method:    one only, such as Cloudflare. Switch the emailed code off.");
    console.log(
      "  Managed OAuth:     on, localhost and loopback clients off, and only these redirect addresses:",
    );
    for (const redirect of CLAUDE_REDIRECTS) {
      console.log(`                       ${redirect}`);
    }
    console.log("Save it, open it again, and under Destinations > Manage public paths add exactly:");
    console.log(`  ${PUBLIC_PATHS.join("   ")}`);
    console.log("Keep the page open: step 5 asks for the application's audience tag.");
    await ask(terminal, "Press Enter when the application exists.");
  } else {
    console.log("Skipped.");
  }

  step(4, "store the secrets in Cloudflare");
  const needsSecrets =
    missing.some((name) => name !== "ACCESS_CONFIG") ||
    (await confirm(terminal, "The secrets are already set. Set them again?", false));
  if (needsSecrets) {
    console.log(
      "Paste your OpenRouter key when asked, from https://openrouter.ai/keys (set a monthly credit",
    );
    console.log("limit on it). Nothing shows as you type, and nothing is saved on this computer.");
    console.log("The other secret, LINK_KEY, is made for you.");
    if (run(() => node("scripts/secrets.ts")) !== 0) {
      fail("setup: a secret was not stored. Run this again; finished steps are skipped.");
    }
  } else {
    console.log("Skipped.");
  }

  step(5, "say who may sign in");
  if (existsSync(ACCESS_FILE)) {
    console.log(`Using your access file, ${ACCESS_FILE}.`);
  } else {
    console.log("Only the addresses you list can use your deployment. Start with your own.");
    const text = await askForAccess(terminal);
    mkdirSync(PRIVATE_DIR, { recursive: true, mode: 0o700 });
    // "wx": never writes over a file that appeared since the check above.
    writeFileSync(ACCESS_FILE, text, { mode: 0o600, flag: "wx" });
    console.log(`Wrote ${ACCESS_FILE}.`);
  }
  if (run(() => node("scripts/access.ts", [ACCESS_FILE])) !== 0) {
    fail(`setup: the access file was not accepted. Correct ${ACCESS_FILE}, then run this again.`);
  }
  // Optional: models, retention and limits. Without it every default holds.
  if (existsSync(CONFIG_FILE) && run(() => node("scripts/config.ts", [CONFIG_FILE])) !== 0) {
    fail(`setup: the settings were not accepted. Correct ${CONFIG_FILE}, then run this again.`);
  }

  step(6, "add the connector in claude.ai (by hand, in your browser)");
  console.log("In claude.ai: Settings > Connectors > Add custom connector, then fill in:");
  console.log(`  URL:                         ${deployed.connectorUrl}`);
  console.log("  OAuth client ID and secret:  leave both empty");
  console.log("Connect, sign in with Cloudflare when asked, and open a new chat. The tools are there.");
  console.log("");
  console.log("Done. Optional next steps:");
  console.log(
    "  node scripts/skill.ts   builds the skill that tells Claude how to brief and check a picture",
  );
  console.log("  config.example.json     models and limits, uploaded with node scripts/config.ts");
  console.log("To update later: git pull, npm ci, node scripts/deploy.ts.");
} finally {
  terminal.close();
}

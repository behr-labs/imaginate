// Validates a settings file against the schema and uploads it as the
// USER_CONFIG Worker secret: models, retention and limits. Who may sign in is
// in another file: scripts/access.ts.
//
// Usage: node scripts/config.ts [file]     (default: config.json in the private folder)

import { parseUserConfig } from "../src/config/schema.ts";
import { CONFIG_FILE } from "./lib/private-files.ts";
import { uploadConfig } from "./lib/upload-config.ts";

const settings = uploadConfig({
  script: "config",
  secret: "USER_CONFIG",
  file: process.argv[2] || CONFIG_FILE,
  example: "config.example.json",
  parse: parseUserConfig,
});
if (typeof settings === "object" && settings !== null && "allowed_github_ids" in settings) {
  console.log(
    "config: allowed_github_ids serves the older GitHub sign-in only. scripts/access.ts sets who may sign in.",
  );
}

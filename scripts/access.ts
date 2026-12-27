// Validates an access file against the schema and uploads it as the
// ACCESS_CONFIG Worker secret: the Cloudflare Access application in front of
// this Worker, and who may use it.
//
// Usage: node scripts/access.ts [file]     (default: access.json in the private folder)

import { parseAccessConfig } from "../src/config/access.ts";
import { ACCESS_FILE } from "./lib/private-files.ts";
import { uploadConfig } from "./lib/upload-config.ts";

uploadConfig({
  script: "access",
  secret: "ACCESS_CONFIG",
  file: process.argv[2] || ACCESS_FILE,
  example: "access.example.json",
  parse: parseAccessConfig,
});

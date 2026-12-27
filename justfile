# Thin recipes. The logic lives in scripts/. Every recipe has a plain-command
# equivalent in INSTALL.md for people who do not use just.
#
# check, dev and upgrade, the shell, `wrangler` and WRANGLER_SEND_METRICS=false
# come from worker.just, which is template-owned. The recipes below are this
# repo's own. deploy replaces the kind's: this one also applies D1 migrations
# and prints how to connect.

set allow-duplicate-recipes

import 'worker.just'

# List the recipes.
default:
    @just --list

# Scan tracked files, ref names and the full history for private terms.
check-neutral:
    node scripts/check-neutral.ts --all

# Regenerate worker-configuration.d.ts after changing wrangler.jsonc.
types:
    {{ wrangler }} types --include-runtime=false --strict-vars=false

# Sign in to Cloudflare in the browser.
login:
    {{ wrangler }} login

# A first deployment from start to finish, one question at a time. Safe to run again.
setup:
    node scripts/setup.ts

# Deploy the committed code on main. Refuses a dirty tree or another branch.
deploy:
    node scripts/deploy.ts

# Set the Worker secrets, or the one you name. Prints no value.
secrets name="":
    node scripts/secrets.ts {{ quote(name) }}

# Validate an access file and upload it as the ACCESS_CONFIG secret: who may sign in.
access file="":
    node scripts/access.ts {{ quote(file) }}

# Create an OAuth client for the older GitHub sign-in, print its client ID and save it. The next
# version removes this. With an existing ID, save that one and make no client.
client app="claude" id="":
    node scripts/client.ts {{ quote(app) }} {{ quote(id) }}

# Validate a config file and upload it as the USER_CONFIG secret.
config file="":
    node scripts/config.ts {{ quote(file) }}

# Build the skill zip for claude.ai and print how to upload it. Skill only, never the connector.
skill:
    node scripts/skill.ts

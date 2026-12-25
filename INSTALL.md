# Installing your own deployment

This walks through a first deployment. Every step that uses
[just](https://just.systems) also shows the plain command it runs, so `just`
is optional.

## Quick start

For someone deploying their own copy. You need no password manager and no
`just`. Have everything under "What you need" first. The whole thing
takes about fifteen minutes.

```
npm ci
git switch main
node scripts/setup.ts
```

`node scripts/setup.ts` (`just setup`) walks through every step below in
order, one question at a time: it signs in to Cloudflare, deploys, tells you
exactly what to type into GitHub to create the sign-in app, asks for the three
secret values with a hidden prompt, looks up your numeric GitHub user ID from
your login, uploads your settings, and prints what to enter in claude.ai. It
runs the same scripts as the numbered sections, so nothing it does is hidden.

It is safe to run again. A step that is already done is skipped, so a run
that stopped halfway continues where it stopped. To start again from scratch
(for example after deleting the Worker in Cloudflare), first move
`~/.cache/imaginate/deploy.json` and `~/.config/imaginate/clients.json`
to the Trash: the run takes them as the record of what is already done.

It runs on macOS and Linux. On Windows, use WSL; that is untested.

Nothing you type is written into the repository. The secret values go
straight to Cloudflare and are stored nowhere on your computer. Your settings
live in `~/.config/imaginate/`.

The one request the script makes itself is to GitHub's public API, to look up
the ID of the login you type. Type the numeric ID instead and it makes none.

### The same steps by hand

Each line is explained in the numbered section named beside it. Find your
numeric GitHub user ID first: open `https://api.github.com/users/<your-login>`
in a browser and read the `id` field.

```
npm ci                                        # 1. install
npx --no-install wrangler login               # 2. sign in to Cloudflare
node scripts/deploy.ts                        # 3. deploy; prints your addresses
```

Create the GitHub OAuth app with the three values the deploy printed (section
4), then:

```
node scripts/secrets.ts                       # 5. asks for three values, typed hidden
mkdir -p -m 700 ~/.config/imaginate
cp config.example.json ~/.config/imaginate/config.json
chmod 600 ~/.config/imaginate/config.json
```

Edit that file: replace the placeholder `0` in `allowed_github_ids` with your
numeric GitHub ID (the Worker refuses the file until you do), and
delete any setting you do not want to change. Then:

```
node scripts/config.ts                        # 6. upload your settings
node scripts/client.ts                        # 7. prints a client ID for claude.ai
```

Add the connector in claude.ai with that client ID (section 7). Optionally
run `node scripts/skill.ts` (section 9).

## What you need

- A Cloudflare account. The free plan is enough. The Worker is served from your account's `workers.dev` address.
- **R2 switched on in that account**, once: in the Cloudflare dashboard, open R2 and complete the checkout. It asks for a payment method even though the first 10 GB are free each month. Without it the deploy fails.
- An [OpenRouter](https://openrouter.ai) API key used only for this project, **with a monthly credit limit**: that limit is the one thing that caps what this server can spend. In the OpenRouter account, switch off prompt logging and training use, and require zero data retention if you want that rule to hold whatever this server sends.
- A GitHub account, to create an OAuth app and to sign in.
- Node 24 and npm 11.10 or later. An older Node, before 22.6, stops `just setup` with a syntax error before it can say which version it needs.
- Optional: `just`; the 1Password CLI (`op`), if you keep secrets there; `prek` and `gitleaks`, if you plan to commit changes. Use prek, not `pre-commit`: the private-terms hooks are in `scripts/.pre-commit-config.yaml`, which only prek runs.

## 1. Install dependencies

```
npm ci
```

Wrangler, Cloudflare's command-line tool, is installed locally by this step
and pinned by the lockfile. Always call it as `npx --no-install wrangler`, so
that you run the pinned copy and never a fresh download.

## 2. Sign in to Cloudflare

```
just login
```

Plain command: `npx --no-install wrangler login`

## 3. Deploy

```
just deploy
```

Plain command: `node scripts/deploy.ts`

The script refuses to run unless you are on `main` with no uncommitted
changes, so what is deployed is exactly committed code. It prints the Worker
URL, what the connector dialog in claude.ai asks for (step 7) and the three
values for the next step, and writes the addresses to `deploy.json` in the
output directory (`~/.cache/imaginate` by default; set
`IMAGINATE_OUT_DIR` to change it).

Every deploy prints all of this, a later one too, so the instructions are
always in one place. That does not mean they need doing again: a connector
that is already added needs nothing after a deploy. The connector lines carry
the client ID once `just client` has saved one on this computer (step 7);
until then they say how to get one. A deploy never makes a client.

The default output directory is created for your account alone, and a script
stops instead of writing to it if it is a link, belongs to another account or
can be written to by others. A folder you name in `IMAGINATE_OUT_DIR` is used
as it is, without that check: name one that no other account can write to, in
a place where no other account can write to the folders above it either.

Check the deployment:

```
curl https://<your-worker-address>/health
```

It returns the name, version and commit, and nothing else.

## 4. Create a GitHub OAuth app

In GitHub, go to Settings, then Developer settings, then OAuth Apps, and
create a new app with the application name, homepage URL and authorization
callback URL that the deploy step printed. Leave wildcard matching and device
flow off. Generate a client secret. Keep the client ID and the client secret
for the next step.

## 5. Set the secrets

```
just secrets
```

Plain command: `node scripts/secrets.ts`

This sets `OPENROUTER_API_KEY`, `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`.
For each one it asks with Wrangler's hidden prompt.

If you use 1Password, you can skip the prompts. Create
`~/.config/imaginate/secrets.json` (outside the repo, so it is never tracked;
`$XDG_CONFIG_HOME/imaginate` if you set that variable) mapping each name to a secret
reference:

```json
{
  "OPENROUTER_API_KEY": "op://<vault>/<item>/<field>",
  "GITHUB_CLIENT_ID": "op://<vault>/<item>/<field>",
  "GITHUB_CLIENT_SECRET": "op://<vault>/<item>/<field>"
}
```

The script reads each value with `op read` and pipes it straight to Wrangler.
It never prints or stores a value.

To have `op` run as a 1Password service account instead of through the desktop
app, store the service account's token in a macOS Keychain item named
`1pass-service-account`:

```
security add-generic-password -s 1pass-service-account -a 1pass-service-account -w
```

Leave `-w` last so that it prompts for the token. The scripts pass the token to
`op` for each read and turn the desktop app off for it. Without that item, `op`
runs as it is set up on your machine. To use another item name, set
`OP_TOKEN_KEYCHAIN_SERVICE`; if the item it names is missing or empty, the read
fails rather than falling back to the app.

To set a secret entirely by hand: `npx --no-install wrangler secret put <NAME>`

## 6. Set your configuration

Copy `config.example.json` to `~/.config/imaginate/config.json` and edit it. At minimum,
put your numeric GitHub user ID in `allowed_github_ids`; until you do, the
Worker refuses every sign-in. The README has a table of every setting.

```
just config
```

Plain command: `node scripts/config.ts ~/.config/imaginate/config.json`

The script validates the file against the schema and uploads it as the
`USER_CONFIG` secret. It prints success or the validation error, and never the
file's contents. To use another file: `just config path/to/file.json`.

## 7. Connect it

First create the client that claude.ai will sign in as:

```
just client
```

Plain command: `node scripts/client.ts`

It prints a client ID. The server has no registration endpoint, so an app can
sign in only as a client created this way. The client ID is not a secret, and
the client has no secret. Running the command again makes another client; the
earlier ones keep working.

It also saves the ID in `clients.json` in the private folder
(`~/.config/imaginate`), and from then on `just deploy` prints it beside
the connector URL. The file is a convenience, not the record: the sign-in
store is. A deploy prints the saved ID as it is and does not look it up, so
if you delete a client in the dashboard, save another one. To save the ID of a client you already have, made before IDs were
saved or on another computer, give it after the app's name:

```
just client claude <client ID>
```

Plain command: `node scripts/client.ts claude <client ID>`

That makes no client. It checks that the sign-in store has that client and
that it was made for that app, and saves the ID.

Then add the connector URL from step 3 as a custom connector in claude.ai
(Settings → Connectors → Add custom connector). Enter it exactly as printed,
ending in `/mcp`. In the dialog:

- Authentication: **Sign in now**.
- OAuth client: **your own OAuth client** (the dialog may word this differently). Enter the client ID and leave the client secret empty. Automatic registration and Claude's own client do not work with this server.
- Request headers: none. Leave Advanced as it is.

To use the server from Claude Code as well, create a second client with
`just client claude-code` (plain: `node scripts/client.ts claude-code`) and
follow what it prints.

You will then see this server's consent page, then GitHub's sign-in. Turn the
connector on in the chats where you want it. The README recommends which tools
to leave on approval.

The connector is what gives Claude the tools. The skill in step 9 is a
separate upload, and neither one installs, removes or repairs the other.

The first deploy creates what the server needs in your Cloudflare account: a KV
namespace for sign-in state (`imaginate-oauth-kv`), a D1 database for the index
(`imaginate-index`), a private R2 bucket for the pictures
(`imaginate-pictures`) and the Durable Object class that makes them
(`PictureJob`). It then applies the database migrations in `migrations/`. No
resource ID is ever written to `wrangler.jsonc`.

Leave the bucket private: do not give it a public address or a custom domain.

To apply migrations by hand:
`npx --no-install wrangler d1 migrations apply imaginate-index --remote`

## 8. Make the first picture

Open a new chat, turn the connector on and ask for a picture. Then, once:

- check that the panel shows it and that **Save** works on each device you use;
- open OpenRouter's Activity page and check that the call went to the provider
  the README names for that model. The server cannot check this itself.

If every picture fails with "no endpoint", see Troubleshooting.

## 9. Upload the skill (optional)

`skill/SKILL.md` teaches Claude how to brief, write and check a picture. The
server already tells it the essentials, so the skill is a refinement. It gives
Claude no tools: those come only from the connector in step 7.

```
just skill
```

Plain command: `node scripts/skill.ts`

This builds `imaginate-skill.zip` in the output directory and prints its
path and the steps: in claude.ai's Skills settings, delete the old
imaginate skill if it is listed, then upload the zip.

## What to redo after a change

claude.ai holds two separate things: the **connector** (the server's address,
which gives the tools) and the **skill** (instructions only). Redo only what
the change touched.

| What changed                                                 | What to do                                              |
| ------------------------------------------------------------ | ------------------------------------------------------- |
| Server code under `src/`                                     | `just deploy`. Nothing in claude.ai.                    |
| `skill/SKILL.md`                                             | `just skill`, then upload the zip. Leave the connector. |
| Configuration or secrets                                     | `just config` or `just secrets`. Nothing in claude.ai.  |
| Scripts, tests or docs only                                  | Nothing.                                                |
| The Worker's URL, or the connector is missing from claude.ai | Add the connector again (step 7). Leave the skill.      |
| Sign-in fails, or the GitHub OAuth app or allowlist changed  | Disconnect and reconnect the connector in claude.ai.    |
| The connector was added with automatic registration          | `just client`, then add the connector again (step 7).   |

If a chat says the skill loaded but the tools are missing, the connector is
missing or off for that chat. Re-uploading the skill does not fix that.
`CHANGELOG.md` says under each change whether the skill needs uploading again.

## Other recipes

| Recipe               | Plain command                                                                                    | Purpose                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| `just setup`         | `node scripts/setup.ts`                                                                          | A first deployment, step by step (see Quick start)       |
| `just check`         | `npx --no-install biome check . && npx --no-install tsc --noEmit && npx --no-install vitest run` | Lint, type-check, unit tests                             |
| `just dev`           | `npx --no-install wrangler dev`                                                                  | Run the Worker locally                                   |
| `just types`         | `npx --no-install wrangler types --include-runtime=false --strict-vars=false`                    | Regenerate binding types after changing `wrangler.jsonc` |
| `just upgrade`       | `npm update && npm audit --audit-level=high`                                                     | Refresh the lockfile within the release-age cooldown     |
| `just check-neutral` | `node scripts/check-neutral.ts --all`                                                            | Scan for private terms (see below)                       |

For local development, put local secret values in `.dev.vars`, which is
gitignored.

## If you plan to commit changes

Install the commit hooks once per clone:

```
prek install
prek install --hook-type pre-push
```

They run gitleaks on staged changes, a private-terms scan, file hygiene checks
and Biome. The private-terms scan reads `~/.config/imaginate/terms.txt`, one term per
line, and blocks a commit whose files, paths or message contain one. Terms of
three characters or fewer match as whole words; longer terms match anywhere.
Without that file the scan passes, so it is entirely optional.

The second command adds the scan that runs before a push. It reads the commits
no remote has yet, as git stored them, and is the one that counts. The scan of
the message at commit time is an early warning with one gap: when a message
is written in the editor and `--cleanup` is given on the command line, git
keeps lines that start with `#` and the hook cannot tell, so a term on such a
line is caught only before the push. Nothing on your computer sees text
written on GitHub itself: an issue, a pull request, or the message of a merge
made there. Read those before you post them.

## Troubleshooting

### A picture failed

The panel and Claude show a fixed sentence written by the server, never a
provider's own words.

| It says                       | What to do                                                                                                              |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| The model refused the request | The provider's rules stopped it, or a limit on the key did. Reword it, or try another model.                            |
| No endpoint fits the rules    | The model was withdrawn, or no longer meets the retention rule. Check the account settings below, or use another model. |
| The key or its credit         | Check the key and its limit at OpenRouter; set a new one with `just secrets`.                                           |
| The picture was lost          | The platform stopped the job. It may have been charged, so it is not repeated by itself. Ask again.                     |
| It took too long              | Ask again, or raise `timeout_s`.                                                                                        |

`src/errors.ts` has the full list.

### Every picture fails with "no endpoint"

An account setting at OpenRouter can block every call, whatever this server
sends. If your account requires zero data retention and forbids "safety
retention", Google's models may have no endpoint left. A guardrail that limits
providers or regions does the same. If only `gpt-image` fails, see
[Allowing GPT Image](#allowing-gpt-image).

### Claude says there is no small copy

A 4K picture is too large for Cloudflare's image service. The panel makes the
small copy when it shows the picture: open the chat that has the panel, or ask
Claude to show the picture again.

### New tools do not show in an open chat

A chat reads the connector's tool list when it starts. Open a new chat. If the tools are still missing,
turn the connector off and on again for that chat, or disconnect and reconnect it in claude.ai's
connector settings. Re-uploading the skill does not help: it carries no tools.

## Running a deployment

### Updating

There is no install step for a Worker: `just install` does not exist here (just answers that the
justfile has no such recipe). `npm ci` installs the dependencies, and `just deploy` is what puts a new
version into use. An update has three parts, each done only if the update touched it.

**1. Find out what is deployed.**

```
curl https://<your-worker-address>/health
```

The `commit` field is the commit that is running. Keep it for step 3.

**2. Deploy the server.**

```
git switch main
git pull --ff-only
npm ci
just check
just deploy
```

Plain commands: the same, with `node scripts/deploy.ts` for `just deploy`. If wrangler says you are not
signed in, run `just login` (plain: `npx --no-install wrangler login`) and deploy again. `just deploy`
applies any new migrations and needs no secret on the command line; secrets and configuration stay in
Cloudflare and carry over. Run `curl .../health` again: `commit` should now be the tip of `main`.

**3. Redo in claude.ai only what changed.** With the commit from step 1:

```
git log --oneline <commit>..main -- skill/SKILL.md
```

If that prints anything, the skill changed: `just skill`, then in claude.ai's Skills settings delete the
old imaginate skill and upload the new zip. The Claude desktop and mobile apps use the same account,
so one upload covers them. If it prints nothing, leave the skill.

The connector needs adding again only in the cases in "What to redo after a change". Open a new chat after
an update that changed the tools, since a chat reads the tool list when it starts.

### Rotating a secret

Make the new value at its source, set it with `just secrets` (or
`npx --no-install wrangler secret put <NAME>`), check that a call works, then revoke the old value.

| Secret                 | Where it comes from                                  | Effect on signed-in sessions                                                                                |
| ---------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `OPENROUTER_API_KEY`   | OpenRouter, Keys                                     | None. Pictures fail between revoking the old key and setting the new one.                                   |
| `GITHUB_CLIENT_SECRET` | The GitHub OAuth app, "Generate a new client secret" | None. The panel's ten-minute addresses are signed with a key derived from it, so open panels need a reload. |
| `GITHUB_CLIENT_ID`     | A new GitHub OAuth app                               | None for existing sessions; new sign-ins go through the new app. Delete the old app afterwards.             |
| `USER_CONFIG`          | Your configuration file (`just config`)              | Not a credential. A change to `allowed_github_ids` applies from the next request.                           |

Sessions are tokens the Worker issues itself and keeps in its KV namespace; none of the secrets above
signs them. Share links do not depend on any of them either.

### Removing someone's access

Take their numeric GitHub ID out of `allowed_github_ids` and run `just config`. The allowlist is
checked on every request and on every token refresh, so their next call is refused with `forbidden`
and their session cannot be renewed. Their share links stop working too. Their
pictures stay in the bucket, under their numeric ID, until you delete them.

### Tearing a deployment down

1. Remove the connector in claude.ai, and the skill if you uploaded it.
2. Delete the Worker: `npx --no-install wrangler delete`.
3. Delete the KV namespace: find its ID with `npx --no-install wrangler kv namespace list`, then
   `npx --no-install wrangler kv namespace delete --namespace-id <id>`.
4. Empty and delete the bucket in the dashboard, under R2 (`imaginate-pictures`). **This deletes every picture.** Save what you want to keep first.
5. Delete the index: `npx --no-install wrangler d1 delete imaginate-index`.
6. Delete the GitHub OAuth app (GitHub, Settings, Developer settings, OAuth Apps).
7. Revoke the OpenRouter key.
8. Move `~/.config/imaginate/` to the Bin if you no longer need your configuration.

### Cost

The panel shows what each picture cost, and `picture_guide` gives the averages
of the last 90 days. Cloudflare's free allowances (10 GB in R2, 100,000 requests
a day, 5,000 image transformations a month) are far more than one person uses.

## Allowing GPT Image

OpenRouter has no zero-retention endpoint for OpenAI's picture models, so
`gpt-image` stays off until you accept that OpenAI may keep prompts and
pictures for its own safety checks. Every other rule still holds for it: one
provider, no fallback, data collection refused.

1. Add this to your configuration file, and run `just config`:

   ```json
   "allow_safety_retention": ["gpt-image"]
   ```

   If you list `allowed_models`, add `gpt-image` there too.
2. If your OpenRouter account requires zero data retention for OpenAI, switch
   that off for OpenAI in its privacy settings. It applies to everything that
   uses the account, not only this server.

The same setting makes an exception for a model of your own.

## Adding a model

Put it under `extra_models` in your configuration file, and in
`allowed_models` if you list them:

```json
"extra_models": {
  "my-model": {
    "id": "vendor/model-name",
    "provider": "provider-tag",
    "name": "What people see",
    "good_for": "what Claude should choose it for",
    "weak_at": "what it is bad at",
    "sizes": ["1K", "2K"],
    "ratios": ["1:1", "16:9"],
    "max_references": 4,
    "transparent": false,
    "usd": { "1K": 0.04, "2K": 0.08 }
  }
}
```

`id` and `provider` are OpenRouter's names, from the model's page there. The
provider is pinned: if it stops serving the model, calls fail and nothing goes
elsewhere. Check that it meets your retention rule first. Leave `sizes` empty
for a model that takes no size, and give its price as `"any"`. A model that
takes a quality instead can have `"quality": "high"`.

## Local development

Copy `.dev.vars.example` to `.dev.vars` (gitignored) and put local values in it. `just dev` runs the
Worker with `wrangler dev`, which uses local KV, D1 and R2 stores, not the deployed ones; apply the
migrations to the local database first with
`npx --no-install wrangler d1 migrations apply imaginate-index --local`.

With the placeholder values from `.dev.vars.example` (no real key, no OAuth app), `just dev` starts and
these answer as they do when deployed: `GET /health` returns the name, version and `"commit":"dev"`;
`/.well-known/oauth-authorization-server` advertises `iss` and no registration endpoint; `POST /mcp`
without a token returns 401; `/authorize` with an unknown client returns 400. Wrangler prints a warning
that CIMD is disabled. That is expected: this server does not use CIMD.

A sign-in needs a GitHub OAuth app whose callback URL is the local address, and a model call needs a
real OpenRouter key and is billed; neither has been tried locally. `just check` covers the rest without
any of that: its tests run in the Workers runtime with no network.

To keep the local stores out of the repo folder, add `--persist-to <folder>` to both the migrations
command and `wrangler dev`.

The optional tools: [just](https://just.systems) (`brew install just`), and for commit hooks
[prek](https://prek.j178.dev) and [gitleaks](https://github.com/gitleaks/gitleaks) (`brew install prek
gitleaks`). Every recipe also shows the plain command it runs.

## Telemetry and logging

The recipes and scripts set `WRANGLER_SEND_METRICS=false`, which turns off
Wrangler's usage telemetry. `wrangler.jsonc` keeps Workers observability and
log push off; leave them off, because the Worker handles chat content.

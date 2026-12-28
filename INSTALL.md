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
what to set in Cloudflare Access, asks for your OpenRouter key with a hidden
prompt, asks who may sign in, uploads that, and prints what to enter in
claude.ai. It runs the same scripts as the numbered sections, so nothing it
does is hidden.

It is safe to run again. A step that is already done is skipped, so a run
that stopped halfway continues where it stopped. To start again from scratch
(for example after deleting the Worker in Cloudflare), first move
`~/.cache/imaginate/deploy.json` to the Trash: the run takes it as the record
of what is already deployed.

It runs on macOS and Linux. On Windows, use WSL; that is untested.

Nothing you type is written into the repository. The secret values go
straight to Cloudflare and are stored nowhere on your computer. Your settings
live in `~/.config/imaginate/`.

### The same steps by hand

Each line is explained in the numbered section named beside it.

```
npm ci                                        # 1. install
npx --no-install wrangler login               # 2. sign in to Cloudflare
node scripts/deploy.ts                        # 3. deploy; prints your addresses
```

Make the Cloudflare Access application (section 4), then:

```
node scripts/secrets.ts                       # 5. asks for your OpenRouter key, typed hidden
mkdir -p -m 700 ~/.config/imaginate
cp access.example.json ~/.config/imaginate/access.json
chmod 600 ~/.config/imaginate/access.json
```

Edit that file: put in the application's audience tag and your email address
(the Worker refuses the file until the tag is real). Then:

```
node scripts/access.ts                        # 6. say who may sign in
```

Add the connector in claude.ai (section 7). Optionally run
`node scripts/skill.ts` (section 9).

## What you need

- A Cloudflare account. The free plan is enough. The Worker is served from your account's `workers.dev` address, or from a name under a domain of your own (step 3).
- **R2 switched on in that account**, once: in the Cloudflare dashboard, open R2 and complete the checkout. It asks for a payment method even though the first 10 GB are free each month. Without it the deploy fails.
- An [OpenRouter](https://openrouter.ai) API key used only for this project, **with a monthly credit limit**: that limit is the one thing that caps what this server can spend. In the OpenRouter account, switch off prompt logging and training use, and require zero data retention if you want that rule to hold whatever this server sends.
- **Cloudflare Zero Trust switched on in that account**, once: open Zero Trust in the dashboard and choose a team name. The free plan covers up to 50 people. Access, its sign-in, is part of it.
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
URL, what the connector dialog in claude.ai asks for (step 7) and any secret
still to be set, and writes the addresses to `deploy.json` in the
output directory (`~/.cache/imaginate` by default; set
`IMAGINATE_OUT_DIR` to change it).

Every deploy prints all of this, a later one too, so the instructions are
always in one place. That does not mean they need doing again: a connector
that is already added needs nothing after a deploy.

The default output directory is created for your account alone, and a script
stops instead of writing to it if it is a link, belongs to another account or
can be written to by others. A folder you name in `IMAGINATE_OUT_DIR` is used
as it is, without that check: name one that no other account can write to, in
a place where no other account can write to the folders above it either.

Until steps 4 to 6 are done, the Worker answers every request with
`server_misconfigured`. That is on purpose: with no list of who may sign in, it
serves nobody.

### An address of your own (optional)

With a domain in the same Cloudflare account, the Worker can have a name under
it. Put the name in a private file before you deploy:

```
mkdir -p -m 700 ~/.config/imaginate
cp address.example.json ~/.config/imaginate/address.json
```

Edit the file, then run `just deploy`. Cloudflare makes the DNS record and the
certificate. From then on the Worker answers at that name alone: the deploy
switches its `workers.dev` address off. A deploy from a computer without the
file switches `workers.dev` on again and leaves your own name as it is, so copy
the file to every computer you deploy from. Each deploy starts by saying which
address it uses.

To move a deployment that is already in use, keep both addresses on until every
app has moved. Before you deploy with the file:

1. In the Cloudflare dashboard, open the Worker's settings and add the name as a
   custom domain.
2. In the Access application, add the name as a second public hostname with the
   same four public paths (step 4).
3. In claude.ai, add the connector again with the new address and remove the old
   one.

Then create the file, deploy, and take the old hostname out of the Access
application.

Pictures, settings and share tokens are kept, but a share link or a picture
address that was given out before names the old address and stops working with it.

## 4. Put Cloudflare Access in front

Access signs people in before a request reaches the Worker. In the Cloudflare
dashboard, open Zero Trust, then Access controls, then Applications, and add a
**self-hosted** application with these settings. Cloudflare renames things now
and then; the meaning is what counts.

| Setting                        | Value                                                                                                                                                                                                 |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Destinations                   | Two: this Worker (production and preview URLs), so that every address it has is covered, and the hostname the deploy printed as a public hostname, with no path                                       |
| Rule                           | One, Allow: your own email address. **Never "everyone", and never a whole domain**                                                                                                                    |
| Sign-in method                 | One only, and one that proves who owns an address: the server goes by the address it reports. The Cloudflare one, limited to members of your account, needs nothing else. Switch the emailed code off |
| Managed OAuth                  | On. Clients may register themselves, with Claude's two redirect addresses and no others: `https://claude.ai/api/mcp/auth_callback` and `https://claude.com/api/mcp/auth_callback`                     |
| Localhost and loopback clients | Off                                                                                                                                                                                                   |
| Lifetime                       | Access token 15 minutes, session 1 month                                                                                                                                                              |

Save it. Then open it again to edit it: only now does **Destinations > Manage
public paths** appear, on the public hostname. Add exactly these four, apply,
and save:

```
/p/*
/t/*
/u/*
/s/*
```

They are the addresses of pictures. The panel in the chat (`/p`, `/t`, `/u`)
and the person you send a share link to (`/s`) cannot sign in, so Access has to
let these through, and the Worker checks each one's own permission: a signed
address that lasts ten minutes, or a share link you made. Do not add `/mcp` or
`/health`. If you did by mistake, the Worker would still refuse: on a public
path Access names nobody, and the Worker serves only a named person on its list.

Copy the application's **audience tag** (AUD), 64 characters, for step 6.

## 5. Set the secrets

```
just secrets
```

Plain command: `node scripts/secrets.ts`

This sets two. For `OPENROUTER_API_KEY` it asks with Wrangler's hidden prompt.
`LINK_KEY`, which signs the panel's ten-minute addresses, it makes at random:
there is nothing to choose or to keep. To set only one, name it:
`just secrets LINK_KEY`.

If you use 1Password, you can skip the prompt. Create
`~/.config/imaginate/secrets.json` (outside the repo, so it is never tracked;
`$XDG_CONFIG_HOME/imaginate` if you set that variable) with a secret reference:

```json
{
  "OPENROUTER_API_KEY": "op://<vault>/<item>/<field>"
}
```

The script reads the value with `op read` and pipes it straight to Wrangler.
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

## 6. Say who may sign in

Copy `access.example.json` to `~/.config/imaginate/access.json` and edit it:

```json
{
  "aud": "<the audience tag from step 4>",
  "accounts": [{ "email": "<the address you sign in with>", "owner": "me" }]
}
```

`owner` is the name this person's pictures are filed under: letters, digits,
`-` and `_`. Choose it once. If you change it later, the pictures are still in
storage but the server looks for them under the new name and shows none. Two
addresses may share one owner, if one person has two.

```
just access
```

Plain command: `node scripts/access.ts ~/.config/imaginate/access.json`

The script validates the file and uploads it as the `ACCESS_CONFIG` secret. It
prints success or the validation error, and never the file's contents.

This list is a second lock, on purpose. If the rule in Access is ever set too
wide or switched off, the Worker still serves only the people named here.

Models, retention and limits have a file of their own, which you need only if
you want to change a default: copy `config.example.json` to
`~/.config/imaginate/config.json`, delete what you do not want to change, and
run `just config` (plain: `node scripts/config.ts`). The README has a table of
every setting.

### Check it from outside

Before you connect it, check that a stranger gets nowhere:

```
curl -i https://<your-worker-address>/mcp
curl -i https://<your-worker-address>/health
curl -i https://<your-worker-address>/s/x
```

The first two must be answered by Cloudflare, with a 401 or a redirect to your
team's sign-in page, and never with a 200. The third must be a 404 that says
the link has run out: it comes from the Worker, and shows that the public paths
work. Then open `/health` in a browser and sign in: it shows the name, version
and commit, and nothing else.

## 7. Connect it

Add the connector URL from step 3 as a custom connector in claude.ai
(Settings → Connectors → Add custom connector). Enter it exactly as printed,
ending in `/mcp`. Leave the OAuth client ID and secret empty, and add no
request headers: Claude registers itself with Access.

You will then see Cloudflare's sign-in. Turn the connector on in the chats
where you want it. The README recommends which tools to leave on approval.

The connector is what gives Claude the tools. The skill in step 9 is a
separate upload, and neither one installs, removes or repairs the other.

The first deploy creates what the server needs in your Cloudflare account: a D1
database for the index (`imaginate-index`), a private R2 bucket for the pictures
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

| What changed                                                  | What to do                                                                                   |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Server code under `src/`                                      | `just deploy`. Nothing in claude.ai.                                                         |
| `skill/SKILL.md`                                              | `just skill`, then upload the zip. Leave the connector.                                      |
| Configuration or secrets                                      | `just access`, `just config` or `just secrets`. Nothing in claude.ai.                        |
| Scripts, tests or docs only                                   | Nothing.                                                                                     |
| The Worker's URL, or the connector is missing from claude.ai  | Add the connector again (step 7). Leave the skill.                                           |
| Sign-in fails, or the Access application was made again       | Set the new audience tag (step 6), then disconnect and reconnect the connector in claude.ai. |
| The server moved from the GitHub sign-in to Cloudflare Access | See "Moving from the GitHub sign-in". Leave the skill.                                       |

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

### The server refuses a request

A refusal after the sign-in says which check failed:

| Code                   | What it means                                                                                       |
| ---------------------- | --------------------------------------------------------------------------------------------------- |
| `server_misconfigured` | A secret is missing or not valid. The message names it.                                             |
| `no_access_session`    | The request did not come through Access. The application does not cover this address of the Worker. |
| `wrong_application`    | `aud` in `access.json` is not this application's tag. Copy it again and run `just access`.          |
| `no_identity`          | Access named nobody, as it does on a public path. `/mcp` must not be one.                           |
| `not_allowed`          | The address you signed in with is not in `access.json`.                                             |

If a panel shows no picture, or a share link asks for a sign-in, the four
public paths of step 4 are missing.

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

Open `https://<your-worker-address>/health` in a browser and sign in. The `commit` field is the commit that is running. Keep it for step 3.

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
Cloudflare and carry over. Open `/health` again: `commit` should now be the tip of `main`.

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

| Secret               | Where it comes from                       | What a change does                                                                                           |
| -------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `OPENROUTER_API_KEY` | OpenRouter, Keys                          | Pictures fail between revoking the old key and setting the new one.                                          |
| `LINK_KEY`           | Made at random by `just secrets LINK_KEY` | Open panels need a reload: their ten-minute addresses stop working. Share links and pictures are unaffected. |
| `ACCESS_CONFIG`      | Your access file (`just access`)          | Not a credential. It applies from the next request.                                                          |
| `USER_CONFIG`        | Your configuration file (`just config`)   | Not a credential. It applies from the next request.                                                          |

Sign-ins belong to Cloudflare Access; none of these secrets signs them.

### Removing someone's access

Take their address out of the rule in Access, and out of `access.json`, then run `just access`. The
Worker checks its list on every request, so their next call is refused, and their share links stop
working too (unless another address on the list has the same owner). To end their session at once,
revoke it in Access as well. Their pictures stay in the bucket, under their owner name, until you
delete them.

### Moving from the GitHub sign-in

Versions before 1.0.0 signed people in through GitHub. This version cannot: until an `ACCESS_CONFIG`
is set it serves nobody. If your deployment already signs people in through Cloudflare Access, there is
nothing to do but deploy, and then "Tidying up" below.

Nothing stored is moved or changed: pictures are filed under a name, which in those versions is the
person's numeric GitHub user ID, so you tell Access to use that same name. The connector does not work
between steps 2 and 5, a few minutes. Share links keep working, but for the moment in step 2 before the
public paths are saved.

1. With the new code checked out, run `just secrets LINK_KEY`. The running version does not use it yet.
2. Make the Access application (step 4 above), with its four public paths. From now on Access refuses
   the old connector.
3. Write `~/.config/imaginate/access.json` as in step 6, with your numeric GitHub ID as the `owner`,
   in quotes: the number you have in `allowed_github_ids`. Run `just access`.
4. Run `just deploy`, then the checks in step 6. Reload any chat that has a panel open.
5. Remove the connector in claude.ai and add it again (step 7). Check that `list_pictures` shows your
   earlier pictures. If it shows none, `owner` is not the right number: correct it and run
   `just access` again. With more than one person, check each number before you run it: a person given
   someone else's number sees that person's pictures and can delete them.

**Tidying up**, once the new sign-in works. After this there is no way back to the GitHub sign-in.
Delete the secrets `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`
(`npx --no-install wrangler secret delete <NAME>`), the KV namespace `imaginate-oauth-kv` (find its ID
with `npx --no-install wrangler kv namespace list`, then
`npx --no-install wrangler kv namespace delete --namespace-id <ID>`), the GitHub OAuth app,
`clients.json` in the private folder, and `allowed_github_ids` in `config.json`. Then run `just config`.
Deploy this version first: the one before it still uses the namespace.

### Tearing a deployment down

1. Remove the connector in claude.ai, and the skill if you uploaded it.
2. Delete the Worker: `npx --no-install wrangler delete`.
3. Delete the Access application, in Zero Trust.
4. Empty and delete the bucket in the dashboard, under R2 (`imaginate-pictures`). **This deletes every picture.** Save what you want to keep first.
5. Delete the index: `npx --no-install wrangler d1 delete imaginate-index`. If the deployment ever used
   the GitHub sign-in, delete its KV namespace too: see "Tidying up" above.
6. Revoke the OpenRouter key.
7. Move `~/.config/imaginate/` to the Bin if you no longer need your configuration.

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
Worker with `wrangler dev`, which uses local D1 and R2 stores, not the deployed ones; apply the
migrations to the local database first with
`npx --no-install wrangler d1 migrations apply imaginate-index --local`.

There is no Cloudflare Access in front of a local run, so `/mcp` and `/health` answer 403
`no_access_session` there: only the picture addresses can be tried by hand. `just check` covers the
rest: its tests run in the Workers runtime with no network.

To keep the local stores out of the repo folder, add `--persist-to <folder>` to both the migrations
command and `wrangler dev`.

The optional tools: [just](https://just.systems) (`brew install just`), and for commit hooks
[prek](https://prek.j178.dev) and [gitleaks](https://github.com/gitleaks/gitleaks) (`brew install prek
gitleaks`). Every recipe also shows the plain command it runs.

## Telemetry and logging

The recipes and scripts set `WRANGLER_SEND_METRICS=false`, which turns off
Wrangler's usage telemetry. `wrangler.jsonc` keeps Workers observability and
log push off; leave them off, because the Worker handles chat content.

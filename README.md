# imaginate

A remote MCP server that lets Claude make and edit pictures, on the desktop,
the web and the phone. You ask in the chat; the picture appears in the chat.
It runs as a Cloudflare Worker in your own account, reaches the image models
through OpenRouter, and keeps the pictures in your own private storage.

It is meant for one person, or a few who trust each other. Everybody runs
their own copy: there is no shared service.

## What it does

- **Claude picks the model for the job.** It says which one, why and the likely cost, then goes ahead. Name a model and yours is used. Ask "which model suits this?" and you get an answer and no picture.
- **A picture is made in the background.** A panel in the chat shows progress and then the full picture, with **Save** and **Share**.
- **Ask for several versions and choose.** Up to four appear side by side, from one model or from several. Pick one and Claude goes on from it; the others are kept.
- **An edit starts from the full picture**, and the earlier version is kept.
- **Your own photos can be used.** A panel takes them from your computer or phone. Location and other hidden details are removed before anything is stored.
- **Reference sets** keep a product, a person or a style under a name, so that you do not send the same pictures each time.
- **Everyday settings are changed by telling Claude**: default model and size, when to ask about cost, how long links last, your own style presets, when old pictures are deleted.

### The tools

| Tool                                         | What it does                                                                           |
| -------------------------------------------- | -------------------------------------------------------------------------------------- |
| `picture_guide`                              | The models, what each is good at and costs, your settings, presets and reference sets. |
| `make_picture`                               | Makes or edits a picture. Returns at once; the panel follows it. **Costs money.**      |
| `make_versions`                              | Makes two to four versions side by side, to choose from. **Costs money for each.**     |
| `look_at_picture`                            | Lets Claude see a picture, to check it.                                                |
| `show_picture`                               | Puts an earlier picture back in the chat.                                              |
| `list_pictures`                              | Finds earlier pictures and photos by title and date.                                   |
| `list_failures`                              | Says why pictures failed, and what the provider sent back.                             |
| `delete_picture`                             | Deletes one for good, with its prompt and links.                                       |
| `share_picture`, `stop_sharing`              | Makes a link to one picture, and switches its links off.                               |
| `add_photos`                                 | Opens the panel for your own photos.                                                   |
| `save_reference_set`, `delete_reference_set` | Keeps a named group of reference pictures. Replacing one has to be asked for.          |
| `change_settings`                            | Changes the everyday settings.                                                         |

Leave `make_picture`, `make_versions`, `delete_picture`, `share_picture`, `save_reference_set`
and `change_settings` on "ask first" in Claude's connector settings if you want to approve each one.

### The models

| Key             | Model                         | Provider      | Chosen for                                                         |
| --------------- | ----------------------------- | ------------- | ------------------------------------------------------------------ |
| `nano-banana`   | Google Nano Banana 3          | Google Vertex | Photos, words in the picture, diagrams, edits. The default.        |
| `nano-banana-2` | Google Nano Banana 2.1        | Google Vertex | Painting, illustration, concept art.                               |
| `mai`           | Microsoft MAI-Image-2.7       | Azure         | New pictures from a description; a second try from another lab.    |
| `gpt-image`     | OpenAI GPT Image 2.6 Sunburst | OpenAI        | The best result when quality matters most. Off until you allow it. |

`gpt-image` is off at first because OpenRouter has no zero-retention endpoint
for it: OpenAI may keep prompts and pictures, for 30 days by its own
documentation, to check for abuse. [Allowing GPT Image](INSTALL.md#allowing-gpt-image)
says how to switch it on.

They are in `src/models.ts`. You can allow fewer, or add your own, in your
configuration. A model that is not on the list cannot be called, whatever a
chat asks for.

A picture from the first three costs roughly US$0.03 to US$0.11 at December 2026
prices. OpenAI charges by the token and publishes no price for a picture: a plain
square one with `gpt-image` cost US$0.03, and an edit with reference pictures
costs more. The panel shows what each one really cost.

## Install

See [INSTALL.md](INSTALL.md). In short: `npm ci`, then `node scripts/setup.ts`,
which asks one question at a time.

## Configuration

There are two kinds of setting, on purpose.

**Protected settings** decide who may sign in, which models and providers may
be called, and the retention rule. They live in two files on your computer, in
`~/.config/imaginate/`. No tool can read or change them, so nothing said in a
chat can either.

`access.json`, uploaded with `just access`, says who may sign in. It is needed:
without it the server refuses everything.

| Setting            | Meaning                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `aud`              | The audience tag of the Cloudflare Access application in front of the server.                                                   |
| `accounts[].email` | The address a person signs in with. One entry for each person.                                                                  |
| `accounts[].owner` | The name that person's pictures are filed under. Never change it once there are pictures: the server would show an empty store. |

`config.json`, uploaded with `just config`, holds the rest. It is optional.

| Setting                  | Default | Meaning                                                                                                                                                              |
| ------------------------ | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `allowed_models`         | all     | The model keys that may be used.                                                                                                                                     |
| `extra_models`           | none    | Models of your own: see [Adding a model](INSTALL.md#adding-a-model).                                                                                                 |
| `require_zero_retention` | `true`  | Ask OpenRouter only for endpoints that keep nothing.                                                                                                                 |
| `allow_safety_retention` | none    | Model keys excepted from that rule: see [Allowing GPT Image](INSTALL.md#allowing-gpt-image).                                                                         |
| `max_running`            | 4       | Pictures one account may have in progress. One deleted while it is being made counts until its model has answered. It also caps how many versions one request makes. |
| `timeout_s`              | 300     | How long one model call may take, up to 600.                                                                                                                         |

**Everyday settings** are kept on the server, one set for each account, and
Claude changes them when you ask. The cost limit there (`confirm_over_usd`,
US$0.25) is a courtesy: it makes Claude ask you first. The limit that holds is
the credit limit on your OpenRouter key, so set one.

## Where things are kept

| What                                                   | Where                                                                              | How long                                                                                                                         |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Pictures, their prompts, your photos                   | A private R2 bucket in your Cloudflare account                                     | Until you delete them, or the number of days you set. A picture that failed goes within two days, with what the provider replied |
| Titles, sizes, costs, settings, sets                   | A D1 database in the same account                                                  | With the picture. A row of call figures stays: ids, model, size, time, cost and the form of a failed reply, with no words in it  |
| Sign-ins, and a log of who signed in and when          | Cloudflare Access, in the same account. The server itself keeps nothing about them | As long as you set in Access, and its log as long as your plan keeps it                                                          |
| Prompts and chosen reference pictures, sent to a model | OpenRouter and the one provider pinned for that model                              | Their terms: see below                                                                                                           |
| What the chat shows                                    | Claude, under your plan's terms                                                    | As for any chat                                                                                                                  |

Titles are yours to choose, and Claude writes them: they are in the index as
plain text, as are the names of your sets and presets.

## Trust model

Four parties see something:

1. **Cloudflare** runs the Worker and holds your storage. It can in principle read both.
2. **OpenRouter** passes each request on. Switch off prompt logging and training use in your account.
3. **The model's provider** receives the prompt and any pictures sent with it. Each request names one provider, forbids any other, refuses data collection and asks for zero retention, unless you made an exception for that model.
4. **Your Claude client** shows the picture, and Claude sees a small copy when it checks its work.

### Security invariants

1. Two locks stand before every tool. Cloudflare Access signs the caller in before a request reaches the server, and the server then checks for itself that the sign-in is for its own Access application and that the address is on its own list. No header is trusted for either. Only the four picture addresses (`/p`, `/t`, `/u`, `/s`) answer without a sign-in, and each checks its own permission.
2. Every model call names one allowed model and one provider, with fallbacks off and data collection denied. There is one code path that makes it.
3. One account never sees another's pictures. Every query names the owner.
4. The bucket has no public address. A picture leaves it only for a signed-in tool call, a signed address that lasts ten minutes, or a share link.
5. A share link exists only because its owner asked for it, shows one picture, runs out, and can be switched off. Only a digest of it is stored.
6. A photo is stored only after it has been rebuilt from the parts that draw the picture. A file that cannot be rebuilt is refused and not stored.
7. No prompt, title, picture or provider's error text is ever written to a log or put in an error message. A failed reply's text is kept only in the private bucket, beside the picture that failed, and only its owner can ask for it.
8. A model call that was cut off is never repeated by itself, because it may have been charged.
9. No secret is in the repository, in the Wrangler configuration or in terminal output.

### What this does not protect against

- **The provider pin is a request, not a proof.** OpenRouter's image replies do not say which provider answered, so the server cannot check it, and its documentation of the image API does not mention the zero-retention field. Set the same rule in your OpenRouter account as well: there it applies to every call.
- **Retention is a promise made by others.** Google, for one, may keep prompts that its safety systems flag.
- **Anyone who has a link has the picture.** A share link works for whoever holds it until it runs out. The panel's ten-minute addresses are the same, and the browser that opens one may remember it.
- **What is visible in a photo stays in it.** A house number or a face is part of the picture. Only hidden details are removed. The colour profile and the pixel density are kept.
- **Someone who can use your Claude account can use this server**, up to the credit limit on your OpenRouter key.
- **Text inside a picture, or in a page Claude reads, may try to steer Claude.** The worst it can do here is make, delete or share your pictures, or change everyday settings and reference sets. The notes in those come back in later chats, and a set's notes go into the prompt of each picture made with it. Keep those tools on "ask first" if that matters to you.
- **Deleted from the bucket is not deleted everywhere.** Cloudflare can restore the database, with titles in it, for some days, and a chat keeps what it was shown.
- **The four picture addresses are open to the internet.** A panel and the holder of a share link cannot sign in. A stranger gets nothing from them but "not found", yet can use up the day's free requests with them, and Cloudflare's free plan stops answering when those run out.
- **Whoever controls your Cloudflare account controls the sign-in**, as well as the storage.

## Good to know

- A picture pasted into the chat does not reach the server: Claude cannot pass it on. Say "add photos" instead.
- Some apps do not let a panel save a file or choose one. **Save** and **Add in the browser** then use your browser instead.
- The phone app may refuse to save a very large picture. The panel then offers a smaller file at nearly the same dimensions, or the picture in the browser.
- A 4K picture is too large for Cloudflare's image service, so the panel makes the small copy that Claude looks at. Claude cannot check such a picture until the panel has been open.

## Development

```
npm ci
npx --no-install biome check .
npx --no-install tsc --noEmit
npx --no-install vitest run
```

`just check` runs all three. Tests run in the Workers runtime with no network
and invented data. `CLAUDE.md` describes the code; `CONTRIBUTING.md` says what
to expect from a change you send.

## Credits

The advice on writing prompts (describe a scene rather than list keywords,
quote exact words, name only the change in an edit) owes much to
[banana-claude](https://github.com/AgriciDaniel/banana-claude) (MIT). The
scripts come from
outside-view (MIT).

## Licence

[MIT](LICENSE). Not affiliated with Anthropic, OpenRouter, Google, Microsoft or
Cloudflare. The pictures you make are covered by the terms of the model's
provider.

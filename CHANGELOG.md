# Changelog

Each entry says whether the skill has to be uploaded again and whether the
connector is affected.

## Unreleased

Security: a set of low-severity fixes to the limit on pictures in progress, the
panel's share buttons, the daily tidy-up, reference sets and the reading of
replies. Update your deployment. Two things look different: `save_reference_set`
no longer replaces a set unless it is told to (`replace`), and an account can have
100 unused uploads open. Version step: minor.

Skill: upload it again, if you use it. Connector: deploy again, nothing to redo in
claude.ai, but open a new chat to see the changed tool.

Fixed: the private-terms scan (`just check-neutral` and the scan before a push) reads
file names with accents in the history, which git writes as codes, and matches an
accented letter however it is stored. Run `just check-neutral` once if your
`terms.txt` holds a term with an accent or in another script. Version step: patch.

Skill: unchanged. Connector: unchanged, nothing to deploy.

Added: an address of your own. With a hostname in the private file `address.json`,
`just deploy` serves the Worker from that name and switches its `workers.dev`
address off. Without the file nothing changes. INSTALL.md, "An address of your
own", also says how to move a deployment that is in use. Version step: minor.

Skill: unchanged. Connector: nothing to redo, unless you move to a new address:
then add it again.

**Breaking: the GitHub sign-in is removed.** Cloudflare Access is now the only
way in, and the server stores nothing about sign-ins. `just client`, the
`clients.json` file it kept and the KV namespace are no longer used. A deployment
without an `ACCESS_CONFIG` refuses every request: before you update it, follow
"Moving from the GitHub sign-in" in INSTALL.md, which also says what is left to
delete afterwards. `allowed_github_ids` is still accepted in the configuration
file, but does nothing. This needs a new major version: 1.0.0.

Skill: unchanged. Connector: deploy again. Nothing to redo in claude.ai if you
already sign in through Cloudflare Access; if not, remove it and add it again.

Added: signing in through Cloudflare Access. Access stops a stranger before the
server's own code runs, and the server then checks for itself that the sign-in
is for its own application and that the address is on its own list. Once
`ACCESS_CONFIG` is set (`just access`) it is the only sign-in, and `GET /health`
needs it too. The picture addresses (`/p`, `/t`, `/u` and share links under
`/s`) work as before, and existing pictures, settings and share links are kept.
A new secret, `LINK_KEY` (`just secrets LINK_KEY`), signs the panel's ten-minute
addresses there. The setup script and INSTALL.md now set up Access.

Skill: unchanged. Connector: when you move, remove it and add it again, with the
client ID and secret left empty.

Fixed: with the GitHub client secret missing, not only empty, the short-lived
picture and upload addresses were signed with a key anyone could work out. The
server now refuses to sign or accept one. A server with its secrets set was
never affected.

Skill: unchanged. Connector: deploy again, nothing to redo in claude.ai.

Added `make_versions`: two to four versions of a picture at the same time, from
one model or shared out among several. The panel shows them side by side, and
"Use this one" tells Claude which to go on from. The cost limit counts all of
them together. They are made in 2K where the model offers sizes, so the one
chosen can be used as it is. `max_running` is now 4 unless the configuration
file says otherwise.

Skill: upload it again. Connector: deploy again, nothing to redo in claude.ai,
but open a new chat to see the new tool.

Fixed: a picture was thrown away when its provider sent a large amount of its
own data beside it, as GPT Image does. `gpt-image` is now shown at about
US$0.05, from what a real one cost, so Claude no longer stops to ask first.

A picture that fails now leaves a record. The call log keeps the form of the
provider's reply (status, field names, sizes, never its words), and the reply's
text without the picture is kept in the private bucket until the failed picture
is cleared, within two days. The new tool `list_failures` shows both.

Skill: upload it again. Connector: deploy again, nothing to redo in claude.ai.

Added `gpt-image`, OpenAI's GPT Image 2.6 Sunburst. It is off until the
configuration file names it in the new setting `allow_safety_retention`,
because OpenAI may keep prompts and pictures for its own safety checks.
`mai` is now described as a strong choice for new pictures, not only as a
second try.

Skill: unchanged. Connector: deploy again, nothing to redo in claude.ai.

First version: make and edit pictures from a chat, in the background, with a
panel that shows, saves and shares them; private storage; uploaded photos
without their hidden details; reference sets; everyday settings changed from
the chat and protected settings from a file.

Skill: upload it. Connector: add it.

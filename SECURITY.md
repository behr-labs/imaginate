# Security

## Reporting a vulnerability

Report it privately, through GitHub: on this repository's **Security** tab,
choose **Report a vulnerability**. Please do not open a public issue or pull
request for a vulnerability, and do not include real secrets, addresses or
private material in a report.

This is a personal project maintained in spare time. Expect a first answer
within a couple of weeks. There is no bounty.

A useful report says which commit you looked at, what an attacker needs
(for example, only the server's address, or a signed-in account), what they
gain, and how to reproduce it against your own deployment.

## What this covers

The code in this repository: the Worker, its sign-in, its calls to the model
provider, and the scripts that deploy and configure it.

Each deployment belongs to whoever deployed it. This project runs no shared
service and holds nobody's data, so a problem with one deployment's
configuration, secrets or Cloudflare account is for its owner. Never test
against a deployment that is not yours.

## What the design promises

The README lists the [security invariants](README.md#security-invariants) and,
just as plainly, [what the design does not protect
against](README.md#what-this-does-not-protect-against). A way to break an
invariant is a vulnerability. Something on the second list is a known limit;
a report that it is worse than described is still welcome.

Known and accepted:

- Anyone who knows a deployment's address can use up the day's requests on
  Cloudflare's free plan. Cloudflare Access turns away
  callers who have not signed in, except on the four picture addresses, which
  store nothing for a stranger but do count.
- The sign-in itself is Cloudflare Access: the server relies on what the
  platform tells it about the caller. A fault in Access is for Cloudflare.
  A way past the server's own check of the application and the address is a
  vulnerability here.
- A picture whose job the platform stops is lost, and may have been charged.
  It is not made again by itself.
- The limit on pictures in progress is checked before a job starts, not held
  as a lock, so requests made at the same instant can pass it by one or two.
- A share link, or a panel's ten-minute address, works for whoever has it.
- OpenRouter's image replies do not name the provider that answered, so the
  provider pin cannot be checked from here.

## Supported versions

Only the latest commit on `main` is supported. If you run your own
deployment, update it when the CHANGELOG lists a security fix.

# OpenChamber Command Code Usage

See how much of your Command Code allowance is left, without leaving OpenChamber.

![The Command Code Usage panel](assets/preview.png)

## What you get

- **The plan and the account status**, on the badge (`GOAT · active`).
- **One meter per allowance** — Monthly, 5-hour and Weekly — each with the share
  used and, where it applies, a countdown to the reset.
- **A Current meter** for the last few hours, with the window selectable from 1
  to 24 hours; the choice is remembered between opens.
- **This billing period at a glance**: requests, cost, tokens in and out, and
  the success rate.
- **A compact line in OpenChamber's sidebar** with the same meters, so you can
  see where the allowance stands while you work.

It reads when the panel opens, again every five minutes while it stays open, and
whenever you press **Refresh**.

## Requirements

- OpenChamber **2.2.0 or newer**.
- A Command Code API key — or a Command Code sign-in already on this machine.

## Install

1. In OpenChamber, open **Settings → Extensions**.
2. Paste this repository's URL and press **Add**.
3. Approve the network and local service permissions.
4. Open the **Command Code Usage** panel from the rail on the right.

## Where the key comes from

The extension looks for the key itself, in this order:

1. **Settings → Integrations → Command Code** (preferred). You paste the key
   there once, and OpenChamber adds the `Authorization` header — the extension
   never reads the key from disk.
2. `~/.commandcode/auth.json`, written when you sign in to Command Code on this
   machine.
3. OpenCode's own provider store, when you signed in through its Command Code
   plugin.

Without a stored key, or when the API rejects it, the panel says so and tells you
which of these to fix. Environment variables are not an option: OpenChamber
starts the extension's service with a filtered environment, so the key never
reaches it that way.

## How it works

```text
panel ──▶ the extension's local service (127.0.0.1) ──▶ api.commandcode.ai
```

The panel first tries the request through OpenChamber's own Integration; when
that is not available it asks its local service, which reads the sign-in above
and calls the billing and usage API. Only reads happen, each with a 15-second
timeout.

## Privacy

- The key is read when a request needs it, and is never stored, logged, or sent
  anywhere except the Command Code API.
- The local service listens on `127.0.0.1` only, and refuses requests that lack
  the token OpenChamber gives it.
- API error bodies never reach the panel; only a short, fixed message does.
- No usage data goes to any third party.

## Verified

- Windows, OpenChamber 2.8.0, Command Code `goat` plan

Other platforms work when a Command Code sign-in is present, but are not claimed
as verified here.

## Development

Saved TypeScript is bundled into the committed `panel/main.js` and
`service/main.js` — installing from a Git URL does not build.

```sh
npm install
npm test
npm run build
```

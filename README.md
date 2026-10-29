English | [简体中文](README.zh-CN.md) | [日本語](README.ja.md)

# OpenChamber Command Code Usage

A lightweight OpenChamber extension that displays Command Code usage directly
inside OpenChamber.

## Preview

![Command Code Usage preview](assets/preview.png)

## Features

- Plan and account status
- Monthly usage, total allowance, percentage, remaining allowance, and period end
- 5-hour and weekly usage windows with percentages and reset times
- Billing-period requests, cost, input/output tokens, and success rate
- Manual refresh, one refresh when the panel opens, and refreshes every five minutes while it remains open

## Requirements

- OpenChamber with Extension support
- A Command Code login on the same machine

### Command Code login

The extension reads your local Command Code login through its service. Sign in
once with the Command Code CLI:

```sh
npm i -g command-code@latest
cmd login
```

Verify the login file exists:

```sh
cat ~/.commandcode/auth.json
```

If you sign in through the OpenCode Command Code plugin instead, the extension
reuses that credential automatically; no separate login file is needed.

### API key in Integrations (preferred)

The panel prefers a key stored in OpenChamber:

1. **Settings → Integrations → Command Code**.
2. Paste the API key and save.

OpenChamber then adds the `Authorization` header itself on every call to
`api.commandcode.ai`, so no key is read from disk. Without a stored key, or
when the API rejects it, the panel falls back to the login file above.

Environment variables cannot be used: the host starts an extension service with
a filtered environment (`PATH`, `HOME`, locale, temp dirs), so
`COMMAND_CODE_API_KEY` and friends never reach the extension.

## Installation

The repository includes the generated files required by OpenChamber. Git URL
installation does not run `npm install` or build TypeScript for the extension,
so `panel/main.js` and `service/main.js` are committed.

## Install in OpenChamber

1. Open OpenChamber.
2. Go to **Settings → Extensions**.
3. Paste `https://github.com/dai1012/openchamber-commandcode-usage`.
4. Click **Add**.
5. Approve the network and local service permissions.

## How it works

```text
OpenChamber panel
    ↓
extension local service
    ↓
Command Code API (api.commandcode.ai)
```

The panel calls the extension's local service through the OpenChamber host.
The service reads the local Command Code login, calls the billing and usage API
directly, and returns the parsed usage to the panel.

## Privacy / Security

- The extension authenticates with your Command Code credential, read in this order: the `COMMAND_CODE_API_KEY` / `COMMANDCODE_API_KEY` / `CMD_API_KEY` environment variables, then `~/.commandcode/auth.json`, then OpenCode's provider store (`~/.local/share/opencode/auth.json`).
- The API key is read at request time and never stored, logged, or sent anywhere except the Command Code API.
- The local service listens only on localhost (`127.0.0.1`).
- The extension does not upload usage data to third-party servers.
- API error bodies are not returned to the panel; only a short, fixed message is.

## Platform compatibility

Verified:

- macOS Apple Silicon
- OpenChamber 1.24.x

Other platforms may work when the Command Code login is present, but they are
not claimed as verified here.

## Development

The repository includes TypeScript sources, tests, and the generated files
required by OpenChamber:

```sh
npm install
npm test
npm run build
```

`panel/main.js` is a browser IIFE. `service/main.js` is the Node service
entrypoint required by the OpenChamber local-service contract.

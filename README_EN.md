# lark-bot

[中文](README.md)

Turn Feishu / Lark into the interface of every coding agent: the agent runs on your own computer, and you direct it from your phone, group chats and threads.

The bot is a standalone process that talks to Feishu over a long-lived connection, so it needs no public IP, domain or server. It currently drives [OpenCode](https://opencode.ai) (2.x); other agents join through the same adapter interface.

## Install

You need Node.js `^24.22.3` or `>=26.13.1`, a Feishu / Lark account, and `opencode` signed in to a model.

```bash
npx lark-bot@latest setup
```

Scan the QR code in the terminal with the Feishu app to create the bot's app. The bot then runs in the background and comes back by itself after a crash or a reboot. Send it “menu” in Feishu to begin.

See [Quick Start](docs/QUICK_START.md) (Chinese) for details.

## Use

- **One group per project**: send `/open ~/projects/app` and the bot creates a group with you in it. No @ is needed there, and every thread is a separate session.
- **Overview**: send “menu” in the private chat to see what every project is doing; what waits for you comes first.
- **Speak up any time**: a message sent during a task reaches the agent before its next step. Queueing or interrupting instead is a setting in the menu.
- **Approvals and questions**: when the agent wants to run a command, change files or needs a decision, it sends a card. Tap it, or just type.
- **Change settings by asking**: say “use a stronger model” or “look into the login error separately”, and the agent does it.
- **Update**: an administrator sends `/upgrade`.

Send `/help` in Feishu for every command.

## Models and sign-in

Providers, sign-in and keys belong to the agent; lark-bot stores none of them. `/model` lists what the agent can use now, switches this conversation, or sets the default.

## Development

```bash
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test && pnpm build
node bin/lark-bot.mjs start
```

[Architecture](docs/ARCHITECTURE.md) · [API](docs/API.md) · [Security](SECURITY.md)

## Origin and license

Derived from [dsh-lark-bot](https://github.com/PlutoKeating/dsh-lark-bot) 0.24.0. Licensed under [AGPL-3.0](LICENSE).

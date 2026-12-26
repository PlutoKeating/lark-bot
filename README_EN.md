# lark-bot

[Website](https://lark-bot.plutokeating.beer/en/) · [中文](README.md)

Turn Feishu / Lark into the interface of every agent: the agent works in the background on your own computer, and you direct it from your phone, group chats and threads.

The bot is a standalone process that talks to Feishu over a long-lived connection, so it needs no public IP, domain or server.

## Supported agents

| Agent | Status |
| --- | --- |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`) | Supported |
| [Ultra Code](https://ultracode.plutokeating.beer) / [OpenCode](https://opencode.ai) 2.x | Supported |
| Other coding agents and working agents | Planned, one by one |

One bot works with several agents at once. Send `/agent` to switch per group or thread; the chat history comes along. An agent is listed as supported only after it passes the shared contract tests; see the [adapter guide](docs/ADAPTERS.md) (Chinese) to add one.

## Install

You need Node.js `^24.22.3` or `>=26.13.1`, a Feishu / Lark account, and any supported agent from the table above that already answers on your computer.

```bash
npx lark-bot@latest setup
```

Scan the QR code in the terminal with the Feishu app to create the bot's app. The bot then runs in the background and comes back by itself after a crash or a reboot. Send it a message in Feishu and start working: it uses the sign-in and the models the agent on your computer already has.

See [Quick Start](docs/QUICK_START.md) (Chinese) for details.

## Use

- **One group per project**: send `/open ~/projects/app` and the bot creates a group with you in it. No @ is needed there, and every thread is a separate session.
- **Overview**: send “menu” in the private chat to see what every project is doing; what waits for you comes first.
- **Speak up any time**: a message sent during a task reaches the agent before its next step. Queueing or interrupting instead is a setting in the menu.
- **Approvals and questions**: when the agent wants to run a command, change files or needs a decision, it sends a card. Tap it, or just type.
- **Change settings by asking**: say “use a stronger model” or “look into the login error separately”, and the agent does it.
- **Update**: an administrator sends `/upgrade`.
- **Repair from the chat**: when the bot does not start, a guardian process takes over Feishu; send `/safemode` and an agent without plugins helps you fix it.

Send `/help` in Feishu for every command.

## Models and sign-in

lark-bot only connects agents to Feishu. Accounts, providers, API keys and settings of an agent are managed in the agent itself; lark-bot reads the list of models it offers and neither stores nor changes the rest.

Send `/model` to see what the agent can use now, switch this conversation, or set the default of the bot.

## Development

```bash
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test && pnpm build
node bin/lark-bot.mjs start
```

[Architecture](docs/ARCHITECTURE.md) · [API](docs/API.md) · [Security](SECURITY.md)

## Origin and license

Derived from [dsh-lark-bot](https://github.com/PlutoKeating/dsh-lark-bot) 0.24.0. Licensed under [AGPL-3.0](LICENSE).

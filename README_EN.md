<img src="assets/hailit.png" width="120" alt="HailIt">

# HailIt

**The reliable hand.** When the agent starts working, you start living.

[Website](https://hailit.causally.xyz/en/) · [Download](https://hailit.causally.xyz/en/download) · [中文](README.md)

Direct the coding agents already on your computer from Feishu / Lark on your phone.

```text
Feishu / Lark on your phone ⇄ HailIt on your computer ⇄ the agent you installed
     say it, or nod               connects and forwards      its own sign-in, models and permissions
```

HailIt does not change how an agent works: no rules added to its prompt, no plans imposed, and the permissions you gave it stay in force. What you and the agent say does not pass through our servers, and you need no public IP, domain or server of your own.

## Supported agents

| Agent | Status |
| --- | --- |
| [Claude Code](https://claude.com/product/claude-code) | Supported |
| [Codex](https://developers.openai.com/codex/cli) | Supported |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`) | Supported |
| [Ultra Code](https://ultracode.plutokeating.beer) / [OpenCode](https://opencode.ai) 2.x | Supported |

Send `/agent` to switch per group or thread; the chat history comes along. An agent is listed as supported only after it passes the shared contract tests; see the [adapter guide](docs/ADAPTERS.md) (Chinese) to add one.

## Install

You need a Feishu / Lark account and one of the agents above, already answering on your computer.

- **Without a terminal**: get the installer for your system from the [download page](https://github.com/PlutoKeating/lark-bot/releases/latest), open it, press “Scan with Feishu” on the page that appears. It brings everything it needs.
- **In a terminal**: `npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz setup`, with Node.js `^24.22.3` or `>=26.13.1`.

It then runs in the background and comes back after a crash or a reboot. If you run lark-bot, send `/upgrade` in the chat: it becomes HailIt and keeps your conversations, settings and the old command.

See [Quick Start](docs/QUICK_START.md) (Chinese) for details.

## Use

- **Know every step**: your phone gives a light nudge for each step, without filling the chat. `/steps off` turns it off.
- **Nod**: what the agent asks becomes a card. “Allow, and don’t ask again this turn” means just that.
- **One group per project**: send `/open ~/projects/app` and the bot creates a group with you in it. No @ is needed there, and every thread is a separate session.
- **Speak up any time**: a message sent during a task reaches the agent before its next step.
- **Take everything along**: `hailit export` puts conversations and settings in one file; `hailit import` goes on with them elsewhere.
- **Let it remember you**: `/memory` connects [GleanIt](https://gleanit.causally.xyz). In groups your private memories are not brought up, and everything works without it.
- **Take over from JellIt**: with `/jellit`, what you approved in JellIt arrives here and starts once you confirm it on your phone.
- **Repair from the chat**: when the bot does not start, a guardian process takes over Feishu; send `/safemode` and an agent without plugins helps you fix it.

Send `/help` in Feishu for every command.

## Development

```bash
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test && pnpm build
node bin/hailit.mjs start
```

[Architecture](docs/ARCHITECTURE.md) · [API](docs/API.md) · [Security](SECURITY.md)

## Origin and license

Derived from [dsh-lark-bot](https://github.com/PlutoKeating/dsh-lark-bot) 0.24.0. The source is public and use is free. From 0.4.0 on the license is [MIT + NO CLAUDE (MITNC-1.0)](LICENSE); versions up to 0.2.1 remain under AGPL-3.0.

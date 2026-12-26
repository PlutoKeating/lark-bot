---
title: Quick start
description: Open the installer, scan a code, and direct the agent on your computer from Feishu or Lark.
---

# Quick start

Install it, scan a code, and give it work the way you would message a colleague.

## Before you start

- A Feishu or Lark account, with the app on your phone.
- A [supported agent](/en/guide/agents): Claude Code, Codex, DeepSeek Harness, [Ultra Code](https://ultracode.plutokeating.beer) or [OpenCode](https://opencode.ai) 2, signed in and answering on your computer. Install as many as you like and switch between them in the chat.

Your computer connects out to Feishu or Lark, so you need no public address, domain or server.

## With the installer

Get the one for your system from the [download page](/en/download). It brings everything it needs:

| System | File | How to open it |
| --- | --- | --- |
| Windows 10 / 11 | `HailIt-<version>-x64.exe` | Double-click; no administrator needed |
| macOS | `HailIt-<version>-arm64.pkg`, or `-x64.pkg` on Intel | Double-click to install, then open it from Applications |
| Debian, Ubuntu | `HailIt-<version>-amd64.deb`, or `-arm64.deb` on ARM | Double-click to install, then open it from your apps |

1. Open HailIt. A page appears in your browser; press “Scan with Feishu”.
2. Scan the code with the Feishu or Lark app, then create or choose a bot app. The person who scans becomes an admin.
3. Once the page says “Running”, you can close it. Open HailIt again to stop it, export everything or remove it.

## In a terminal

You need Node.js `^24.22.3 || >=26.13.1`. Run `node -v` to see your version.

```bash
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz setup
```

The terminal shows a QR code, and the rest is the same. If you already have an app, skip the code. The owner of the app becomes the admin:

```bash
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz setup --app-id cli_xxx --app-secret <secret>
```

For a Lark app, add `--tenant lark`.

## Send your first message

The bot uses the sign-in and the models your agent already has, so there is nothing else to set up. Say what you want done:

```text
Take a look at this project and tell me what it does in three sentences
```

To work on a particular project, open it:

```text
/open ~/projects/my-app
```

The bot creates a group named after the project, with you in it. Say what you want done there; no @ needed. Every project has its own group, so switching projects means switching groups.

Send “menu” to open the console, where the common actions live. To change the model, send `/model`. Next, read [Everyday use](/en/guide/features).

## Update

An admin can send `/upgrade` in chat and confirm. The bot updates and restarts itself. You can also update from a terminal:

```bash
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz upgrade --restart
```

Restarting interrupts running tasks. The bot tells you which ones; send “continue” to carry on.

## Uninstall

```bash
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz leave
```

You can also press “Remove from this computer” on the HailIt page and remove the app like any other. Sessions and settings stay in `~/.lark-bot`. Delete that folder when you no longer need them.

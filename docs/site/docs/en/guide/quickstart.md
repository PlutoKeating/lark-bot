---
title: Quick start
description: One command, one QR code, one API key in a chat card, and you can direct an agent from Feishu or Lark.
---

# Quick start

Install it, scan a code, enter an API key, and give it work the way you would message a colleague.

## Before you start

- Node.js `^24.22.3 || >=26.13.1`. Run `node -v` to see your version.
- A [supported agent](/en/guide/agents): [Ultra Code](https://ultracode.plutokeating.beer), [OpenCode](https://opencode.ai) 2 or DeepSeek Harness. Install as many as you like and switch between them in the chat.
- An API key from a model provider such as DeepSeek. You can skip this if the agent on your computer already answers.
- A Feishu or Lark account, with the app on your phone.

Linux, macOS and Windows are supported. Your computer connects out to Feishu or Lark, so you need no public address, domain or server.

None yet? Ultra Code installs OpenCode along with itself:

```bash
curl -fsSL https://ultracode.plutokeating.beer/install.sh | bash
```

## Install and scan

```bash
npx lark-bot@latest setup
```

1. The terminal shows a QR code. Scan it with the Feishu or Lark app, then create or choose a bot app. The person who scans becomes an admin.
2. The bot is installed as a background service and started. It comes back on its own after a crash or a reboot.
3. Search for the bot’s name in Feishu or Lark and open a direct chat.

If you already have an app, skip the code. The owner of the app becomes the admin:

```bash
npx lark-bot@latest setup --app-id cli_xxx --app-secret <secret>
```

For a Lark app, add `--tenant lark`.

## Enter an API key

In the direct chat, send:

```text
/config
```

Choose “Add a provider” in the menu of the card, pick one, for example DeepSeek, and paste the API key into the password field. The bot reads every model the provider offers now. Send `/config` again to pick one from the menu.

Skip this step if the agent on your computer is already signed in.

## Send your first message

Say what you want done:

```text
Take a look at this project and tell me what it does in three sentences
```

To work on a particular project, open it:

```text
/open ~/projects/my-app
```

The bot creates a group named after the project, with you in it. Say what you want done there; no @ needed. Every project has its own group, so switching projects means switching groups.

Send “menu” to open the console, where the common actions live. Next, read [Everyday use](/en/guide/features).

## Update

An admin can send `/upgrade` in chat and confirm. The bot updates and restarts itself. You can also update from a terminal:

```bash
npx lark-bot@latest upgrade --restart
```

Restarting interrupts running tasks. The bot tells you which ones; send “continue” to carry on.

## Uninstall

```bash
npx lark-bot@latest service uninstall
```

Sessions and settings stay in `~/.lark-bot`. Delete that folder when you no longer need them.

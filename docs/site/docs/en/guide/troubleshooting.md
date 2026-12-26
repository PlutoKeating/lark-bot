---
title: Troubleshooting
description: What to do when the bot is silent, buttons don’t work or the model returns an error.
---

# Troubleshooting

Send `/status` first. If nothing comes back, check the computer that runs the bot.

## The bot does not respond

On the computer that runs the bot, run:

```bash
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz doctor
```

It checks the installation, the agent and the connection to Feishu or Lark. Then go through this list:

1. Is the background service running? Check with `npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz service status`.
2. Is the computer asleep or offline?
3. In a group, did you mention the bot? Project groups need no mention once that is turned on; in other groups it only handles messages that mention it.
4. Are you or the group on the allowlist? See [Who can use it](/en/guide/security#who-can-use-it).

View the log like this:

```bash
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz service logs -n 200
```

## The bot won’t start

The guardian process installed with the bot takes over the chat after the bot goes down. An admin can send `/safemode` in Feishu or Lark to enter a safe mode without plugins, where an agent on that computer helps. From there you can:

- Describe the problem and let it help you find and fix the cause.
- Send `/safemode plugins` to see which plugins were left out.
- Send `/safemode stop` to stop what it is working on.
- Send `/safemode exit` to start the bot again.

The guardian runs on the same computer as the bot, so it cannot respond when that computer is off or offline.

## Buttons do nothing

If messages work but no button does, the app probably has card callbacks turned off. Open the app in the developer console, go to events and callbacks, add `card.action.trigger` to the callback settings, then create a version and publish it.

If only one card does nothing, it may have been handled already or expired. Use the latest card.

## Reactions or quick commands are missing

If you use your own app, it may lack permissions. The [manual](https://github.com/PlutoKeating/lark-bot/blob/main/docs/MANUAL.md) (in Chinese) lists them. Permission changes take effect after you publish a new version; then restart the bot once.

## The QR code won’t scan

Make the terminal window larger so that the whole code is visible, then run it again. If you already have an app, you can [skip the code](/en/guide/quickstart#install-and-scan).

## A task stopped halfway

- If the card says it is waiting, look for a question or approval you have not answered.
- A task stops by itself after a while without progress, 5 minutes by default. You can raise this in Settings in the console.
- After a restart or crash, tasks that had not started continue automatically. Tasks that had started are marked as interrupted and the bot tells you. Send “continue” to carry on, or `/jobs` to see and retry them.
- When a task fails your message is kept: press “Try again” on the card that says so.

## The model returns an error

First talk to the agent directly on your computer. If it fails there too, sign in again or replace the key in the agent. If it works there, send `/model` in the chat and try another model.

If the error appears when you send an image, switch to a model that supports images.

## Do I need a server or public address?

No. Your computer connects out to Feishu or Lark. An ordinary home or office network is enough.

## Where does my code go?

Your code stays on your computer. Content the bot reads for a task is sent to the model service you choose, and chat messages travel through Feishu or Lark. None of this passes through our servers. Two things do use services of ours: once you connect JellIt, its tasks and their progress travel through our relay, encrypted; and feedback you write and send yourself goes to our feedback service. See the [privacy policy](/en/privacy).

## Report a problem

An admin can send `/doctor` to get diagnostics with sensitive details removed. Check the contents, then describe what you did and what you saw in [GitHub Issues](https://github.com/PlutoKeating/lark-bot/issues).

---
title: Security and permissions
description: Choose between four permission levels, decide who can use the bot, and see where keys are stored and where to download.
---

# Security and permissions

The bot can read and write files and run commands on your computer, so decide who may use it and what it must ask you about.

## Four permission levels

Send “menu” and pick Permissions under More. You can change this conversation or the global default. Only admins can do this. Changes apply immediately, including to a running task.

What to ask about is up to the agent and the settings you made there. Here you choose how its questions are answered:

| Permission | When the agent asks |
| --- | --- |
| As the agent is set (default) | Sends an approval card and waits |
| Allow automatically | Says yes; the agent’s own file sandbox still applies |
| Always deny | Says no; what it may do without asking goes on |
| Bypass all permissions | It asks nothing and has no sandbox |

To be asked more or less often, change the settings of the agent itself. To be asked more, make editing files and running commands ask first.

::: warning If you come from an earlier version
Up to 0.2, HailIt asked you before risky actions. From 0.4.0 on it follows the settings of the agent alone, and what the agent is set to do without asking, it does. After the update the bot tells its owner once, in private.
:::

The agent follows the same setting when it changes the bot’s settings. As the agent is set: it sends a card first. Auto-allow: it changes them directly, except permissions, the allowlist and notification channels, which still need your approval. Bypass: it never asks. Always deny: it can’t change anything. Settings reserved for admins still need an admin.

The matching commands are `/permission ask`, `allow`, `deny` and `bypass`. Add `global` to change the global default. `/permission default` makes this conversation follow the global default again.

## Risks of bypassing permissions

::: danger Use it only in an environment you fully trust
With this on, the bot can change any file your account can change and run any command on this computer without asking. Anyone who can message the bot can in effect operate the computer. Harmful content in a web page, code or a file could also trick it into running damaging commands.
:::

If you need it:

- Turn it on for a single direct chat and leave the global default alone.
- Run the bot in a virtual machine, a container or a separate computer.
- Switch back to “As the agent is set” when you are done.

## What to check when approving

An approval card shows the tool, its arguments and the reason.

- “Allow” covers that one action.
- “Allow, and don’t ask again this turn” lasts until the turn ends and includes its subtasks. Your next message starts a new turn.
- After a rejection, the bot drops the action and finds another way that fits your request.
- “Never ask again here” switches this conversation to “Bypass all permissions” and needs an admin.

Approval cards in a group are visible to its members, and any member who can use the bot can press the buttons. Keep sensitive work in a direct chat.

## Who can use it

The person who scans the QR code becomes an admin. Admins decide who else is allowed:

```text
/invite user ou_xxx
/invite admin ou_xxx
/invite group oc_xxx
/invite list
/invite remove user ou_xxx
```

Changes take effect at once, without a restart.

- The user list controls direct chats. After you scan, only you are on it, and the bot does not respond to direct messages from anyone else.
- The group list controls groups. While it is empty, an admin is asked once about each group when it first wants something, and can allow that group, allow all groups or refuse. `/invite remove group <id>` takes it back. Until the admin answers, messages of the group wait; those that waited for more than a day are not carried out. Once you list a group, groups that are neither listed nor allowed stay out, and nobody is asked.
- In an allowed group, every member can direct the bot, and in a project group without even mentioning it. Do not add it to a group you don’t trust, or people you don’t trust to a project group.

`/notify list` shows the conversations and group IDs the bot knows.

If you installed with an existing app and scanned nothing, the owner of that app in Feishu or Lark is the admin.

## Can anyone else give it work

Besides the people you allowed, only a JellIt you paired yourself can hand over tasks. An admin pairs it in a direct chat, and the person who did confirms every task again there; after 24 hours it lapses. `/jellit off` disconnects at any time.

## Where keys are stored

| Item | Location |
| --- | --- |
| Feishu or Lark app secret | `~/.lark-bot` |
| Credentials for notifications to other apps | `~/.lark-bot` |
| Model API keys | Kept by the agent itself. An `*_API_KEY` set in your terminal is saved with the environment of the background service in `~/.lark-bot/service`, because the agent could not see it there otherwise |

On Linux and macOS, only your system account can read these files.

To replace the app secret, an admin sends `/secret set` and enters it in a password form. It travels through Feishu or Lark to your computer. It is not sent to the model or written to sessions, logs or diagnostics. Commands the agent runs cannot see the bot’s credentials. Never paste a key straight into the chat.

## Download only from official channels

- Source code: [github.com/PlutoKeating/lark-bot](https://github.com/PlutoKeating/lark-bot)
- npm package: [hailit](https://www.npmjs.com/package/hailit)

Installers come only from the [releases](https://github.com/PlutoKeating/lark-bot/releases) of that repository, each with its SHA-256 checksum. Do not run files offered elsewhere under this project’s name.

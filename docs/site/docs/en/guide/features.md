---
title: Everyday use
description: How to follow progress, step in mid-task, use the console, and run several things at once.
---

# Everyday use

Say what you want, watch it work, and add whatever comes to mind along the way.

## Read its replies

Everything the bot writes arrives as a normal message. The files it reads, the code it changes and the commands it runs are folded into a card between two messages.

- While a task runs, the card title shows what it is doing and for how long. Afterwards it shows the number of steps and the total time. Open it to see every step.
- The card has a Stop button. It also stops the subtasks the agent has handed out.
- Short answers that need no tools have no card.

To see more or less, change “Step details” in the console settings. You can send images and files directly, and it can send finished files back.

## Know every step

Your phone gives a light nudge at each step: a “working” card at the top of your chat list says what it is doing, without another message in the chat. Nudges stay a few seconds apart.

To turn them off, send `/steps off` or change “Nudge at each step” in the console settings. It affects only you.

## Step in any time

Keep sending messages while a task runs. The agent reads them before its next step. Emoji on your message show that it was received, is being handled, or has been read.

To handle such messages differently, change “Messages mid-task” in the console settings:

| Option | Effect |
| --- | --- |
| Tell it now | The default. Read before the next step |
| Wait | Becomes a new task, and starts at once if there is a free slot |
| Interrupt | Stops the current task and starts the new one |

## Answer its questions

When it is unsure, it sends a question card. Tap a button or just type. Actions that need your permission arrive as approval cards. A settled card turns into its result, so you can look back later.

What needs your approval depends on the [permission settings](/en/guide/security).

## Open the console

Send “menu” and the bot replies with the console card: stop, new session, open a project, switch models, and the rest under “More”. There is one button per row, so you can use it with one hand.

## One group per project

Tap “Open a project” in the console or send `/open ~/projects/app`. The bot creates a group named after the project, with you in it. Opening it again brings you back to the same group. A project you have used before can be opened by name, for example `/open app`.

Say what you want done there; no @ needed. To switch projects, switch groups. Tasks in the other group keep running.

## See every project from the direct chat

Send “menu” in the direct chat to see every active project on one card. Whatever waits for you comes first, and one tap takes you to its group. The card updates itself.

When a project needs you, its group moves to the top of your chat list until you have dealt with it.

## Several things at once

Every group and topic has its own context. To start something else in the same project, open a new topic, or say “open another one and look into the login error” and it will do that itself.

Tasks in one project share the project folder, so you see changes immediately. If two of them would edit the same files, tell it to use a separate worktree.

## Switch models

`/model` opens a card with the models your agent can use now. Pick one: the next message uses it, and the context is kept. Admins set the default model on the same card.

If the one you want is missing, sign in to it or add it in the agent on your computer, then send `/model` again.

## Let the agent change settings

Just say so, for example “use a stronger model” or “notify me when tasks are done”. Whether it asks you first depends on the [permission settings](/en/guide/security).

## Set up roles

A role is a fixed set of instructions. An admin saves it first:

```text
/role save reviewer Reviewer --persona Only review code and point out problems; do not change files
```

Then switch to it under “More → Role” in the console. It applies to the current conversation only. A role is not a permission limit; to forbid actions, use the permission settings.

## Let it remember you

`/memory` connects [GleanIt](https://gleanit.causally.xyz), which keeps what you talked about on your own computer, also when you change agents. In groups your private memories are not brought up. Everything works without it.

## Take over from JellIt

In the settings of JellIt, choose “Connect HailIt” and send the text it shows to the bot in a direct chat. What you approve in JellIt then arrives here as a card with the full text. It starts once you confirm it, and progress and results go back to JellIt.

## Use several bots

To put bots with different jobs in one group, add them from a terminal:

```bash
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz bot add reviewer
```

Scan the code to get an independent bot. Bots in the same group can hand work to each other with an @. Without a person speaking, they stop after 6 handoffs in a row by default.

## Save sessions

Send `/archive` and the bot exports the conversation as files. Each conversation keeps its latest 40 messages by default; older ones are archived on your computer.

## Take everything along

Open the HailIt page and choose to take everything along, or run `npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz export`. Conversations and settings go into one file; `npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz import <file>` goes on with them on another computer. The file holds the keys of your bot, so keep it safe.

## Get reminders

To be notified while you are away, turn on “Notify when done” in the console settings. Notifications can also be [forwarded to other apps](/en/guide/notification-sinks).

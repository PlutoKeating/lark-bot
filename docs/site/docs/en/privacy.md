---
layout: info
title: Privacy Policy
description: Your messages, code and keys do not pass through our servers. How Causally Inc. handles the JellIt relay and feedback.
---

Effective date: December 26, 2026

HailIt is built and run by Causally Inc. (“we”). Its source is public, and it runs on your own computer. Your messages, code and keys do not pass through our servers, and we cannot access them. The program contains no analytics, tracking or advertising, and reports nothing by default. It uses services of ours in two cases only: when you connect JellIt yourself, and when you choose to send feedback.

## What stays on your computer

The program keeps the data it needs on your computer, in `~/.lark-bot` by default. This includes bot credentials, session and task records, settings, archives and logs. The agent keeps its own data in its own directory, including model sign-ins and API keys. API keys set in your terminal are saved in `~/.lark-bot` with the environment of the background service. You control these files, and deleting the directory removes them.

## Services the program connects to

The program connects to the services below directly from your computer. Except for the relay of JellIt, none of it passes through us.

- **Feishu or Lark**: to send and receive messages, cards and files, and to create and configure the bot app. What you write in chat and what the bot replies travels through that platform and is stored there. An app secret you replace in a password form also reaches your computer through it.
- **The model service you choose**: to process your messages and the file contents the agent reads for a task.
- **npm**: to look up new versions, and to download one after you confirm an upgrade.
- **Connectors for Claude Code and Codex**: downloaded from npm the first time you use one.
- **JellIt**: only after you connect it yourself. Tasks, progress and results pass through a relay that we run, encrypted with keys known only to your JellIt and this computer. We cannot read them; to deliver them, the relay uses the number of the pairing and details of the network connection. It deletes the encrypted content on delivery and keeps it for 24 hours at most. The tasks and how they ended are also kept on your computer until you disconnect. `/jellit off` disconnects.
- **Notification channels you turn on**: such as Telegram, WeCom, WeChat or QQ. The program sends notifications there only after you configure them. A notification holds the project folder name, a short excerpt of the request and of the result, with recognizable secrets removed.

The agent itself uses the network, for example to read a public model catalog, and commands it runs for a task may do so too, depending on the task and your permission settings. Each service handles data under its own privacy policy.

## Other people in group chats

When you add the bot to a group, it processes the messages members send to it. In a project group that includes messages that do not mention it, which go to the model service you configured. It reads the member list of project groups so that only people in the group see what happens there. It may also read recent group messages for context. Please let members know the bot is there, and follow your organization’s rules.

## Visiting this website

This website is a set of static pages. It requires no sign-in, sets no cookies and loads no analytics scripts. It is hosted by Cloudflare, which processes the request details needed to deliver pages, such as your IP address and the path you visit. See the [Cloudflare Privacy Policy](https://www.cloudflare.com/privacypolicy/). Your light or dark theme choice is stored in your own browser.

## Information you choose to share

“Tell us how it feels” is only a link, and the program sends no feedback itself. What you write on the page that opens goes to our feedback service only after you have seen it and pressed send. It carries no account and no device identifier. We delete it after 180 days, and an email address you chose to leave after 90 days; recovery records of the database may last up to 30 days longer. The transfer passes through Cloudflare, which uses your IP address to deliver it.

Issues and comments you post on GitHub are public and stored by GitHub. Before attaching a diagnostic bundle or log, check it for anything you do not want to make public.

## Your rights

You may ask us to show, correct or delete the personal information we hold about you, or object to our use of it. The laws of the United Kingdom and the European Union also let you restrict its use and receive a copy, and you may complain to the data protection authority where you live. To use these rights, or to raise a privacy matter in private, write to [support@causally.xyz](mailto:support@causally.xyz). We use feedback and email addresses with your consent, which you can withdraw at any time; we carry the content of JellIt to provide the function you connected yourself. Feedback carries no account. Without an email address we cannot tell who wrote it, and so cannot find it for you.

## Changes

When this policy changes, we update this page and its effective date. Earlier versions are available in the [source repository](https://github.com/PlutoKeating/lark-bot). If you have questions, write to [support@causally.xyz](mailto:support@causally.xyz). For anything that may be public, you can also open an issue on [GitHub](https://github.com/PlutoKeating/lark-bot/issues).

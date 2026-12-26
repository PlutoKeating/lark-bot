---
layout: info
title: Privacy Policy
description: HailIt runs on your computer, and your messages, code and keys do not pass through our servers. When our services are used, how long we keep data and how to delete it.
---

This policy covers the HailIt website (hailit.causally.xyz) and HailIt as installed on your computer. Causally Inc. (“we”) provides them. HailIt runs on your own computer, and your messages, code and keys do not pass through our servers. It uses services of ours in two cases only: when you connect JellIt yourself, and when you choose to send feedback.

Last updated 2026-12-27 · Version 1.0

## 1. The website

Our website is a set of static pages. It requires no sign-in, sets no cookies, and loads no third-party analytics, advertising or fonts.

We use Cloudflare to host the website. As the hosting and network provider, Cloudflare processes the connection details needed to deliver pages, such as your IP address and the path you visit. See the [Cloudflare Privacy Policy](https://www.cloudflare.com/privacypolicy/).

The installers are stored on GitHub and the npm package on npm. When you download them, your browser or terminal connects to those services directly, and they process connection details such as your IP address.

## 2. Data on your device

The program keeps the data it needs on your computer, in `~/.lark-bot` by default. This includes bot credentials, session and task records, settings, archives and logs. API keys set in your terminal are saved there with the environment of the background service.

The agent keeps its own data in its own directory, including model sign-ins and API keys.

The file you export to take everything with you contains the keys of your bots, so keep it where only you can see it. Sensitive details that can be recognized are removed from diagnostic bundles, but look through a bundle yourself before you send it to anyone.

## 3. Accounts and data in the cloud

HailIt has no accounts and no hosted version. Only the two things below ever reach our servers, and you start both of them.

JellIt relay: once you connect JellIt yourself, the tasks it hands over, their progress and their results pass through a relay that we run. They are encrypted with keys known only to your JellIt and this computer, and we cannot read them. To deliver them, the relay uses the number of the pairing and details of the network connection.

Feedback: “Tell us how it feels” is only a link, and the program sends no feedback itself. What you write on the page that opens goes to our feedback service only after you have seen it and pressed send. It carries no account and no device identifier, and leaving an email address is up to you. The transfer passes through Cloudflare, which uses your IP address to deliver it.

## 4. Model processing and third parties

The program connects to the services below directly from your computer, without passing through us. Each handles data under its own privacy policy.

Feishu or Lark: to send and receive messages, cards and files, and to create and configure the bot app. What you write in chat and what the bot replies travels through that platform and is stored there. An app secret you replace in a password form also reaches your computer through it.

The model service you choose: to process your messages and the file contents the agent reads for a task. Which service that is, and whether it trains on the data, depends on the settings in your agent and the terms of that service.

npm: to look up new versions, to download one after you confirm an upgrade, and to download the connectors for Claude Code and Codex the first time you use one.

Notification channels you turn on: such as Telegram, WeCom, WeChat or QQ. The program sends notifications there only after you configure them. A notification holds the project folder name and a short excerpt of the request and of the result, with recognizable secrets removed.

The agent itself uses the network, for example to read a public model catalog, and commands it runs for a task may do so too, depending on the task and your permission settings.

Other people in group chats: when you add the bot to a group, it processes the messages members send to it. In a project group that includes messages that do not mention it, which go to the model service you configured. It reads the member list of project groups so that only people in the group see what happens there, and it may read recent group messages for context. Please let members know the bot is there, and follow your organization’s rules.

## 5. What we do not collect

The program contains no analytics, tracking or advertising, and reports nothing by default. We cannot access your messages, code, files, model sign-ins or keys.

We do not sell your data or use your content to train models.

## 6. Retention and deletion {#delete}

You control the data on your computer, and deleting the `~/.lark-bot` directory removes it. Delete chat history in Feishu or Lark the way that platform provides.

JellIt relay: the encrypted content is deleted on delivery and kept for 24 hours at most. The tasks and how they ended are also kept on your computer. `/jellit off` disconnects and deletes those records.

Feedback: we delete it after 180 days, and an email address you chose to leave after 90 days. Recovery records of the database may last up to 30 days longer. Feedback carries no account. Without an email address we cannot tell who wrote it, and so cannot find it for you.

Issues and comments you post on GitHub are public and stored by GitHub, where you can delete them.

## 7. Regional information

European Union, European Economic Area and United Kingdom: Causally Inc. is the controller of the personal data we hold about you. We process it because it is necessary to provide the function you connected yourself (carrying the content of JellIt), and with your consent (feedback and email addresses, which you can withdraw at any time without affecting processing before then). You have the right to access, correct and delete your data, to receive a copy of it, and to restrict or object to its processing. You may also complain to your local data protection authority; in the UK this is the Information Commissioner’s Office (ICO).

Your data may be processed outside the region where you live, including in the United States. When data leaves the EU, the EEA or the UK, we apply the safeguards required by applicable law.

United States: We do not sell your personal information or share it for cross-context behavioral advertising. You can ask to know what personal information we have collected about you and ask us to delete or correct it; we will not treat you differently for exercising these rights.

Canada: You can ask to access and correct the personal information we hold about you, and you may complain about our handling of it to the Office of the Privacy Commissioner of Canada.

To exercise these rights, email <MailLink />. We will reply within the period required by applicable law after verifying your identity.

## 8. Children

HailIt is not intended for anyone under 16, and we do not knowingly collect personal information from them.

## 9. Changes

When features change, we check the data flows before updating this page. Updates take effect when published here, with the date and version at the top. Earlier versions are available in the [source repository](https://github.com/PlutoKeating/lark-bot).

## 10. Contact

For privacy questions, email us at <MailLink />.

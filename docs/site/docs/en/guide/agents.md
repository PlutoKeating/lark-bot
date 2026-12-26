---
title: Supported agents
description: Which agents HailIt works with today, how to switch between them, and what comes next.
---

# Supported agents

HailIt connects your chat to the agent on your computer, and the agent does the work. Everything in the chat stays the same whichever agent you choose.

| Agent | What it uses |
| --- | --- |
| [Claude Code](https://claude.com/product/claude-code) | The `claude` you installed, with its sign-in, models and permissions |
| [Codex](https://developers.openai.com/codex/cli) | The `codex` you installed, likewise |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | The `dsh` you installed |
| [Ultra Code](https://ultracode.plutokeating.beer) and [OpenCode](https://opencode.ai) 2 | The `opencode` you installed |

With each of them you can follow each step, add a message mid-task, stop at once, answer approvals and questions on cards, continue sessions after a restart, and switch models from the chat. An agent is listed here only after it passes the same set of tests.

HailIt adds no rules to the prompt, imposes no plans and leaves the agent’s settings alone. Installing, signing in, providers and keys stay with the agent itself.

::: tip Two differences with Claude Code and Codex
The first time you use one, a connector is downloaded: about 82 MB for Claude Code and 19 MB for Codex. When you reject an action, Codex ends its turn; send another message to say what to do instead.
:::

## Choose one

The bot finds the agents on your computer by itself and uses the first one by default. With more than one installed, send:

```text
/agent
```

Tap one to switch. It takes over from the next message, with the chat history. You can also just say “use dsh in this group”.

- Every group and every topic can use a different agent. A topic follows its group until you choose one for it.
- Each agent keeps its own choice of model, so it is still there when you switch back.
- Admins set the default for new conversations on the same card.

After you install another agent, send `/agent` again to see it. The bot does not need a restart.

## Add an agent

Each agent has an adapter in a folder of its own, and the rest of the bot stays as it is. The [adapter guide](https://github.com/PlutoKeating/lark-bot/blob/main/docs/ADAPTERS.md) (in Chinese) explains how to write and test one. To ask for an agent, [open an issue](https://github.com/PlutoKeating/lark-bot/issues).

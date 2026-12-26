---
title: Supported agents
description: Which agents lark-bot works with today, how to switch between them, and what comes next.
---

# Supported agents

lark-bot is the interface. An agent does the work. Everything in the chat stays the same whichever agent you choose.

| Agent | Status | Notes |
| --- | --- | --- |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | Supported | The coding agent from DeepSeek. Its command is `dsh` |
| [Ultra Code](https://ultracode.plutokeating.beer) | Supported | A coding agent built on OpenCode |
| [OpenCode](https://opencode.ai) 2 | Supported | Shares its adapter with Ultra Code |
| Other coding agents | Planned | Added one by one, and listed here once they work |
| Working agents for documents and daily chores | Planned | Same as above |

With every supported agent you can follow each step, add a message mid-task, stop at once, answer approvals and questions on cards, continue sessions after a restart, and switch models from the chat. An agent is listed as supported only after it passes the same set of tests.

lark-bot only connects agents to the chat. Installing an agent, signing in, providers and keys stay with the agent itself, and lark-bot does not change its settings.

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

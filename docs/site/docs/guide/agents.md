---
title: 支持的 agent
description: HailIt 现在接了哪些 agent，怎么切换，接下来会接哪些。
---

# 支持的 agent

HailIt 只负责接到飞书，干活的是你电脑上的 agent。飞书里的用法固定，换哪个 agent 都一样。

| agent | 用的是哪一份 |
| --- | --- |
| [Claude Code](https://claude.com/product/claude-code) | 你装好的 `claude`，沿用它的登录、模型和权限设置 |
| [Codex](https://developers.openai.com/codex/cli) | 你装好的 `codex`，同上 |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | 你装好的 `dsh` |
| [Ultra Code](https://ultracode.plutokeating.beer) 与 [OpenCode](https://opencode.ai) 2 | 你装好的 `opencode` |

它们都能做到：过程逐步展示、中途插话、立即停止、审批和提问用卡片、重启后续接会话、在飞书里换模型。每一个都要通过同一套测试才会列在这里。

HailIt 不加提示词规矩，不替 agent 定计划，也不改它的设置。安装、登录、服务商和 key 都在 agent 自己那里管。

::: tip Claude Code 与 Codex 的两点不同
第一次用到时会下载一个连接件，Claude Code 约 82 MB，Codex 约 19 MB。你拒绝一次操作后，Codex 会结束这一轮，再发一条消息说明怎么改就行。
:::

## 选择用哪个

机器人会自己找电脑上装了哪些 agent，默认用找到的第一个。装了不止一个时，在聊天里发：

```text
/agent
```

点一下就换，从下一条消息起生效，之前的聊天记录会带过去。也可以直接对它说“这个群换成 dsh 来做”。

- 每个群、每个话题可以用不同的 agent。话题没有单独选过，就跟随所在的群。
- 每个 agent 各有自己的模型选择，换回来时还在。
- 新会话默认用哪个，由管理员在同一张卡片里设。

装好一个新的 agent 后，再发一次 `/agent` 就能看到它，不用重启机器人。

## 接入一个新的 agent

一个 agent 对应一个独立的适配器目录，机器人的其他部分不需要改。写法和测试要求见[适配器指南](https://github.com/PlutoKeating/lark-bot/blob/main/docs/ADAPTERS.md)。想要哪个 agent，也可以[提一个 issue](https://github.com/PlutoKeating/lark-bot/issues)。

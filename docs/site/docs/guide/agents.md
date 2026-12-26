---
title: 支持的 agent
description: lark-bot 现在接了哪些 agent，怎么切换，接下来会接哪些。
---

# 支持的 agent

lark-bot 是界面，干活的是 agent。飞书里的用法固定，换哪个 agent 都一样。

| agent | 状态 | 说明 |
| --- | --- | --- |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | 已支持 | DeepSeek 官方的 coding agent，命令是 `dsh` |
| [Ultra Code](https://ultracode.plutokeating.beer) | 已支持 | 基于 OpenCode 的 coding agent |
| [OpenCode](https://opencode.ai) 2 | 已支持 | 与 Ultra Code 共用一套接法 |
| 其他 coding agent | 计划中 | 逐个接入，接好后列在这里 |
| 处理文档和日常事务的 working agent | 计划中 | 同上 |

已支持的 agent 都能做到：过程逐步展示、中途插话、立即停止、审批和提问用卡片、重启后续接会话、在飞书里换模型。每一个都要通过同一套测试才会列为已支持。

lark-bot 只负责接到飞书。agent 的安装、登录、服务商和 key 都在 agent 自己那里管，lark-bot 不改它的设置。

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

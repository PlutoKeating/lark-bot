# lark-bot

[官网](https://lark-bot.plutokeating.beer) · [English](README_EN.md)

把飞书 / Lark 变成所有 agent 的界面：agent 退到后台，跑在你自己的电脑上，你在手机、群聊和话题里指挥它。

机器人是一个独立进程，用飞书长连接收发消息，不需要公网 IP、域名或服务器。

## 支持的 agent

| agent | 状态 |
| --- | --- |
| [Ultra Code](https://ultracode.plutokeating.beer) / [OpenCode](https://opencode.ai) 2.x | 已支持 |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`） | 已支持 |
| 其他 coding agent 与 working agent | 计划中，逐个接入 |

一个机器人同时接多个 agent，发 `/agent` 按群或话题切换，聊天记录会带过去。每个 agent 都通过同一套接口测试才列为已支持；接入新的 agent 见 [适配器指南](docs/ADAPTERS.md)。

## 安装

需要 Node.js `^24.22.3` 或 `>=26.13.1`、一个飞书 / Lark 账号，以及上面任意一个已支持的 agent。

```bash
npx lark-bot@latest setup
```

用飞书 App 扫终端里的二维码，应用就建好了；机器人随后在后台运行，崩溃或电脑重启后会自己起来。在飞书里给它发 `/config`，选「添加服务商」，挑一家、填 API key，就可以开始说话了；电脑上的 agent 已经登录过就跳过这一步。

详细步骤见 [快速开始](docs/QUICK_START.md)。

## 用法

- **一个项目一个群**：发 `/open ~/projects/app`，机器人建好群把你拉进去。群里直接说话不用 @，每个话题是一个独立会话。
- **总台**：在私聊里发「菜单」，看到所有项目的动静，等你处理的排最前。
- **随时插话**：任务进行中发消息，agent 在下一步之前就会读到。想排队或打断，在菜单里改。
- **审批和提问**：agent 要执行命令、改文件或需要你拿主意时发卡片，点一下或直接打字回复。
- **用嘴改设置**：说「换个更强的模型」「另开一个去查登录报错」，agent 自己去做。
- **更新**：管理员发 `/upgrade`。
- **坏了也能修**：机器人起不来时，守护进程接管飞书；发 `/safemode`，让不带插件的 agent 帮你修。

全部命令见 [用户手册](docs/MANUAL.md)，或在飞书里发 `/help`。

## 模型和登录

发 `/config`：在下拉里选「添加服务商」，挑一家，在密码框里粘贴 API key。机器人立即读出这家现在的全部模型，再从下拉里选一个。

key 直接交给 agent，存在你电脑上它自己的凭据库里；lark-bot 不保存、不写日志，也不会让模型看到。`/model` 列出现在能用的模型，可以切换当前会话或设默认。

## 开发

```bash
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test && pnpm build
node bin/lark-bot.mjs start
```

[架构](docs/ARCHITECTURE.md) · [接口](docs/API.md) · [适配器指南](docs/ADAPTERS.md) · [设计决定](docs/design/) · [安全说明](SECURITY.md)

## 来源与许可

源自 [dsh-lark-bot](https://github.com/PlutoKeating/dsh-lark-bot) 0.24.0。许可证为 [AGPL-3.0](LICENSE)。

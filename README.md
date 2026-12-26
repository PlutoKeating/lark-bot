> **已归档，不再维护。** HailIt 现在在 [Project.HailIt](https://github.com/PlutoKeating-Causally/Project.HailIt)。
>
> **Archived, not maintained.** HailIt now lives at [Project.HailIt](https://github.com/PlutoKeating-Causally/Project.HailIt).

<img src="assets/hailit.png" width="120" alt="HailIt">

# HailIt

**可靠的手。** 当 agent 开始工作，人开始生活。

[官网](https://hailit.causally.xyz) · [下载](https://hailit.causally.xyz/download) · [English](README_EN.md)

你电脑上已经装好的 coding agent，出门以后用手机上的飞书 / Lark 接着指挥。

```text
手机上的飞书 / Lark ⇄ HailIt（你的电脑） ⇄ 你装好的 agent
   说一句、点个头         只接通，只转发          登录、模型、权限都是它自己的
```

HailIt 不改 agent 的做事方式：不加提示词规矩，不替它定计划，你在 agent 里配的权限照原样生效。你和 agent 说的话不经过我们的服务器，也不需要公网 IP、域名或服务器。

## 支持的 agent

| agent | 状态 |
| --- | --- |
| [Claude Code](https://claude.com/product/claude-code) | 已支持 |
| [Codex](https://developers.openai.com/codex/cli) | 已支持 |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`） | 已支持 |
| [Ultra Code](https://ultracode.plutokeating.beer) / [OpenCode](https://opencode.ai) 2.x | 已支持 |

发 `/agent` 按群或话题切换，聊天记录会带过去。每个 agent 都通过同一套接口测试才列为已支持；接入新的 agent 见 [适配器指南](docs/ADAPTERS.md)。

## 安装

准备好一个飞书 / Lark 账号，和上面任意一个在电脑上已经能对话的 agent。

- **不想碰终端**：从[下载页](https://github.com/PlutoKeating/lark-bot/releases/latest)取你系统的安装包，打开它，在弹出的网页里点「用飞书扫码」。安装包自带运行所需的一切。
- **习惯终端**：`npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz setup`，需要 Node.js `^24.22.3` 或 `>=26.13.1`。

装好后它在后台运行，崩溃或电脑重启后会自己起来。原来装着 lark-bot 的，在飞书里发 `/upgrade` 就会换成 HailIt，会话、设置和旧命令都在。

详细步骤见 [快速开始](docs/QUICK_START.md)。

## 用法

- **每一步都知道**：agent 每做一步，手机轻轻提醒一下，聊天里不刷屏。不想要就发 `/steps off`。
- **点个头**：agent 要问你的事变成卡片。「允许，这轮不再问」点了，这一轮就真的不再问。
- **一个项目一个群**：发 `/open ~/projects/app`，机器人建好群把你拉进去。群里直接说话不用 @，每个话题是一个独立会话。
- **随时插话**：任务进行中发消息，agent 在下一步之前就会读到。
- **全部带走**：`hailit export` 把会话与设置存成一个文件，换台电脑 `hailit import` 接着用。
- **让它记得你**：发 `/memory` 接上 [GleanIt](https://gleanit.causally.xyz)。群里不会自动带出你的私人记忆，不接也照常用。
- **接 JellIt 的活**：发 `/jellit`。你在 JellIt 里点过头的事会来到这里，在手机上再点一次才做。
- **坏了也能修**：机器人起不来时，守护进程接管飞书；发 `/safemode`，让不带插件的 agent 帮你修。

全部命令见 [用户手册](docs/MANUAL.md)，或在飞书里发 `/help`。

## 开发

```bash
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test && pnpm build
node bin/hailit.mjs start
```

[架构](docs/ARCHITECTURE.md) · [接口](docs/API.md) · [适配器指南](docs/ADAPTERS.md) · [设计决定](docs/design/) · [安全说明](SECURITY.md)

## 来源与许可

源自 [dsh-lark-bot](https://github.com/PlutoKeating/dsh-lark-bot) 0.24.0。源码公开，免费使用。自 0.4.0 起许可证为 [MIT + NO CLAUDE（MITNC-1.0）](LICENSE)；0.2.1 及更早的版本仍按 AGPL-3.0。

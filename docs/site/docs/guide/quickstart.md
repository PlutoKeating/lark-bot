---
title: 快速开始
description: 打开安装包，扫码，就能在聊天里指挥你电脑上的 agent。
---

# 快速开始

装好，扫码，然后像给同事发消息一样给它派活。

## 准备

- 一个飞书或 Lark 账号，手机上装好 App。
- 一个[已支持的 agent](/guide/agents)：Claude Code、Codex、DeepSeek Harness、[Ultra Code](https://ultracode.plutokeating.beer) 或 [OpenCode](https://opencode.ai) 2，在电脑上已经登录、能对话。装了几个都行，在飞书里换着用。

你的电脑主动连接飞书，不需要公网地址、域名或服务器。

## 用安装包

从[下载页](/download)取你系统的那一个，它自带运行所需的一切：

| 系统 | 文件 | 打开方式 |
| --- | --- | --- |
| Windows 10 / 11 | `HailIt-<版本>-x64.exe` | 双击，不需要管理员 |
| macOS | `HailIt-<版本>-arm64.pkg`，Intel 芯片用 `-x64.pkg` | 双击安装，再从“应用程序”打开 |
| Debian、Ubuntu | `HailIt-<版本>-amd64.deb`，ARM 用 `-arm64.deb` | 双击安装，再从应用列表打开 |

1. 打开 HailIt，浏览器里出现一张网页，点“用飞书扫码”。
2. 用飞书或 Lark App 扫码，按提示创建或选择一个机器人应用。扫码的人成为管理员。
3. 网页写着“正在运行”就好了，可以关掉。以后再打开 HailIt，能在同一张网页里停下、导出或拿掉它。

## 用终端 {#安装并扫码}

需要 Node.js `^24.22.3 || >=26.13.1`，用 `node -v` 查看当前版本。

```bash
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz setup
```

终端显示二维码，扫码之后同上。已经有应用时可以跳过扫码，应用的所有者成为管理员：

```bash
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz setup --app-id cli_xxx --app-secret <secret>
```

Lark 应用再加上 `--tenant lark`。

## 发第一条消息

机器人直接用电脑上 agent 现有的登录和模型，不用再设置。说要做什么就行：

```text
看看这个项目是做什么的，用三句话告诉我
```

想让它处理某个项目，就打开它：

```text
/open ~/projects/my-app
```

机器人会建一个以项目命名的群，把你拉进去。进群直接说要做什么，不用 @。每个项目一个群，换项目就换群。

发“菜单”可以打开控制台，常用操作都在里面。想换模型就发 `/model`。接下来看[日常使用](/guide/features)。

## 更新

管理员在飞书里发 `/upgrade`，确认后自动更新并重启。也可以在终端里执行：

```bash
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz upgrade --restart
```

重启会中断正在进行的任务，机器人会告诉你是哪一件，发“继续”就能接着做。

## 卸载

```bash
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz leave
```

也可以在 HailIt 的网页里点“从这台电脑上拿掉”，再像卸载别的软件一样移除它。会话和设置留在 `~/.lark-bot`，确认不再需要后可以自己删除。

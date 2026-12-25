---
title: 快速开始
description: 一条命令装好，扫码，在飞书卡片里填一个 API key，就能在聊天里指挥 agent。
---

# 快速开始

装好，扫码，填一个 API key，然后像给同事发消息一样给它派活。

## 准备

- Node.js `^24.22.3 || >=26.13.1`。用 `node -v` 查看当前版本。
- 一个[已支持的 agent](/guide/agents)：[Ultra Code](https://ultracode.plutokeating.beer)、[OpenCode](https://opencode.ai) 2 或 DeepSeek Harness。装了几个都行，在飞书里换着用。
- 一个模型服务商的 API key，例如 DeepSeek。电脑上的 agent 已经能对话，就不需要。
- 一个飞书或 Lark 账号，手机上装好 App。

支持 Linux、macOS 和 Windows。你的电脑主动连接飞书，不需要公网地址、域名或服务器。

一个都没有，可以装 Ultra Code，它会一并装好 OpenCode：

```bash
curl -fsSL https://ultracode.plutokeating.beer/install.sh | bash
```

## 安装并扫码

```bash
npx lark-bot@latest setup
```

1. 终端显示二维码，用飞书或 Lark App 扫码，按提示创建或选择一个机器人应用。扫码的人成为管理员。
2. 机器人装成后台服务并启动，崩溃或电脑重启后会自己起来。
3. 在飞书或 Lark 里搜索机器人的名字，打开私聊。

已经有应用时，可以跳过扫码，应用的所有者成为管理员：

```bash
npx lark-bot@latest setup --app-id cli_xxx --app-secret <secret>
```

Lark 的应用再加上 `--tenant lark`。

## 填 API key

在私聊里发：

```text
/config
```

在卡片的下拉里选「添加服务商」，挑一家，例如 DeepSeek，再把 API key 粘贴到密码框里。机器人立即读出这家现在的全部模型，再发一次 `/config` 就能从下拉里选。

电脑上的 agent 已经登录过模型，就跳过这一步。

## 发第一条消息

直接说要做什么：

```text
看看这个项目是做什么的，用三句话告诉我
```

想让它处理某个项目，就打开它：

```text
/open ~/projects/my-app
```

机器人会建一个以项目命名的群，把你拉进去。进群直接说要做什么，不用 @。每个项目一个群，换项目就换群。

发“菜单”可以打开控制台，常用操作都在里面。接下来看[日常使用](/guide/features)。

## 更新

管理员在飞书里发 `/upgrade`，确认后自动更新并重启。也可以在终端里执行：

```bash
npx lark-bot@latest upgrade --restart
```

重启会中断正在进行的任务，机器人会告诉你是哪一件，发“继续”就能接着做。

## 卸载

```bash
npx lark-bot@latest service uninstall
```

会话和设置留在 `~/.lark-bot`，确认不再需要后可以自己删除。

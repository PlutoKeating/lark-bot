# 快速开始

## 1. 准备

- Node.js `^24.22.3` 或 `>=26.13.1`
- 一个飞书 / Lark 账号
- 至少一个支持的 agent：[Ultra Code](https://ultracode.plutokeating.beer)、[OpenCode](https://opencode.ai) 2.x 或 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）
- 一个模型服务商的 API key，例如 DeepSeek；电脑上的 agent 已经能对话就不需要

## 2. 安装并扫码

```bash
npx lark-bot@latest setup
```

`setup` 依次做三件事：

1. 把 lark-bot 装到 `~/.lark-bot/app`，后台服务运行这一份，与 npx 缓存和全局安装无关。
2. 终端显示二维码，用飞书 App 扫码创建或选择应用。扫码的人成为管理员。
3. 安装系统服务并启动。崩溃后自动重启，开机自动启动。

已有应用时跳过扫码：

```bash
npx lark-bot@latest setup --app-id cli_xxx --app-secret <secret> --tenant feishu
```

这时应用的所有者是管理员。

重复运行 `setup` 是安全的：凭据保留，程序换成这次的版本。

系统服务在 Linux 上是 systemd 用户服务，macOS 上是 launchd，Windows 上是计划任务。没有 systemd 用户服务的 Linux，请用自己的进程管理器运行 `lark-bot start`。

## 3. 开始使用

1. 给机器人发 `/config`，在「管理模型和密钥」里选「添加服务商」，选一家，填 API key，再从下拉里选模型。
2. 直接说要做什么，或发「菜单」看全部功能。
3. 发 `/open ~/projects/app` 给项目建一个群，在里面说话不用 @。
4. 装了不止一个 agent 时，发 `/agent` 选这个会话用哪个。
5. agent 要改文件或执行命令时先发计划等你批准，再逐个发审批卡，点「允许」或「拒绝」。

## 4. 常用操作

| 要做的事 | 在飞书里 | 在电脑上 |
| --- | --- | --- |
| 更新 | `/upgrade` | `npx lark-bot@latest upgrade` |
| 重启 | `/restart` | `npx lark-bot@latest service restart` |
| 看状态 | `/status` | `npx lark-bot@latest service status` |
| 看日志 | `/doctor` 导出诊断包 | `npx lark-bot@latest service logs -f` |
| 检查环境 | | `npx lark-bot@latest doctor` |
| 停用 | | `npx lark-bot@latest service uninstall` |

`service uninstall` 只移除后台服务。凭据、会话和归档都在 `~/.lark-bot`，不再需要时删除这个目录。

## 5. 前台运行

```bash
npx lark-bot@latest start
```

日志以 JSON Lines 输出到终端。前台运行前先停掉同一个机器人的后台服务，两个进程同时连接会互相抢消息。

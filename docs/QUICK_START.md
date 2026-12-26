# 快速开始

## 1. 准备

- 一个飞书 / Lark 账号
- 至少一个支持的 agent，在电脑上已经登录、能对话：[Claude Code](https://claude.com/product/claude-code)、[Codex](https://developers.openai.com/codex/cli)、[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）、[Ultra Code](https://ultracode.plutokeating.beer) 或 [OpenCode](https://opencode.ai) 2.x

## 2. 安装并扫码

### 用安装包

从[下载页](https://github.com/PlutoKeating/lark-bot/releases/latest)取你系统的那一个，它自带运行所需的一切：

| 系统 | 文件 | 打开方式 |
| --- | --- | --- |
| Windows 10 / 11 | `HailIt-<版本>-x64.exe` | 双击，不需要管理员 |
| macOS | `HailIt-<版本>-arm64.pkg` 或 `-x64.pkg` | 双击，按提示安装，再从「应用程序」打开 |
| Debian、Ubuntu | `HailIt-<版本>-amd64.deb` 或 `-arm64.deb` | 双击，用软件中心安装，再从应用列表打开 |

打开 HailIt，浏览器里出现一张网页，点「用飞书扫码」。看到「正在运行，去飞书里给它发消息吧」就可以关掉网页了。

### 用终端

需要 Node.js `^24.22.3` 或 `>=26.13.1`。

```bash
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz setup
```

`setup` 依次做四件事：

1. 把 HailIt 装到 `~/.lark-bot/app`，后台服务运行这一份，与 npx 缓存和全局安装无关。
2. 终端显示二维码，用飞书 App 扫码创建或选择应用。扫码的人成为管理员。
3. 安装系统服务并启动。崩溃后自动重启，开机自动启动；没人登录时在不在线见[手册](MANUAL.md#12-网页开机与离开)。
4. 安装守护。机器人起不来时，它在飞书里接着回复你，见[手册](MANUAL.md#14-机器人没有回应时)。不需要就加 `--no-guardian`。

已有应用时跳过扫码：

```bash
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz setup --app-id cli_xxx --app-secret <secret> --tenant feishu
```

这时应用的所有者是管理员。

装了不止一个 agent 时，默认用找到的第一个；加 `--agent <claude-code|codex|dsh|opencode>` 指定，之后随时用 `/agent` 换。

重复运行 `setup` 是安全的：凭据保留，程序换成这次的版本。

系统服务在 Linux 上是 systemd 用户服务，macOS 上是 launchd，Windows 上是计划任务。没有 systemd 用户服务的 Linux 上，HailIt 自己看着机器人进程，退出后重启，并在登录桌面时启动；没有桌面登录的机器，开机时运行一次 `hailit service start`。这种电脑上守护要自己启动：`hailit guardian run`。

## 3. 开始使用

1. 直接说要做什么，或发「菜单」看全部功能。
2. 想换模型就发 `/model`，列出来的就是 agent 现在能用的。
3. 发 `/open ~/projects/app` 给项目建一个群，在里面说话不用 @。
4. 装了不止一个 agent 时，发 `/agent` 选这个会话用哪个。
5. agent 要问你的事会变成卡片，点「允许」「允许，这轮不再问」或「拒绝」。
6. 每做一步，手机轻轻提醒一下；不想要就发 `/steps off`。

## 4. 常用操作

| 要做的事 | 在飞书里 | 在电脑上 |
| --- | --- | --- |
| 更新 | `/upgrade` | `npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz upgrade --restart` |
| 退回上一版 | | `npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz upgrade --rollback --restart` |
| 重启 | `/restart` | `npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz service restart` |
| 看状态 | `/status` | `npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz service status` |
| 看日志 | `/doctor` 导出诊断包 | `npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz service logs -f` |
| 检查环境 | | `npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz doctor` |
| 全部带走 | | `npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz export` |
| 停用 | | `npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz leave` |

`leave` 只移除后台服务。凭据、会话和归档都在 `~/.lark-bot`，不再需要时删除这个目录。

## 5. 前台运行

```bash
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz start
```

日志以 JSON Lines 输出到终端。前台运行前先停掉同一个机器人的后台服务，两个进程同时连接会互相抢消息。

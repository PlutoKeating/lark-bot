---
title: 排障与常见问题
description: 机器人没反应、按钮点不动、模型报错时怎么办。
---

# 排障与常见问题

先发 `/status`；没有回应，再到电脑上检查。

## 机器人没有回应

在运行机器人的电脑上执行：

```bash
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz doctor
```

它会检查安装、agent 和飞书连接。再按下面的顺序看：

1. 后台服务是否在运行：`npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz service status`。
2. 电脑是否睡眠或断网。
3. 在群里是否 @ 了机器人。项目群开启免 @ 后不用，其他群只处理 @ 它的消息。
4. 你或这个群是否在白名单里，见[谁能使用](/guide/security#谁能使用)。

这样看日志：

```bash
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz service logs -n 200
```

## 机器人起不来了

安装时附带的守护进程会在机器人停掉后接管聊天。管理员在飞书或 Lark 里发 `/safemode`，进入不加载插件的安全模式，由电脑上可用的 agent 来帮忙，然后可以：

- 直接说明问题，让它帮你检查和修复。
- 发 `/safemode plugins`，查看哪些插件没有加载。
- 发 `/safemode stop`，停止正在处理的内容。
- 发 `/safemode exit`，重新启动机器人。

守护进程和机器人在同一台电脑上，电脑关机或断网时也无法回应。

## 按钮点了没反应

消息正常而所有按钮都没反应，通常是应用没有启用卡片回调。在开发者后台打开这个应用，进入“事件与回调”，在“回调配置”里添加 `card.action.trigger`，然后创建版本并发布。

只有某一张卡片没反应，可能是它已经处理过或过期了，用最新的卡片即可。

## 看不到表情或快捷命令

用自己的应用时，可能缺少权限。需要哪些见[手册](https://github.com/PlutoKeating/lark-bot/blob/main/docs/MANUAL.md)。改完权限要发布新版本才生效，然后重启一次机器人。

## 二维码扫不出来

把终端窗口拉大，让二维码完整显示，再重新运行。已经有应用时，可以[跳过扫码](/guide/quickstart#安装并扫码)。

## 任务停在一半

- 卡片显示等待时，看看有没有没处理的提问或审批。
- 一段时间没有进展，任务会自动停止，默认 5 分钟。可以在控制台“设置”里调长。
- 电脑重启或程序崩溃后，还没开始的任务会自动继续；已经开始的标为中断并告诉你，发“继续”接着做，也可以发 `/jobs` 查看和重试。
- 任务失败时你的话还留着，在失败的卡片上点“再试一次”就行。

## 模型报错

先在电脑上直接用这个 agent 说一句话。那里也报错，就在 agent 里重新登录或换 key；那里正常，就在飞书发 `/model` 换一个模型再试。

发图片时出错，请换成支持图片的模型。

## 需要服务器或公网地址吗

不需要。你的电脑主动连接飞书或 Lark，家里和公司的普通网络都可以用。

## 代码会发到哪里

代码留在你的电脑上。为完成任务读取的内容会发给你选择的模型服务，聊天内容经过飞书或 Lark。这些都不经过我们的服务器。只有两件事会用到我们的服务：你接上 JellIt 后，交来的事和进度经我们的中转传递，内容是密文；你主动写好并发送的反馈，发到我们的反馈服务。详见[隐私政策](/privacy)。

## 反馈问题

管理员发 `/doctor`，会得到一份去除敏感信息的诊断包。检查内容后，在 [GitHub Issues](https://github.com/PlutoKeating/lark-bot/issues) 描述你做了什么、看到了什么。

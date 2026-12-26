---
title: 命令速览
description: HailIt 在聊天和终端里可以使用的命令。
---

# 命令速览

大多数操作可以在控制台里点按钮完成，发“菜单”就能打开；这里供你查找命令。

命令直接发在聊天里，普通群里先 @ 机器人，项目群里不用。方括号里的内容可以省略，竖线表示任选一个。发 `/help` 可以看到你所用版本的完整清单。

## 最常用

| 命令 | 作用 |
| --- | --- |
| `/menu` | 打开控制台，直接发“菜单”也可以 |
| `/new` 或 `/reset` | 开始新会话 |
| `/stop` | 停止当前会话里的任务 |
| `/status` | 看一眼当前状态：在忙什么、项目目录、模型、上下文用量 |
| `/help` | 显示全部命令 |

## 会话

| 命令 | 作用 |
| --- | --- |
| `/compact` | 把较早的对话压缩成摘要，腾出上下文 |
| `/resume` | 查看最近的上下文 |
| `/retention [N\|default]` | 设置会话保留多少条消息 |
| `/archive [备注]` | 归档并导出当前会话 |
| `/archive list` | 列出归档 |
| `/archive send <编号>` | 重新发送某份归档 |
| `/archive clean` | 按保留规则清理归档 |

## 项目目录

| 命令 | 作用 |
| --- | --- |
| `/open [项目名或路径]` | 打开项目：进入它的群，没有就建一个 |

## 任务

| 命令 | 作用 |
| --- | --- |
| `/goal <目标>` | 让 agent 一轮接一轮推进，直到目标完成 |
| `/goal` | 查看目标进度 |
| `/goal pause\|resume\|clear` | 暂停、继续或清除目标 |
| `/goal edit <目标>` | 修改目标 |
| `/replies busy steer\|queue\|interrupt` | 任务进行中的消息：插入、排队或打断 |
| `/replies [show\|default\|set …]` | 查看或设置回复的合并、频率和去重 |
| `/steps [on\|off]` | 每做一步，手机轻轻提醒一下 |
| `/density [compact\|standard\|detailed]` | 过程卡显示多少内容 |
| `/concurrency [N\|default]` | 同时运行多少个任务 |
| `/timeout [N\|off\|default]` | 多少分钟没有进展就停止 |
| `/jobs` | 查看任务记录 |
| `/jobs show <消息ID>` | 查看一条任务 |
| `/jobs retry <消息ID>` | 重试失败或中断的任务 |
| `/ask <问题>` | 发一张提问卡 |

`/replies` 的设置只有管理员、群主或群管理员能改。

## Agent、模型和角色

| 命令 | 作用 |
| --- | --- |
| `/agent` | 打开卡片选择由哪个 agent 来做 |
| `/agent use <agent>` | 换掉当前会话的 agent，聊天记录会带过去 |
| `/agent reset` | 当前会话跟随默认 |
| `/agent default <agent>` | 设默认 agent（管理员） |
| `/model` | 打开模型卡片：切换模型，设默认（管理员）。`/config` 打开同一张 |
| `/model use <模型>` | 切换当前会话的模型 |
| `/model default <模型>` | 设默认模型（管理员） |
| `/role list\|show\|set\|clear\|save\|remove …` | 管理角色，保存和删除需要管理员 |

所有人都可以更换当前会话的 agent 和模型。修改默认 agent 和默认模型需要管理员。

## 权限

| 命令 | 作用 |
| --- | --- |
| `/permission [ask\|allow\|deny\|bypass\|default] [global]` | 查看或设置权限，加 `global` 修改全局默认 |
| `/invite user\|admin\|group <ID>` | 允许用户或群使用，或添加管理员 |
| `/invite list` | 查看谁能用，以及放行了哪些群 |
| `/invite remove user\|group <ID>` | 从白名单移除，或收回对一个群的放行 |
| `/isolation [group\|topic\|member]` | 群内会话按全群、话题或成员划分 |

除查看外，这些命令都需要管理员。各选项的含义见[安全与权限](/guide/security)。

## 提醒和通知

| 命令 | 作用 |
| --- | --- |
| `/notifications [show\|on …\|off\|default]` | 设置当前会话的提醒 |
| `/channels list\|show\|add\|remove\|enable\|disable …` | 管理其他应用的通知渠道（管理员） |
| `/notify list` | 列出机器人认识的会话 |
| `/notify <会话> <内容>` | 给另一个会话发消息（管理员） |

## 维护

| 命令 | 作用 |
| --- | --- |
| `/memory [connect]` | 接上 GleanIt，让 agent 记得你（接上需管理员） |
| `/jellit [off]` | 接手你在 JellIt 里点过头的事（私聊，管理员） |
| `/experience` | 说说用得怎么样 |
| `/version` | 查看当前版本和最新版本 |
| `/upgrade` | 检查并确认更新（管理员） |
| `/restart` | 重启机器人，完成后会告诉你（管理员） |
| `/doctor` | 导出去除敏感信息的诊断包（管理员） |
| `/language …` | 设置提示语言和回答语言，修改需要管理员 |

`/safemode` 只在机器人停掉、守护进程接管后有效，见[排障](/guide/troubleshooting)。

## 终端命令

在运行机器人的电脑上执行，每条前面加 `npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz`：

| 命令 | 作用 |
| --- | --- |
| `setup` | 安装 |
| `upgrade` | 更新，加 `--restart` 立即重启生效，加 `--check` 只查看有没有新版本，`--rollback` 退回上一版 |
| `doctor` | 检查安装和连接 |
| `service install\|status\|logs\|restart\|stop\|start\|uninstall` | 管理后台服务 |
| `guardian install\|status\|logs\|restart\|stop\|uninstall` | 管理守护进程 |
| `open` | 打开本机网页 |
| `export [文件]`、`import <文件>` | 会话和设置全部带走，再放回来 |
| `before-login on\|off\|status` | 是否随电脑启动，不等人登录 |
| `leave` | 停掉并移除后台服务，会话和设置留下 |
| `bot add\|list\|status\|remove` | 管理更多机器人 |

参数细节见[完整手册](https://github.com/PlutoKeating/lark-bot/blob/main/docs/MANUAL.md)。

# 安全说明 · Security

lark-bot 让飞书 / Lark 里的人指挥你电脑上的 coding agent。能用机器人的人，就能让 agent 以你的身份读写文件、执行命令。

## 谁能用

- 扫码创建应用的人是管理员。`/invite` 管理白名单；白名单非空时，消息、卡片按钮和机器人菜单都校验它。
- 没有白名单时，私聊默认开放；`LARK_BOT_ACCESS_DEFAULT_DENY=1` 改为拒绝。
- 权限、白名单、通知渠道、更新、重启和诊断只有管理员能操作。agent 代为执行时，按批准人或本轮发言者中权限最低的人校验。
- 不属于任何项目的群需要 @ 机器人。过期消息（默认 10 分钟）不处理。
- 机器人之间只接受本机登记过的机器人真实 @，连续交接有上限。

## agent 能做什么

- 默认策略 `ask` 逐次审批。`bypass` 关闭全部检查，只在信任全部会话成员时使用。
- 审批卡的内容对群成员可见，涉及敏感命令时用私聊。
- `lark_send_file` 只发送项目目录、本会话归档和日志目录内的普通文件，解析真实路径后校验，默认上限 20 MiB。

## 数据

- 飞书应用凭据以明文保存在 `~/.lark-bot/config.json`（0600），服务的环境快照也是 0600；Windows 上用 `icacls` 限制为当前用户。
- 在 `/provider` 卡片里填的模型密钥经飞书送到你的电脑，直接交给 agent 的凭据库；lark-bot 不留副本、不写日志，也不交给模型。
- agent 执行的命令看不到机器人的凭据，也看不到 agent 服务的密码和令牌。
- 对话与任务保存在本机 `~/.lark-bot/profiles/`。数据只在本机、飞书 / Lark 与 agent 使用的模型服务之间流转；配置了外部通知渠道时，提醒内容也会发给它。没有遥测。
- 日志、卡片和诊断包对常见的密钥格式脱敏。脱敏按格式识别，请不要在聊天里发送密钥。
- 工具端点只监听 `127.0.0.1`，使用每次启动随机生成的令牌。

## 分发

唯一的 npm 包是 `lark-bot`，唯一的仓库是 <https://github.com/PlutoKeating/lark-bot>。本项目不提供可执行安装包。每个 Release 附件带 `.sha256` 校验文件。

## 报告漏洞 · Reporting

请通过 GitHub Security Advisory 私下报告，不要公开 issue。 Please report vulnerabilities privately through a GitHub Security Advisory.

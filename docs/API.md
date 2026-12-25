# 接口

lark-bot 以命令行程序发布，不导出可引用的模块。本文列出命令行、本地文件和适配器契约。

## 1. 命令行

| 命令 | 作用 |
| --- | --- |
| `lark-bot setup` | 安装程序、建立飞书应用、安装并启动后台服务 |
| `lark-bot start` | 前台运行 |
| `lark-bot doctor` | 检查配置、目录、agent 与服务 |
| `lark-bot upgrade [--check]` | 安装最新版本并重启后台运行的机器人；`--check` 只查询 |
| `lark-bot service install\|start\|status\|restart\|stop\|uninstall\|logs` | 管理后台服务 |
| `lark-bot bot add\|list\|status\|remove` | 管理多个机器人 |

`setup`、`start`、`doctor` 接受 `--profile`（默认 `default`）、`--workspace`、`--app-id`、`--app-secret`、`--tenant`。环境变量见 [`.env.example`](../.env.example)。

出错时信息写到 stderr，退出码为 1。

## 2. 本地文件

根目录是 `~/.lark-bot`，由 `LARK_BOT_HOME` 改变；路径集中在 `src/config/app-paths.ts`。含凭据或对话的文件权限为 0600。

| 路径 | 内容 |
| --- | --- |
| `config.json` | 每个机器人的飞书凭据、白名单与偏好 |
| `fleet.json`、`handoffs.json` | 本机的机器人与它们之间的交接计数 |
| `app/` | 后台服务运行的程序 |
| `agents/<agent>/` | agent 适配器的状态 |
| `service/<名>.env`、`.json`、`.intent.json` | 服务的环境快照、元数据与期望状态 |
| `profiles/<名>/sessions.json` | 会话记录：`agent`、会话 ID、对话与用量，按 scope 与目录保存 |
| `profiles/<名>/agents.json` | 每个会话选的 agent、默认 agent，以及每个 agent 的模型选择 |
| `profiles/<名>/jobs.json` | 任务账本 |
| `profiles/<名>/update.json` | 进行中的更新，重启后据此报告结果 |
| `profiles/<名>/archives/` | 归档，独立的 Git 仓库 |
| `profiles/<名>/logs/service.log` | 后台服务日志（JSON Lines） |

## 3. agent 适配器

`src/adapters/types.ts` 是契约，注释以源码为准。怎么写一个见 [适配器指南](ADAPTERS.md)。

`AgentDefinition` 是登记表 `AGENTS`（`src/adapters/index.ts`）里的一行：`id`、`name`、`homepage` 与 `create(options)`。`options` 带可执行文件、状态目录、停止宽限期与 MCP 端点。

`AgentAdapter` 必须实现：

| 成员 | 作用 |
| --- | --- |
| `checkAvailability()` | 装没装、什么版本，不能用时说明原因 |
| `run(options)` | 执行一轮，返回事件流、`steer()`、`stop()` 与 `waitForExit()` |
| `newSessionId()`、`canResume(id)` | 生成这个 agent 接受的会话 ID；能不能续接某个会话 |
| `toolCallSession(meta)` | 从工具调用的元数据里取出所属会话 |
| `onFollowUp(listener)` | agent 自行开始的轮次 |
| `refreshPermissions()` | 让权限变化对打开的会话生效 |
| `providers` | `ProviderManager`：服务商、模型、密钥与默认模型的查询和修改，写进 agent 自己的配置与凭据库 |
| `selectModel(id, route)` | 运行中换模型 |
| `dispose()` | 停掉它启动的一切 |

可选，没有实现时对应功能不出现：

| 成员 | 作用 |
| --- | --- |
| `nativeCommand()` | `/compact`、`/goal`；压缩量与目标进度以结构化字段返回 |
| `pauseGoals()` | `/stop` 暂停两轮之间的目标 |

## 4. 提供给 agent 的工具

`src/notify/tool-server.ts` 在 `127.0.0.1` 的随机端口提供 MCP 端点，令牌每次启动重新生成；`src/notify/tools.ts` 定义工具，agent 看到的名字带 `lark_` 前缀。

| 工具 | 作用 |
| --- | --- |
| `lark_notify` | 发消息到当前或其他已知会话 |
| `lark_ask_user` | 发提问卡并等待回答 |
| `lark_request_plan_approval` | 把完整计划发到会话并等待批准 |
| `lark_request_secret` | 请管理员在安全表单里填密钥，agent 看不到值 |
| `lark_send_file` | 把文件发回当前会话 |
| `lark_manual` | 渠道的安装、配置与诊断说明，以及全部命令 |
| `lark_settings` | 读取设置、可选项与命令用法 |
| `lark_configure` | 执行一条或多条设置命令 |
| `lark_start_task` | 在本项目或其他项目另开话题 |

使用指引在 `src/notify/agent-guidance.ts`，随 MCP 下发。

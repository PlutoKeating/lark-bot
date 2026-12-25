# 架构

设计决定与取舍见 [0001 独立进程，接多种 coding agent](design/0001-standalone-multi-agent.md) 与 [0002 所有 agent 都是后端](design/0002-agents-as-backends.md)。本文说明代码怎么分工。

```
系统服务 ── lark-bot start --profile <名>
                │
飞书 ── bridge/ ┼── commands/、card/        命令与卡片
                ├── bot/、session/、workspace/   状态
                │
                ├── agents/hub.ts ─┬─ adapters/opencode/ ── opencode serve ─┐
                │                  └─ adapters/dsh/ ─────── dsh ───────────┤
                └── notify/（MCP 工具端点，127.0.0.1）◀─────────────────────┘
```

## 目录

| 目录 | 职责 |
| --- | --- |
| `src/cli.ts`、`src/cli/commands/` | 命令行；`run.ts` 组装并运行一个机器人 |
| `src/bridge/` | 飞书通道、消息路由、任务执行（`run-flow.ts`）、过程展示、插话、重启后恢复 |
| `src/commands/` | 飞书里的命令；`catalog.ts` 是唯一清单 |
| `src/card/` | 卡片；按钮和分栏只在 `kit.ts` 里构造 |
| `src/adapters/` | agent 接口（`types.ts`）、登记表（`index.ts`）、共用工具箱（`kit/`）与每个 agent 的实现，写法见 [适配器指南](ADAPTERS.md) |
| `src/agents/` | `hub.ts` 持有全部 agent 并决定会话用哪个；`choices.ts` 保存人的选择；`models.ts` 把用户写的模型名解析成服务商和模型 |
| `src/notify/` | 提供给 agent 的工具、提醒与外部通知渠道 |
| `src/bot/` | 运行中的任务、审批、提问、权限、角色、队列与任务账本 |
| `src/session/`、`src/workspace/` | 会话记录与归档；项目与项目群 |
| `src/service/` | systemd、launchd、Windows 计划任务 |
| `src/upgrade/` | 查询新版本、安装与重启后报告 |
| `src/onboard/` | 扫码建应用、补权限、同步 `/` 面板 |

## 一条消息的经过

1. `bridge/channel.ts` 收到事件，校验新鲜度、白名单与 @，算出 scope（私聊、群、话题或成员），再判断是命令、对提问的回答，还是任务。
2. 任务先写入 `jobs.json`。同一 scope 有任务在跑时，按设置插话、排队或打断。
3. `agents/hub.ts` 给出这个 scope 的 agent，`bridge/run-flow.ts` 按 scope 与目录续接会话，调用 `AgentAdapter.run()`，把事件交给 `run-presenter.ts` 展示。
4. 审批与提问由 agent 通过 `onApprovalRequest`、`onUserQuestion` 提出，发成卡片，等人处理时空闲计时暂停。要不要问只由飞书里的权限决定：OpenCode 启动时带上 `experimental.tool.auto` 策略，全局装的插件（例如 Ultra Code）不会替人放行；项目自己的配置若写了相反的策略，以项目为准。
5. agent 自行继续的轮次（后台任务完成、目标续跑）从 `onFollowUp` 进来，发回原会话。

## 约束

- `src/bridge/`、`src/card/`、`src/commands/` 不按 agent 的名字分支。可选能力是适配器上的可选方法，没有实现就不提供。
- 会话记录带 `agent` 字段，由哪个 agent 做按“会话 → 所在群 → 默认”决定。换了 agent，下一条消息开新会话，聊天记录随提示带过去。
- 密钥归 agent 保存。飞书卡片里填的 key 直接交给适配器的 `services`，不进状态文件、日志和模型上下文。
- 一次任务包含它派出的子代理：子代理还在跑，任务就没有结束，`/stop` 一起停。
- 工具端点只监听 `127.0.0.1`，令牌每次启动重新生成。调用属于哪个会话由适配器的 `toolCallSession()` 从请求元数据里取。

## 服务与更新

- 后台服务运行 `~/.lark-bot/app/node_modules/lark-bot/dist/cli.js`。崩溃重启与开机自启都由操作系统负责。
- 安装写到 `app.next`，新版本能启动之后才与 `app` 交换；失败或中断时原版本不动。同一时间只有一个安装。
- 飞书里的 `/upgrade`：管理员确认 → 当前进程下载安装 → 写 `update.json` → 重启自己 → 新进程比对版本并报告结果。
- 进程无法等到自己被重启，所以 `/restart` 与 `/upgrade` 派出一个短命进程来执行重启；当前进程收到停止信号后立即退出，不等它。
- `service stop` 记录用户的意图，更新后不会把停掉的机器人重新拉起来。

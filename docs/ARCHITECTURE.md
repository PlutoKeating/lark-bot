# 架构

设计决定与取舍见 [0001 独立进程，接多种 coding agent](design/0001-standalone-multi-agent.md) 、[0002 所有 agent 都是后端](design/0002-agents-as-backends.md) 、[0004 接入电脑上已经装好的 agent](design/0004-installed-agents-over-acp.md) 与 [0005 HailIt：可靠的手](design/0005-hailit.md)。本文说明代码怎么分工。

```
系统服务 ─┬─ hailit start --profile <名>     机器人
          └─ hailit guardian run            守护：机器人倒下时接管飞书
                │
飞书 ── bridge/ ┼── commands/、card/        命令与卡片
                ├── bot/、session/、workspace/   状态
                │
                ├── agents/hub.ts ─┬─ adapters/opencode/ ── opencode serve ─┐
                │                  ├─ adapters/dsh/ ─────── dsh ───────────┤
                │                  └─ adapters/acp/ ─ acpx ─ claude、codex ┤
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
| `src/agents/` | `hub.ts` 持有全部 agent 并决定会话用哪个；`choices.ts` 保存人的选择；`models.ts` 保存 agent 报告的模型列表，把用户写的模型名对应到服务商和模型 |
| `src/notify/` | 提供给 agent 的工具、提醒与外部通知渠道 |
| `src/bot/` | 运行中的任务、审批、提问、权限、角色、队列与任务账本 |
| `src/session/`、`src/workspace/` | 会话记录与归档；项目与项目群 |
| `src/service/` | 后台服务：systemd、launchd、Windows 计划任务，以及没有 systemd 用户服务时的 `portable.ts` |
| `src/guardian/` | 守护：心跳、判死、接管与交还、安全模式、更新交接 |
| `src/upgrade/` | 查询新版本、安装、回滚、重启与重启后报告 |
| `src/desktop/` | 本机网页：扫码、停下、导出、离开。只听 `127.0.0.1`，凭一次性邀请进入，没人看就退出 |
| `src/transfer/` | 全部带走：把数据目录里属于人的部分存成一个文件，再放回去 |
| `src/jellit/` | 接 JellIt 的活：配对、加密、长轮询中转、点头与回报 |
| `scripts/package.mjs`、`packaging/` | 三个系统的安装包，自带 Node |
| `packages/lark-bot/` | 旧包名，只把旧命令和旧服务接到 `hailit` |
| `src/onboard/` | 扫码建应用、补权限、同步 `/` 面板 |

## 一条消息的经过

1. `bridge/channel.ts` 收到事件，校验新鲜度、白名单与 @，算出 scope（私聊、群、话题或成员），再判断是命令、对提问的回答，还是任务。
2. 任务先写入 `jobs.json`。同一 scope 有任务在跑时，按设置插话、排队或打断。
3. `agents/hub.ts` 给出这个 scope 的 agent，`bridge/run-flow.ts` 按 scope 与目录续接会话，调用 `AgentAdapter.run()`，把事件交给 `run-presenter.ts` 展示。
4. 审批与提问由 agent 通过 `onApprovalRequest`、`onUserQuestion` 提出，发成卡片，等人处理时空闲计时暂停。问什么由 agent 按人给它的配置决定；`/permission` 只决定怎样回答。「这轮不再问」记在这一轮上，轮次结束就清掉。
5. 每一步经 `notify/step-nudges.ts` 更新到那个人的「正在做」卡片，由飞书轻轻提醒；它不发消息。
6. 群和话题用另一个 agent 进程，环境里带 `GLEANIT_MANAGED_RUN`，GleanIt 因此不带出也不记录私人记忆（`adapters/kit/by-audience.ts`）。
7. agent 自行继续的轮次（后台任务完成、目标续跑）从 `onFollowUp` 进来，发回原会话。

## 约束

- `src/bridge/`、`src/card/`、`src/commands/` 不按 agent 的名字分支。可选能力是适配器上的可选方法，没有实现就不提供。
- 会话记录带 `agent` 字段，由哪个 agent 做按“会话 → 所在群 → 默认”决定。换了 agent，下一条消息开新会话，聊天记录随提示带过去。
- agent 的登录、服务商、key 和配置归 agent 自己管，机器人不改；安装后台服务时，agent 需要的环境变量（包括终端里已有的 `*_API_KEY`）随环境快照保存，因为服务读不到终端的设置。换模型是随每次任务带上的选择。机器人自己的密钥只有飞书的 App Secret 和通知渠道的凭据。
- 一次任务包含它派出的子代理：子代理还在跑，任务就没有结束，`/stop` 一起停。
- 工具端点只监听 `127.0.0.1`，令牌每次启动重新生成。调用属于哪个会话由适配器的 `toolCallSession()` 从请求元数据里取。

## 服务

- 后台服务从固定的入口 `~/.lark-bot/lark-bot/dist/cli.js` 启动 `~/.lark-bot/app` 里装好的那份；退回改名前的 lark-bot 版本，或更新换目录时断电，它都能找到能用的一份。路径用旧名，0.2 的守护才认得出机器人。从 lark-bot 升级上来的服务仍指向旧路径，那里留有一个转发入口，所以服务名、数据目录和环境变量都不用改。有 systemd 用户服务、launchd 或计划任务时，由它们负责崩溃重启与开机自启。
- 没有 systemd 用户服务的 Linux（容器、WSL、OpenRC 等）由 `hailit service-supervise` 托管：进程退出后等 5 秒重启，连续失败时逐次加倍，最多等 30 秒；登录桌面时从 `~/.config/autostart` 自启。元数据记住装的是哪一种，之后一直用它。
- 环境快照 `service/<名>.env` 收下 `LARK_BOT_*`、`PATH`、`HOME`，以及各 agent 用 `AgentDefinition.serviceEnv` 声明的变量。
- `service stop` 把意图写进 `service/<名>.intent.json`，守护与更新都不会把停掉的机器人拉起来。
- 同一个机器人只运行一个进程：安装或启动服务时发现前台进程在跑就报错；那是守护拉起的，就由服务接手。

## 守护

守护是单独的进程（`guardian run`），每台电脑一个，看守一个机器人。它的意义在于：机器人起不来的时候，人仍然能从飞书里把它修好。

- 机器人每 5 秒写 `profiles/<名>/guardian/heartbeat.json`，带上飞书通道的状态。守护每 2 秒看一次。心跳停了 15 秒且进程不在，或者进程还在但心跳停了 120 秒，才算倒下。
- 飞书的长连接同一时间只由一个进程持有。守护先重启机器人（有后台服务就通过服务，冷却 60 秒，给 15 秒就绪），起不来才接管；机器人恢复心跳后，守护立即断开并交还。从没见过机器人在线，或心跳还新鲜时，守护保持安静。
- 接管后只听管理员的话。`/safemode` 启动安全模式：agent 只带自身核心，不加载插件，用来修电脑上的问题。怎样以最小配置启动由 agent 自己实现（`AgentDefinition.safeMode`），`src/guardian/` 不认识具体 agent。先试默认 agent，不行再试其他的。
- 状态存在 `~/.lark-bot/guardian.json`。守护重启后沿用它看守的机器人。

## 更新

- 安装写到 `app.next`，新版本能启动之后才与 `app` 交换；失败或中断时原版本不动。同一时间只有一个安装。
- 飞书里的 `/upgrade`：管理员确认 → 写 `profiles/<名>/update.json` → 派出独立进程 `guardian-update-worker` → 它安装新版本，再用新版本运行 `upgrade --restart`，更新守护并重启机器人 → 新进程在通道就绪后比对版本，回到原会话报告结果。systemd 重启机器人时会把更新进程一起停掉，所以重启放在最后，结果由新进程自己判断。
- 命令行 `upgrade` 走同一套安装与重启，重启本机所有机器人。每次更新前的版本记在 `upgrade-state.json`，`upgrade --rollback` 装回去。
- 安装或启动检查失败时原版本继续运行。新版本装好后才崩溃的，由守护接管飞书，再用 `upgrade --rollback --restart` 回到上一版。
- 进程无法等到自己被重启，所以 `/restart` 派出一个短命进程来执行重启；当前进程收到停止信号后立即退出，不等它。

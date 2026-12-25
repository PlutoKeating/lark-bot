# 适配器指南

一个 agent 对应 `src/adapters/<id>/` 一个目录。机器人的其他部分只认识 `src/adapters/types.ts` 里的接口，接入新的 agent 不改它们。

## 接入前先确认

agent 要能被别的程序驱动。逐条对照，缺一条就先找它的办法，找不到就不接：

| 需要 | 用来做什么 |
| --- | --- |
| 按会话 ID 开始与续接 | 每个群、每个话题一个会话，机器人重启后接着聊 |
| 逐条送出文字和工具调用 | 过程卡片 |
| 执行中途收下一条消息 | 插话 |
| 停止一轮，连同它派出的子代理 | `/stop` |
| 由外部回答审批与提问 | 审批卡、提问卡 |
| 连接 MCP 服务，并能认出一次调用属于哪个会话 | 发文件、派活、改设置等机器人的工具 |
| 列出服务商与模型，写入密钥，按会话指定模型 | `/config` |

优先用 agent 自己的服务接口或 SDK。解析终端画面不算能被驱动。

## 步骤

1. 在 `src/adapters/<id>/` 实现 `AgentAdapter`，从 `index.ts` 导出一个 `AgentDefinition`。`id` 会写进会话记录，定下就不再改。
2. 在 `src/adapters/index.ts` 的 `AGENTS` 里加上它。命令、卡片、安装与体检都从这张表读。
3. 写 `test/contract/<id>.contract.test.ts`，告诉接口测试怎样给它一个临时的家目录、它的工具叫什么，然后跑通。
4. 只有它才有的行为写进 `test/e2e/<id>.e2e.test.ts`。
5. 更新 `README.md`、`docs/site/docs/guide/agents.md` 与英文版里的支持列表。

`id` 是 `foo` 时，可执行文件可以用环境变量 `LARK_BOT_FOO_COMMAND` 指定，不用写代码。

## 共用工具箱

`src/adapters/kit/`：

| 文件 | 内容 |
| --- | --- |
| `activity.ts` | `RunActivity`：一个会话里正在进行的工作。处理事件流、插话的送达与撤回、停止与结束 |
| `event-channel.ts` | 把推送来的事件变成可以逐个读取的流 |
| `command.ts` | 检查命令行 agent 装没装、什么版本；去掉机器人设置之后的环境变量 |
| `errors.ts` | 把未知错误变成一句话 |
| `address.ts` | 整理人粘贴的接口地址，给自定义服务商起 ID |
| `model-listing.ts` | 向一个地址要它现在提供的模型 |
| `model-catalog.ts` | 公开目录 models.dev：模型能不能看图、哪些厂商最常用。`model-makers.json` 是连不上时用的副本，发版前跑 `pnpm refresh:makers` |

两个以上适配器需要同一段逻辑时放进来，只有一个用到就留在它自己的目录。

## 必须做到

- 构造适配器不启动任何东西；第一次用到时才启动 agent，`dispose()` 停掉它。
- 一轮从开始到 `done` 或 `error` 恰好结束一次，包括它派出的子代理。
- 审批与提问只由 `onApprovalRequest`、`onUserQuestion` 决定。agent 自己的配置或插件不能替人放行。
- 环境变量用 `agentEnvironment()`，机器人的凭据不能被 agent 的命令看到。
- key 直接交给 agent 自己的凭据库，不写日志、不回显；被拒绝时当场说明。
- 工具调用用 `toolRisk()` 标出风险后交给 `onApprovalRequest`，拒绝理由用 `policyDenialText()` 原样交给模型。
- 不支持的能力就不实现对应的可选方法，界面会自己收起。

## 安全模式与后台环境

`AgentDefinition` 上两个可选成员，机器人倒下时和装后台服务时用到：

- `diagnose(options)`：给 `doctor` 的几行，说明人装在 agent 里的插件有哪些真正载入、没载入的原因。
- `safeMode(options)`：机器人起不来时，守护用它启动 agent 来修电脑。`start()` 以最小配置启动，去掉人装的插件与扩展，保留模型与登录信息，并在返回之前证明能用；有更简单的备用运行方式就自己退回去，把差别写进 `note`。失败时抛出人能照着处理的原因，不留下进程。审批照常问人。`extensions()` 列出被去掉的扩展，每条一行，不带可能含密钥的参数。守护没有工具端点，所以 `options` 里没有它。
- `serviceEnv(env)`：agent 依赖哪些终端变量，例如服务商的 key 与配置目录。后台服务不从终端启动，安装时按这些名字把值带走。

OpenCode 的实现在 `src/adapters/opencode/safe-mode.ts`。

## 接口测试

```bash
LARK_BOT_E2E=1 pnpm vitest run test/contract/<id>
```

`test/contract/agent-contract.ts` 用真实安装的 agent 和一个本地假模型跑完整的一套：续接、审批、提问、插话、停止、子代理、工具调用、凭据隔离、崩溃恢复。假模型按提示里的指令行事，所以不需要网络和 key，结果也稳定。全部通过才能写进支持列表。

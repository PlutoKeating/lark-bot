# 0004 接入电脑上已经装好的 agent

## 目标

人的电脑上已经有能用的 agent：装好了，登录了，模型也选好了。lark-bot 找到它，让它一直连着飞书。登录、模型和 key 都沿用 agent 自己的。

## 决定

1. **走 ACP（Agent Client Protocol，编辑器驱动 agent 的公开协议）。** 官方登记册里有 46 个 agent。多数 agent 自带 ACP 入口，Codex 与 Claude Code 用协议组织维护的连接件。
2. **客户端用 `acpx/runtime`，不自己写协议。** 它负责启动进程、会话续接、插话、停止、审批回调和识别已安装的 agent。它还没到 1.0，所以锁定确切版本，升级时跑接口测试。
3. **只启动人自己装的那一份。** 用 `CODEX_PATH`、`CLAUDE_CODE_EXECUTABLE` 指向已安装的程序。没装就显示没装，不临时下载 agent。
   连接件不写进 `package.json`：它们的依赖会带上约 700 MB 的 agent 副本。第一次用到某个 agent 时，把它的连接件装进该 agent 的状态目录，锁定版本并省略可选依赖，Codex 约 19 MB，Claude Code 约 82 MB。
4. **一个适配器 `src/adapters/acp/`，每个 agent 一行登记。** 登记写 `id`、名称、主页、怎样找到程序、不询问的模式叫什么。
5. **会话 ID 由 lark-bot 起，用作 `acpx` 的 `sessionKey`。** agent 自己的会话 ID 由 `acpx` 对应和保存。机器人的 MCP 工具按会话给出连接信息，由此认出一次调用属于哪个会话。
6. **权限照人在 agent 里配的来。** 会话停在人自己设的模式里，agent 要问时请求交给 `onApprovalRequest`，机器人不改模式，也不替它多问。只有打开“全部放行”才换成不询问的模式；换之前把原来的模式记在状态目录的 `bypassed.json`，关掉时换回去，中途重启也一样。`acpx` 默认不让 Claude Code 读用户级设置，适配器用 `ACPX_CLAUDE_INCLUDE_USER_SETTINGS=1` 打开，否则人配的权限与模型不生效。
   Codex 在人什么都没配时，用的是连接件自己的默认（工作区内可写，越界的请求先自动审查）。
7. **agent 的提问变成卡片。** ACP 的表单请求转成 `onUserQuestion`；“用自己的话回答”的附加字段并进同一道题。Codex 只在计划模式里提问，除非人在它的配置里打开 `default_mode_request_user_input`。
8. **机器人自己的工具不再重复询问。** 只认连接件给出的标记（Claude Code 的 `_meta.claudeCode.mcpServer`，Codex 的 `is_mcp_tool_approval` 加上连接件写的服务器名），不认标题与参数，那些内容模型可以随意写。
9. **群聊与私聊各用一个 agent 进程。** 群聊的进程带 `GLEANIT_MANAGED_RUN`，GleanIt 因此不自动带入往事，也不记录；Claude Code 在群里拿不到 GleanIt 的工具。
10. **没有服务商管理。** 这类 agent 只提供模型列表与切换。
11. **OpenCode 与 dsh 保留现有适配器。** 它们已经覆盖子代理、目标和服务商管理，换成 ACP 会丢功能。

## 实测（2026-12-26，Linux，Codex 0.180.0 与 Claude Code 2.1.358）

`LARK_BOT_E2E=1 pnpm vitest run test/contract` 用真实的 agent 程序、隔离的家目录和本机的假模型跑完整的接口契约，两家都通过全部 23 项：审批、提问、插话、停止、重启后续聊、子代理、机器人工具、换模型、压缩、进程意外退出后恢复。没有用到任何人的订阅。

CodeBuddy Code 2.192.0 握手通过，新会话要求登录；WorkBuddy 5.11.6 自带的命令行不接受标准输入输出的 ACP。两者都不在支持列表里。

## 已知限制

- 拒绝一次审批后，Claude Code 只告诉模型“用户拒绝了”，Codex 直接结束这一轮。人写的拒绝理由传不过去，再发一条消息说明即可。
- Codex 的子代理在主代理没有等它时会继续跑；这一轮结束后它再要求审批会被拒绝。
- 公开发布前核对 Anthropic 与 OpenAI 对“第三方产品沿用订阅登录”的条款。
- Windows 与 macOS 上的程序查找和进程结束只有代码，没有在那两个系统上跑过。

# 用户手册

安装见 [快速开始](QUICK_START.md)。

## 1. 飞书里的命令

飞书里发 `/help` 得到同一份清单，它以 `src/commands/catalog.ts` 为准。

| 命令 | 作用 |
| --- | --- |
| `/menu` | 打开控制台卡片（直接发「菜单」也可以） |
| `/new` `/reset` `/clear` | 开始新会话 |
| `/open` `/cd` | `[<项目名或目录>]` — 打开项目：进入它的群，没有就建一个 |
| `/status` | 看一眼当前状态：在忙什么、项目目录、模型、上下文用量 |
| `/jobs` | `[show <消息ID>\|retry <消息ID>]` — 对账并重试任务 |
| `/version` | 查看当前与最新版本 |
| `/upgrade` | 检查并确认机器人自更新（管理员） |
| `/restart` | `[now]` — 重启机器人，`now` 跳过确认（管理员） |
| `/doctor` | 生成脱敏诊断包（管理员） |
| `/resume` | 查看当前会话最近上下文 |
| `/compact` | 把较早的对话压缩成摘要，腾出上下文 |
| `/goal` | `[<目标>\|edit <目标>\|pause\|resume\|clear]` — 让 agent 持续推进到目标完成 |
| `/stop` | 终止当前 scope 的任务 |
| `/timeout` | `[N\|off\|default]` — 查看或设置空闲超时 |
| `/concurrency` | `[N\|default]` — 查看或设置 scope 并行数 |
| `/permission` | `[ask\|allow\|deny\|bypass\|default] [global\|scope]` — 权限；`bypass` 全部放行（设置需管理员） |
| `/isolation` | `[group\|topic\|member]` — 群会话隔离（设置需管理员） |
| `/role` | `list\|show\|set\|clear\|save\|remove …` — 管理角色 |
| `/notify` | `<scope\|chatId> <text>` / `list` — 跨会话通知（发送需管理员） |
| `/notifications` | `[show\|off\|on …]` — scope 提醒策略（支持 `sinks=`） |
| `/channels` | `list\|show\|add\|remove\|enable\|disable …` — 管理出站通知渠道（管理员） |
| `/replies` | `[show\|default\|busy steer\|queue\|interrupt\|set …]` — 任务进行中的消息如何处理，以及回复合并、频率与去重 |
| `/retention` | `[N\|default]` — 会话保留条数 |
| `/archive` | `[note]\|send\|list\|clean …` — 管理归档 |
| `/density` | `[compact\|standard\|detailed]` — 卡片密度 |
| `/mode` `/effort` | `[quick\|balanced\|deep]` — 下一轮任务强度 |
| `/agent` | `[use <agent>\|reset\|default <agent>]` — 换一个 agent 来做，`default` 设默认（管理员） |
| `/model` `/config` | `[use <模型>\|reset\|default <模型>]` — 切换模型，`default` 设默认（管理员） |
| `/provider` `/key` | 添加模型服务商：选一家，填 API key（管理员） |
| `/language` | `show\|set plain\|agent <值>\|reset [plain\|agent\|all]` — 默认语言策略（写需管理员） |
| `/ask` | `<问题>` — 发送结构化问答卡 |
| `/invite` | `user\|admin\|group <id>` — 管理访问白名单 |
| `/help` | 显示本帮助 |

发「菜单」「控制台」「设置」（或 `menu` / `console` / `settings`）等同 `/menu`。`/menu <页名>` 直达某一页：`agent`、`permission`、`settings`、`projects`、`session`、`role`、`maintenance`。

机器人启动时把命令同步到飞书输入框的 `/` 面板。

## 2. 项目、话题与总台

- `/open <项目名或目录>` 打开项目：已有群就给入口，没有就建一个并把你拉进去。一个群永久对应一个目录，换项目就换群，原来的任务接着跑。
- 群主聊天是一个会话，每个话题是另一个独立会话。所有会话直接在项目目录里工作。
- 项目群里说话不用 @；只 @ 了别人的消息会被忽略。第一条消息里有「开启免 @」按钮时，点开补上权限即可。
- 不属于任何项目的群需要 @ 机器人。
- 私聊里发「菜单」是总台：等你处理的排最前，然后是进行中、出错和做完的。状态变化时卡片原地更新；做完或出错的结果保留 12 小时。
- 项目群里有审批或提问等你时，这个群临时置顶。

## 3. 任务

- agent 写的每段文字是一条普通消息；两段之间的工具调用折叠在一张持续更新的过程卡里，卡上可以停止。`/density` 调整详细程度。
- 任务进行中发消息默认是插话，在 agent 的下一步之前送达，不打断正在执行的工具。`/replies busy queue` 改为排队，`interrupt` 改为停掉当前任务再处理。
- 消息上的表情表示进度：`OneSecond` 等待，`Typing` 处理中，`Get` 已读入当前任务。
- 5 分钟没有任何动静的任务会停止，`/timeout` 调整。
- 重启后，排队的任务自动继续；执行到一半的任务标为中断并通知你，发「继续」接着做，或用 `/jobs retry` 重跑。
- `/goal <目标>` 让 agent 一轮接一轮做到完成，`/stop` 会暂停它，`/goal resume` 继续。

## 4. 审批、提问与权限

`/permission` 查看或设置策略，设置需管理员：

| 策略 | 效果 |
| --- | --- |
| `ask`（默认） | 执行命令、改文件等操作逐次发审批卡 |
| `allow` | 自动通过；改权限、白名单和通知渠道仍要你同意 |
| `deny` | 一律拒绝 |
| `bypass` | 不再检查任何操作 |

- 加 `global` 改所有没有单独设置的会话，`default` 让当前会话重新跟随全局。改动对运行中的任务立即生效。
- `bypass` 下 agent 可以改动本机任何文件、执行任何命令，只在信任全部会话成员时使用。
- 提问卡可以点选，也可以直接打字回答。

谁能用机器人：扫码的人是管理员；用现成的应用安装时，管理员是应用的所有者。`/invite user|group|admin <id>` 管理白名单；白名单非空时，消息、卡片和菜单都校验它。

## 5. agent 与模型

`/agent` 打开卡片，列出支持的 agent：装好的点一下就换，没装的给出安装页面。文字写法是 `/agent use <agent>`、`/agent reset`、`/agent default <agent>`（管理员），名字是 `opencode`（Ultra Code 也是它）和 `dsh`。

- 换了 agent 从下一条消息起生效，聊天记录会带过去；正在执行的任务由原来的 agent 做完。
- 优先级：会话选择 > 所在群的选择 > 默认。话题没有单独选过时跟随群。默认是第一次找到的已安装 agent。
- 可执行文件不在 PATH 上时，用环境变量 `LARK_BOT_OPENCODE_COMMAND`、`LARK_BOT_DSH_COMMAND` 指定。

下面的服务商、key 和模型都是当前会话所用 agent 的，每个 agent 分开保存。

`/provider`（管理员）添加服务商：输入名称，在卡片的密码框里粘贴 API key。机器人当场试一次；key 不对就让你重填，原来能用的 key 不受影响。还没有可用的默认模型时，自动改用这家最新的模型。再次选中已连接的服务商，可以换 key 或移除。

`/model` 打开卡片：选择、恢复默认、设默认（管理员）。文字写法是 `/model use <模型>`、`/model reset`、`/model default <模型>`，`<模型>` 可以是 `服务商/模型`，也可以只写模型名。

优先级：会话选择 > 角色的模型（当前 agent 有它时） > 设过的默认 > agent 自己的默认。key 保存在 agent 自己的凭据库里；需要网页登录的服务商，在电脑上用 agent 登录。

## 6. agent 能替你做的事

agent 通过机器人的工具发消息到别的会话、问你问题、发文件、读取和修改设置，以及在本项目或其他项目另开话题。修改设置要不要先问你，由权限策略决定；仅管理员可用的命令仍然只认管理员。

文件只能来自当前项目目录、本会话的归档和机器人的日志，单个不超过 20 MiB，并且只发回当前会话。

## 7. 角色、通知与归档

- `/role save <id> <名称> --persona <文案> [--model <模型>] [--tools <工具>] [--rules <规则>]` 定义角色，`/role set <id>` 用在当前会话。
- `/notifications on` 让做完、出错、等审批时提醒你；`sinks=<渠道>` 同时推送到其他 IM。
- `/channels add --qr <wechat|qq>` 扫码添加通知渠道；也可以手动添加 `telegram`、`wecom`、`wechat`、`qq`。这些渠道只推送。
- 每个会话保留最近 40 条对话，更早的自动归档为 Markdown 与 JSONL。`/archive` 立即导出并发到聊天。

## 8. 多个机器人

```bash
npx lark-bot@latest bot add reviewer
npx lark-bot@latest bot list
npx lark-bot@latest bot status reviewer
npx lark-bot@latest bot remove reviewer
```

每个机器人有自己的飞书应用、会话和后台服务，共用同一份程序。同一个群里的机器人可以互相 @ 交接，连续 6 轮后停下等人说话。`bot remove` 保留会话数据。

`/upgrade` 与 `npx lark-bot@latest upgrade --restart` 都更新共用的程序，并重启本机所有在后台运行的机器人。守护只看守一个机器人，默认是 `default`；其他机器人由各自的后台服务重启。

## 9. 飞书应用权限

扫码时自动申请。使用自己的应用时需要：

| 权限 / 事件 | 用途 |
| --- | --- |
| `card.action.trigger` 回调 | 卡片按钮 |
| `im:message.reactions:write_only` | 表情回执 |
| `application:app_slash_command:read` / `:write` | `/` 面板 |
| `im:message.group_msg` | 项目群里不用 @ |
| `im:chat.members:read` | 核对项目群成员 |
| `im:datasync.feed_card.time_sensitive:write` | 等你处理的群临时置顶 |
| `application.bot.menu_v6` 事件 | 机器人菜单（可选，需在开放平台配置） |

机器人菜单的 `event_key` 填任一命令名，例如 `menu`、`stop`、`new`、`status`、`model`、`permission`。

## 10. 环境变量

运行 `setup`、`service install` 或 `service restart` 时，当前终端里的 `LARK_BOT_*`、`PATH` 和 `HOME` 存进后台服务的环境快照。agent 需要的变量也一起存：OpenCode 的配置位置、配置文件里用 `{env:…}` 引用的变量，以及以 `_API_KEY` 结尾的变量。换了 key 之后重新运行 `service install`。

完整清单与默认值见 [`.env.example`](../.env.example)。

## 11. 机器人没有回应时

`setup` 默认装一个守护。它是单独的进程，平时不出声；机器人停止响应后，它先试着重启，起不来就接管飞书。这时给机器人发消息，会收到「守护已接管」的说明，管理员可以用：

| 命令 | 作用 |
| --- | --- |
| `/safemode` | 启动安全模式：agent 不加载任何插件，直接说要修什么 |
| `/safemode status` | 机器人、守护与安全模式的状态 |
| `/safemode plugins` | 列出 agent 装了哪些扩展 |
| `/safemode stop` | 停止正在做的任务，也可以点卡片上的停止 |
| `/safemode exit` | 退出安全模式，重启机器人 |

安全模式里 agent 要执行命令或改文件时照样发审批卡。同一个会话一次只做一件事。机器人恢复后，守护自动退回，不用做别的。用 `service stop` 停掉的机器人不会被拉起来。

在电脑上：

```bash
npx lark-bot@latest guardian status
npx lark-bot@latest guardian install --profile default
npx lark-bot@latest guardian uninstall
```

更新后出问题，运行 `npx lark-bot@latest upgrade --rollback --restart` 回到上一版。

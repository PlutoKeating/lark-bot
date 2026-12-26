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
| `/config` | 模型 / Provider / 凭据管理卡片（`/model`、`/provider(s)`、`/key` 为同一张卡片的别名） |
| `/model` | `[use\|default\|reset\|add\|remove …]` — 查询与管理模型 |
| `/providers` `/provider` | `[add\|update\|remove …]` — 查询与管理 provider |
| `/key` | `list\|set <引用名>\|remove <引用名>` — 凭据引用；值用安全表单 |
| `/secret` | `status\|set\|remove <目标> <引用>` — 安全采集或删除密钥（管理员） |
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

| 策略 | 计划确认 | 逐操作审批 |
| --- | --- | --- |
| `ask`（默认） | 需要 | 高风险操作弹卡 |
| `allow` | 需要 | 自动通过；改权限、白名单、服务商、密钥和通知渠道仍要你同意 |
| `deny` | 工具调用一律拒绝 | 工具调用一律拒绝 |
| `bypass` | 跳过 | 跳过 |

- 修改文件、运行脚本等较大或高风险动作，agent 先发完整计划，再等你批准。「开始做」放行随后一次高风险调用，「开始做，这轮不再问」放行本轮剩余调用。未批准时，写入、删除和非只读命令被拒绝。
- 计划获批后，`ask` 策略下每个高风险调用仍弹「允许 / 拒绝」卡。拒绝不会终止任务，agent 会改用其他做法。
- `date`、`id`、`pwd`、`uname`、`whoami` 与仓库内只读 Git 命令无需计划和审批；读取文件内容的命令、枚举路径、串联、重定向和引号、通配符和未知参数都按高风险处理。
- GleanIt 是 agent 对你的记忆。私聊里它的工具（回想、记住往事等）直接使用，不弹卡；群和话题里别人也看得到，每次使用先问，也不会自动带入往事。
- 其他 MCP 工具不需要计划，每次调用单独弹「允许 / 拒绝」卡；名字里带写入、删除、执行等字样的仍按高风险处理。
- 可信环境可设 `LARK_BOT_PLAN_GATE=off`，只关闭计划确认，逐操作审批仍生效。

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

- **管理卡片**：`/config`（或裸 `/providers`、`/provider`、`/model`、`/key`）打开同一张卡片，下拉直接换模型，下一条消息生效并保留上下文。模型很多时先列出一部分，用「查找模型」按名称找其余的。其他操作在同一张卡片里一步步完成，随时可取消，30 分钟无操作自动过期。
- **添加服务商**：在「管理模型和密钥」下拉里选「添加服务商」，再从下拉里选一家，在安全表单里填密钥。常见的厂商排在前面，列不下的按名称查找；菜单里没有的，选「其他」并填接口地址。填完立即拉取模型列表，密钥被拒绝时当场说明。少数地址不提供模型列表，这时再选协议并填写模型 ID。
- **新模型**：模型列表直接向各服务商拉取，厂商上新后就能选。拉取失败时显示上次的列表和时间。agent 还没有登记的新模型由管理员首次选用，之后所有人都能选；agent 暂时不支持的会撤回并说明。
- `/model use <provider/model>` 切换当前会话的模型，也可以只写模型名；`/model reset` 恢复默认；`/model default <模型>` 写入 agent 的默认模型。
- `/provider add <id> --api <协议> --base-url <地址> --model <模型>` 添加自定义服务商，协议是 `openai-completions`、`openai-responses` 或 `anthropic-messages`；`/provider update`、`/provider remove` 修改和删除。
- `/model add|remove <provider> <modelId> [--input-modalities text,image]` 增删手动登记的模型。能否看图通常会自动识别，识别不了的用 `--input-modalities text,image` 声明。
- `/key list|set|remove` 与 `/secret` 管理密钥。值只在安全表单里填，由机器人直接写进 agent 自己的凭据库，不进入聊天、提示词、日志和诊断包。表单内容仍经飞书 / Lark 传输，请在受信任的私聊里填。

除换模型和查看外，其余写操作需要管理员。

优先级：会话选择 > 角色的模型（当前 agent 有它时） > 设过的默认 > agent 自己的默认。key 保存在 agent 自己的凭据库里；需要网页登录的服务商，在电脑上用 agent 登录。

## 6. agent 能替你做的事

agent 通过机器人的工具发消息到别的会话、问你问题、请你批准计划、请你在安全表单里填密钥、发文件、读取和修改设置，以及在本项目或其他项目另开话题。修改设置要不要先问你，由权限策略决定；仅管理员可用的命令仍然只认管理员。

文件只能来自当前项目目录、本会话的归档和机器人的日志，单个不超过 20 MiB，并且只发回当前会话。

## 7. 角色、通知与归档

- `/role save <id> <名称> --persona <文案> [--model <模型>] [--tools <工具>] [--rules <规则>]` 定义角色，`/role set <id>` 用在当前会话。
- `/notifications on [current|scope|chatId] [events=completed,failed,approval,urgent] [mentions=self,ou_x|none] [sinks=渠道1,渠道2] [remind=10]` 让做完、出错、等审批时提醒你。不写参数时事件全选、@ 你自己、审批等 10 分钟提醒一次。普通成员只能用当前会话，管理员可以选其他会话。`show` 查看，`off` 关闭。
- `/channels add --qr <wechat|qq> [--id <id>] [--label <名称>]` 扫码添加通知渠道，扫码超时后改为手动填写。
- `/channels add <telegram|wecom|wechat|qq> <名称> [--id <id>] --destination <目标> --secret <密钥>` 手动添加：

  | 渠道 | `--destination` | `--secret` |
  | --- | --- | --- |
  | `telegram` | chat_id 或 `@handle` | Bot token |
  | `wecom` | 群机器人 webhook key | 同一个 key |
  | `wechat` | `<to_user_id>\|<context_token>` | iLink Bot token |
  | `qq` | 目标群 openid | `<app_id>:<client_secret>` |

- `/channels accept <类型> <id> <名称> <目标> <密钥>` 在扫码超时后补录；`/channels list`、`show`、`enable`、`disable`、`remove` 管理。凭据存在 `notification-channels.json`（0600），聊天里只显示打码值。这些渠道只推送。
- `/replies set merge=5 batch=3 interval=10 dedupe=60` 合并最终回答：5 秒内做完的合成一条，每条最多 3 个任务，两条至少隔 10 秒；60 秒内同一人在同一项目重复发的任务会提示并跳过。范围：merge 0–300，batch 1–20，interval 与 dedupe 0–3600。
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

运行 `setup`、`service install` 或 `service restart` 时，当前终端里的 `LARK_BOT_*`、`PATH` 和 `HOME` 存进后台服务的环境快照。agent 需要的变量也一起存：OpenCode 的配置位置、配置文件里用 `{env:…}` 引用的变量，以及以 `_API_KEY` 结尾的变量。换了 key 之后重新运行 `service install`。应用的 App ID 和 App Secret 只存在 `~/.lark-bot` 的配置文件里。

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

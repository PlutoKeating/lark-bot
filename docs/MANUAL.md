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
| `/steps` | `[on\|off]` — 每做一步，手机轻轻提醒一下 |
| `/agent` | `[use <agent>\|reset\|default <agent>]` — 换一个 agent 来做，`default` 设默认（管理员） |
| `/model` `/config` | `[use <模型>\|default <模型>\|reset]` — 切换模型，`default` 设默认（管理员） |
| `/secret` | `status\|set` — 用安全表单更换机器人的 App Secret（管理员） |
| `/language` | `show\|set plain\|agent <值>\|reset [plain\|agent\|all]` — 默认语言策略（写需管理员） |
| `/memory` | `[connect]` — 接上 GleanIt，让 agent 记得你（接上需管理员） |
| `/jellit` | `[<JellIt 给的内容>\|off]` — 接手你在 JellIt 里点过头的事（私聊，管理员） |
| `/experience` | 说说用得怎么样 |
| `/ask` | `<问题>` — 发送结构化问答卡 |
| `/invite` | `user\|admin\|group <id>`、`list`、`remove …` — 谁能指挥这台电脑 |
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
- 每做一步，手机轻轻提醒一下：飞书消息列表顶上有一张「正在做」的卡片，步骤写在它的预览行里，两次提醒至少隔几秒，聊天里不多一条消息。`/steps off` 关闭，只影响你自己。要用到权限 `im:app_feed_card:write`。
- 消息上的表情表示进度：`OneSecond` 等待，`Typing` 处理中，`Get` 已读入当前任务。
- 5 分钟没有任何动静的任务会停止，`/timeout` 调整。
- 重启后，排队的任务自动继续；执行到一半的任务标为中断并通知你，发「继续」接着做，或用 `/jobs retry` 重跑。
- 任务失败时原话会留着，在失败的卡片上点「再试一次」就重跑，不用重新输入。
- OpenCode 启动后 10 秒没有反应时，会自动重开一次；还不行才告诉你。Linux 上常见的原因是文件监视名额用光了，重开的那次不监视文件，在电脑上改了 OpenCode 的配置要发 `/restart` 才生效。
- `/goal <目标>` 让 agent 一轮接一轮做到完成，`/stop` 会暂停它，`/goal resume` 继续。

## 4. 审批、提问与权限

HailIt 不替 agent 决定什么该问。agent 按你在它自己那里配的权限做事，它要问的才到飞书来。`/permission` 决定怎么回答，设置需管理员：

| 策略 | agent 要问时 |
| --- | --- |
| `ask`（默认，跟随 agent） | 发卡片，等你点 |
| `allow` | 自动同意；agent 自己的文件沙箱仍然有效。改权限、白名单、App Secret 和通知渠道仍要你同意 |
| `deny` | 一律拒绝；它不用问的照做 |
| `bypass` | 它什么都不问，也不受文件沙箱限制 |

- 审批卡有三个回答：「允许」只管这一次；「允许，这轮不再问」管到这一轮结束，包括它派出的子任务，下一轮重新问；「拒绝」之后它会换做法。
- 群和话题里，GleanIt 不自动带出你的私人记忆，也不记录；agent 主动去用它时先问你。私聊里照你在 GleanIt 里的设置。
- 加 `global` 改所有没有单独设置的会话，`default` 让当前会话重新跟随全局。改动对运行中的任务立即生效。
- `bypass` 下 agent 可以改动本机任何文件、执行任何命令，只在信任全部会话成员时使用。
- 提问卡可以点选，也可以直接打字回答。

从 0.2 及更早的版本升上来：以前高风险的操作 HailIt 会先问，现在完全照 agent 自己的设置，设成不问的会直接做。想收紧，在 agent 里把改文件、运行命令设为先询问。升级后机器人会私聊告诉主人一次。

谁能用机器人：扫码的人是管理员；用现成的应用安装时，管理员是应用的所有者。`/invite user|group|admin <id>` 管理白名单；白名单非空时，消息、卡片和菜单都校验它。

群白名单为空时，每个群第一次有人找机器人，先问管理员一次：「放行这个群」「所有群都放行」或「不放行」。管理员自己在群里说话就在群里问，否则私聊问。卡片上写明有几条在等、最近几条说了什么。没回答之前，群里的话先留着（最多 20 条，重启也在），放行后接着做；等了超过一天的不再执行，告诉发话的人。换了管理员就改问新的。管理员用 `/open` 建的项目群不用再问。`/invite list` 看哪些群放行了，`/invite remove group <id|all>` 收回，下次再问；所有群都放行时单独收回一个群，那个群就不能用了，再发一次才重新问。

## 5. agent 与模型

`/agent` 打开卡片，列出支持的 agent：装好的点一下就换，没装的给出安装页面。文字写法是 `/agent use <agent>`、`/agent reset`、`/agent default <agent>`（管理员），名字是 `claude-code`、`codex`、`dsh` 和 `opencode`（Ultra Code 也是它）。

- 换了 agent 从下一条消息起生效，聊天记录会带过去；正在执行的任务由原来的 agent 做完。
- 优先级：会话选择 > 所在群的选择 > 默认。话题没有单独选过时跟随群。默认是第一次找到的已安装 agent。
- 可执行文件不在 PATH 上时，用环境变量 `LARK_BOT_<AGENT>_COMMAND` 指定，例如 `LARK_BOT_CLAUDE_CODE_COMMAND`。

agent 的账号、服务商、API key 和配置都在 agent 自己那里设置，机器人不改。机器人只向 agent 要它现在能用的模型：

- `/model`（或 `/config`）打开模型卡片，下拉直接换，下一条消息生效并保留上下文。模型很多时先列出一部分，用「查找模型」按名称找其余的。
- `/model use <服务商/模型>` 切换当前会话，也可以只写模型名；`/model reset` 恢复默认；`/model default <模型>` 设机器人的默认（管理员）。每个 agent 的选择分开保存，不写进 agent 的配置。
- 卡片里没有想要的模型时，在电脑上用 agent 自己的方式登录或添加，过一会儿再发 `/model`。

优先级：会话选择 > 角色的模型（当前 agent 有它时） > 设过的默认 > agent 自己的默认。

## 6. agent 能替你做的事

agent 通过机器人的工具发消息到别的会话、问你问题、发文件、读取和修改设置，以及在本项目或其他项目另开话题。修改设置要不要先问你，由权限策略决定；仅管理员可用的命令仍然只认管理员。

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
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz bot add reviewer
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz bot list
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz bot status reviewer
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz bot remove reviewer
```

每个机器人有自己的飞书应用、会话和后台服务，共用同一份程序。同一个群里的机器人可以互相 @ 交接，连续 6 轮后停下等人说话。`bot remove` 保留会话数据。

`/upgrade` 与 `npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz upgrade --restart` 都更新共用的程序，并重启本机所有在后台运行的机器人。守护只看守一个机器人，默认是 `default`；其他机器人由各自的后台服务重启。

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
| `im:app_feed_card:write` | 每一步的轻提醒 |
| `application.bot.menu_v6` 事件 | 机器人菜单（可选，需在开放平台配置） |

机器人菜单的 `event_key` 填任一命令名，例如 `menu`、`stop`、`new`、`status`、`model`、`permission`。

## 10. 环境变量

变量名沿用 `LARK_BOT_` 开头，数据目录沿用 `~/.lark-bot`。运行 `setup`、`service install` 或 `service restart` 时，当前终端里的 `LARK_BOT_*` 和 `HOME` 存进后台服务的环境快照；`PATH` 与你登录时的合在一起，从桌面或别的程序里运行也不会变短。agent 需要的变量也一起存：OpenCode 的配置位置、配置文件里用 `{env:…}` 引用的变量，以及以 `_API_KEY` 结尾的变量。换了 key 之后重新运行 `service install`。应用的 App ID 和 App Secret 只存在 `~/.lark-bot` 的配置文件里。

完整清单与默认值见 [`.env.example`](../.env.example)。

## 11. 全部带走

```bash
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz export
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz import <文件>
```

`export` 把所有机器人、会话、归档、角色、权限和其他设置存成一个 `.hailit` 文件。文件里有机器人的密钥，放在只有你能看到的地方。`import` 在另一台电脑上接着用，那里已经有数据时加 `--replace`；原来的数据先挪到一边，导入没成功就原样放回去。同一个机器人只在一台电脑上运行，导入后把旧电脑上的停掉。网页里也有「全部带走」。

JellIt 的配对属于这台电脑，不在文件里；换过去以后，在 JellIt 的设置里重新接一次。

agent 自己的登录和会话文件归 agent 管，不在里面；换了电脑，HailIt 把聊天记录带给它继续。

## 12. 网页、开机与离开

- `hailit open` 打开本机网页：扫码、停下、导出、离开，都能点。它只在这台电脑上开着，不用时自己关掉。
- `hailit before-login on` 让机器人随电脑启动，不等人登录；`off` 改回，`status` 查看。网页里也能点。各系统做得到的程度：

  | 系统 | 需要什么 | 做到什么程度 |
  | --- | --- | --- |
  | Linux（systemd） | 不需要密码，装好就是开着的 | 开机就在线 |
  | macOS | 输一次管理员密码 | 开着「文件保险箱」时，要先有人开机解锁。登录前钥匙串锁着，登录信息存在钥匙串里的 agent（例如 Claude Code）要等你登录 |
  | Windows | 允许一次管理员操作 | 登录前用不了网络盘；账号需要「作为批处理作业登录」的权利，标准用户可能没有 |

- `hailit leave` 停掉并移除后台服务，会话和设置留在 `~/.lark-bot`。登录前就运行这一项，原来没开的一并还原。卸载安装包时只拿走安装包装的机器人，用 npm 装的照常运行。

## 13. GleanIt 与 JellIt

- `/memory`：电脑上有 GleanIt 时点一下就接上本机的 agent；没有时给出官网。不接也照常用。
- `/jellit`：在 JellIt 的设置里点「接上 HailIt」，把它给的内容发到和机器人的私聊里。此后你在 JellIt 里点过头的事会以卡片来到这个私聊，写着全文和做事的目录，点「交给 agent」才开始，24 小时没点就作废。做事用的是这个私聊当前的 agent、目录与权限；进度和结果会回到 JellIt，经过的中转服务只看得到密文。每件事最后怎样了也记在这台电脑上，JellIt 问起时再说一遍；断开时一起删掉。只有配对的那个人能点。`/jellit off` 断开。

## 14. 机器人没有回应时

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
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz guardian status
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz guardian install --profile default
npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz guardian uninstall
```

更新后出问题，运行 `npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz upgrade --rollback --restart` 回到上一版。

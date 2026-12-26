# 0003 与 dsh-lark-bot 完全延续

## 要求

从 dsh-lark-bot 换到 HailIt 的人，除下面“有意不同的地方”外，操作体验完全一致；接口、业务链路、机制和代码实现都从原源码延续，只替换与 agent 对接的一层。起点提交 `8063b11` 是 dsh-lark-bot 0.24.0 的源码，凡是与它不同的地方都要说得出理由。

本文取代 0001 里“不再需要守护进程”的决定。

## 做法

1. **取回，再改。** 被删的文件从起点提交取回，测试一起取回，只改与 agent 对接的部分。
2. **模型。** 每个 agent 用 `listModels()` 报告它现在能用什么，机器人在上面做查找、切换和默认。
3. **权限。** agent 要问的才到飞书来，`/permission` 只决定怎样回答，见 [0005](0005-hailit.md)。
4. **守护与托管。** 心跳、接管、安全模式、更新交接与回滚、无 systemd 时的托管照原设计，拉起的进程由 dsh profile 换成机器人自己。
5. **dsh 适配器。** 使用原来的 SDK 适配器、受管 profile 和扩展。

## 只属于 dsh 插件形态的部分

机器人不再装进 dsh 里运行，所以 dsh 插件入口、dsh 网页里的设置卡片、dsh 终端界面的接缝、dsh 技能注册没有对应物。它们提供的设置都能在飞书和命令行里完成；技能的内容由工具 `lark_manual` 提供，每个 agent 都能读。

## 有意不同的地方

- **不替 agent 管理。** 机器人是通道，agent 本身是完整可用的。添加服务商、填写和删除 key、登记模型（原来的 `/provider`、`/key`、`/model add|remove`、`lark_request_secret`）没有对应物，在 agent 自己的界面里做。`/model default` 只改机器人的默认，不写 agent 的配置。
- **不插手做事方式。** 没有计划门禁、任务强度和行事守则，不关 agent 自带的组件。
- **应用凭据。** 只存在配置文件里。服务的环境快照不再留一份，换过的 App Secret 不会在重启后变回旧值。
- **环境变量。** `DSH_LARK_MODEL`、`DSH_LARK_PROVIDER`、`DSH_LARK_DSH_ARGS` 没有对应物：模型和服务商按 agent 在飞书里选，dsh 的参数由适配器决定。输出上限保留为 `LARK_BOT_DSH_MAX_TOKENS`。

## 旧数据

不读 dsh-lark-bot 的会话文件、按会话保存的目录和 git worktree。dsh-lark-bot 可以同时装着，两者的数据各放各的。

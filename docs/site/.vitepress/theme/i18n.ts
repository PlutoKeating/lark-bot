import { useData } from 'vitepress';
import { computed, type ComputedRef } from 'vue';

export const REPO = 'https://github.com/PlutoKeating/lark-bot';
export const INSTALL = 'npx lark-bot@latest setup';

export interface Cell { title: string; text: string; note?: string; href?: string }

const zh = {
  prefix: '',
  skip: '跳到正文',
  nav: { label: '主导航', highlights: '亮点', docs: '文档', other: 'EN', theme: '浅色主题' },
  footer: '站点信息',
  home: '首页',
  crumbs: '面包屑导航',
  missing: { title: '这一页不存在', text: '链接可能已经改动。' },
  docs: {
    menu: '全部文档',
    outline: '本页内容',
    groups: [
      { title: '开始', items: [['quickstart', '快速开始'], ['agents', '支持的 agent'], ['features', '日常使用'], ['commands', '命令速览']] },
      { title: '设置', items: [['security', '安全与权限'], ['notification-sinks', '转发通知到其他应用']] },
      { title: '帮助', items: [['troubleshooting', '排障与常见问题']] },
    ],
  },
  hero: {
    title: '所有 agent，都在飞书里用',
    lead: 'agent 在你的电脑上干活，飞书和 Lark 就是它的界面。发条消息它就开工，过程看得见，随时能插话。',
    start: '快速开始',
    source: '查看源代码',
    meta: '开源免费 · 在你自己的电脑上运行 · 没有后端服务',
  },
  chat: {
    label: '对话示意',
    name: '项目群',
    ask: '登录页在手机上错位了，修一下',
    first: '我先看看登录页的布局。',
    cardOne: { title: '✅ 3 步 · 12s', steps: [['read', 'src/pages/login.tsx'], ['grep', 'min-width'], ['read', 'src/styles/form.css']] },
    second: '原因找到了：表单写死了 480px 宽。我改成自适应，再跑一遍测试。',
    interject: '顺便把按钮也调大一点',
    received: '任务进行中发来，已插入',
    cardTwo: { title: '✅ 4 步 · 38s', steps: [['edit', 'src/styles/form.css'], ['edit', 'src/components/button.css'], ['shell', 'pnpm test'], ['shell', 'git diff --stat']] },
    last: '改好了。表单在小屏上会占满宽度，按钮高度从 36px 调到 44px，测试全部通过。',
    note: '示意对话，内容因任务和模型而异。',
  },
  agents: {
    title: '一个机器人，接所有 agent',
    lead: '我们要让每个 coding agent 和 working agent 都退到后台，你只用飞书。现在接好了两个，其余陆续接入。换 agent，用法不变。',
    cells: [
      { title: 'Ultra Code · 已支持', text: '基于 OpenCode 的 coding agent。直接用 OpenCode 2 也一样。', href: '/guide/agents' },
      { title: 'DeepSeek Harness · 已支持', text: 'DeepSeek 官方的 coding agent，命令是 dsh。', href: '/guide/agents' },
      { title: '更多 agent · 计划中', text: '目标是所有 coding agent，以及处理文档和日常事务的 working agent。接口公开，你也可以来接。', href: '/guide/agents' },
    ] satisfies Cell[],
  },
  highlights: {
    title: '像和同事聊天一样',
    lead: '它说的每句话都是一条正常消息，工具调用收进卡片。想看细节就展开，不想看就往下读。',
    cells: [
      { title: '随时插话', text: '任务做到一半想改主意，直接发消息。它会在下一步之前读到，不用等任务结束。', href: '/guide/features' },
      { title: '一个项目一个群', text: '进群直接说话，不用 @。每个话题各有自己的上下文，几项任务可以同时进行。', href: '/guide/features' },
      { title: '一眼看到全部', text: '私聊里发“菜单”，所有项目的动静都在一张卡上，等你处理的排最前。', href: '/guide/features' },
    ] satisfies Cell[],
  },
  control: {
    title: '放行多少，你来定',
    lead: '只有管理员能改权限，改完立即生效，正在运行的任务也一样。',
    cells: [
      { title: '每次询问', text: '默认方式。执行命令、改文件之前弹出卡片，由你允许或拒绝。', href: '/guide/security' },
      { title: '自动允许', text: '操作不再逐条询问。改权限、白名单和通知渠道仍要你同意。', href: '/guide/security' },
      { title: '全部放行', text: '什么都不问。只在你完全信任的环境里打开。', href: '/guide/security' },
    ] satisfies Cell[],
  },
  local: {
    title: '一切都在你的电脑上',
    lead: '本项目没有服务器，也不要求注册账号。消息经飞书送达，代码留在本机，模型用你自己的。',
    cells: [
      { title: '不用公网', text: '本机主动连接飞书。不需要域名、服务器或内网穿透。', href: '/guide/quickstart' },
      { title: '填个 key 就能用', text: '在飞书卡片里选服务商、粘贴 API key。当场试用，自动选最新的模型。', href: '/guide/quickstart' },
      { title: '代码公开', text: '以 AGPL-3.0 许可证开源。每一行都能查看、修改和自己构建。', href: '/about' },
    ] satisfies Cell[],
  },
  close: { title: '一条命令，扫码就用', note: '需要 Node.js 24 和一个已支持的 agent。终端会显示二维码，用飞书扫一扫。', copy: '复制', copied: '已复制', docs: '查看安装步骤' },
};

const en: typeof zh = {
  prefix: '/en',
  skip: 'Skip to content',
  nav: { label: 'Main', highlights: 'Highlights', docs: 'Docs', other: '中文', theme: 'Light theme' },
  footer: 'Site information',
  home: 'Home',
  crumbs: 'Breadcrumb',
  missing: { title: 'Page not found', text: 'The link may have changed.' },
  docs: {
    menu: 'All docs',
    outline: 'On this page',
    groups: [
      { title: 'Start', items: [['quickstart', 'Quick start'], ['agents', 'Supported agents'], ['features', 'Everyday use'], ['commands', 'Commands']] },
      { title: 'Set up', items: [['security', 'Security and permissions'], ['notification-sinks', 'Forward notifications']] },
      { title: 'Help', items: [['troubleshooting', 'Troubleshooting']] },
    ],
  },
  hero: {
    title: 'Every agent, in your chat',
    lead: 'The agent works on your computer. Feishu and Lark are its interface. Send a message and it gets to work. Follow along, and step in whenever you like.',
    start: 'Get started',
    source: 'View the source',
    meta: 'Free and open source · Runs on your computer · No backend service',
  },
  chat: {
    label: 'Example conversation',
    name: 'Project group',
    ask: 'The login page breaks on phones. Can you fix it?',
    first: 'Let me look at the login page layout first.',
    cardOne: { title: '✅ 3 steps · 12s', steps: [['read', 'src/pages/login.tsx'], ['grep', 'min-width'], ['read', 'src/styles/form.css']] },
    second: 'Found it: the form has a fixed width of 480px. I’ll make it fluid and run the tests.',
    interject: 'Make the buttons a bit bigger too',
    received: 'Sent mid-task, already inserted',
    cardTwo: { title: '✅ 4 steps · 38s', steps: [['edit', 'src/styles/form.css'], ['edit', 'src/components/button.css'], ['shell', 'pnpm test'], ['shell', 'git diff --stat']] },
    last: 'Done. The form now fills small screens, buttons grew from 36px to 44px, and all tests pass.',
    note: 'An illustration. Results depend on the task and model.',
  },
  agents: {
    title: 'One bot for every agent',
    lead: 'We want every coding agent and working agent to run in the background, with your chat as the only place you need. Two work today and more are on the way. Switch agents and nothing changes for you.',
    cells: [
      { title: 'Ultra Code · supported', text: 'A coding agent built on OpenCode. Plain OpenCode 2 works just as well.', href: '/guide/agents' },
      { title: 'DeepSeek Harness · supported', text: 'The coding agent from DeepSeek. Its command is dsh.', href: '/guide/agents' },
      { title: 'More agents · planned', text: 'The goal is every coding agent, and working agents for documents and daily chores. The interface is public, so you can add one too.', href: '/guide/agents' },
    ],
  },
  highlights: {
    title: 'Like chatting with a colleague',
    lead: 'Everything it says arrives as a normal message. Tool calls fold into a card you can open for details or scroll past.',
    cells: [
      { title: 'Step in any time', text: 'Changed your mind halfway? Send a message. The agent reads it before its next step, without waiting for the task to end.', href: '/guide/features' },
      { title: 'One group per project', text: 'Just talk in the group, no @ needed. Every topic keeps its own context, so tasks can run side by side.', href: '/guide/features' },
      { title: 'Everything at a glance', text: 'Send “menu” in the direct chat to see all your projects on one card, with whatever waits for you on top.', href: '/guide/features' },
    ],
  },
  control: {
    title: 'You decide what it may do',
    lead: 'Only admins can change permissions. Changes apply immediately, including to tasks already running.',
    cells: [
      { title: 'Ask every time', text: 'The default. Before it runs a command or changes a file, a card waits for you to allow or reject it.', href: '/guide/security' },
      { title: 'Allow automatically', text: 'Actions stop asking one by one. Changes to permissions, access and notification channels still need you.', href: '/guide/security' },
      { title: 'Bypass all permissions', text: 'It never asks. Use it only in an environment you fully trust.', href: '/guide/security' },
    ],
  },
  local: {
    title: 'It all runs on your computer',
    lead: 'This project has no servers and no accounts. Messages travel through Feishu or Lark, your code stays on your machine, and the model is your own.',
    cells: [
      { title: 'No public address', text: 'Your computer connects out to Feishu or Lark. You need no domain, server or tunnel.', href: '/guide/quickstart' },
      { title: 'One key and you are set', text: 'Pick a provider and paste an API key in a chat card. It is tried at once, and the newest model is chosen for you.', href: '/guide/quickstart' },
      { title: 'Open code', text: 'Licensed under AGPL-3.0. Read it, change it, and build it yourself.', href: '/about' },
    ],
  },
  close: { title: 'One command and a QR code', note: 'You need Node.js 24 and a supported agent. The terminal shows a QR code to scan with Feishu or Lark.', copy: 'Copy', copied: 'Copied', docs: 'See installation steps' },
};

export function useText(): ComputedRef<typeof zh> {
  const { lang } = useData();
  return computed(() => (lang.value === 'en' ? en : zh));
}

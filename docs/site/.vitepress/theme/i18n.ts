import { useData } from 'vitepress';
import { computed, type ComputedRef } from 'vue';

export const REPO = 'https://github.com/PlutoKeating/lark-bot';
export const DOWNLOAD = `${REPO}/releases/latest`;
export const INSTALL = 'npx hailit@latest setup';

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
    title: '当 agent 开始工作，人开始生活',
    lead: 'HailIt 是可靠的手。你电脑上装好的 agent，出门以后在手机上的飞书里接着指挥：说一句，它动手；每做一步，手机轻轻告诉你；要你点头，点一下就行。',
    start: '下载',
    source: '快速开始',
    meta: '免费 · 源码公开 · 在你自己的电脑上运行 · 消息和代码不经过我们的服务器',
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
    title: '接上你已经在用的 agent',
    lead: '只接通，只转发。不加规矩，不替它定计划；登录、模型和权限都是你在 agent 里配好的那一套。换 agent，用法不变。',
    cells: [
      { title: 'Claude Code 与 Codex', text: '用你电脑上已经登录的那一份，审批、提问和子任务都到飞书里来。', href: '/guide/agents' },
      { title: 'DeepSeek Harness', text: 'DeepSeek 官方的 coding agent，命令是 dsh。', href: '/guide/agents' },
      { title: 'Ultra Code 与 OpenCode', text: '基于 OpenCode 的 coding agent。直接用 OpenCode 2 也一样。', href: '/guide/agents' },
    ] satisfies Cell[],
  },
  highlights: {
    title: '像和同事聊天一样',
    lead: '它说的每句话都是一条正常消息，工具调用收进卡片。想看细节就展开，不想看就往下读。',
    cells: [
      { title: '每一步都知道', text: '它每做一步，手机轻轻提醒一下，聊天里不多一条消息。不想要，一句话关掉。', href: '/guide/features' },
      { title: '随时插话', text: '任务做到一半想改主意，直接发消息。它会在下一步之前读到，不用等任务结束。', href: '/guide/features' },
      { title: '一个项目一个群', text: '进群直接说话，不用 @。每个话题各有自己的上下文，几项任务可以同时进行。', href: '/guide/features' },
      { title: '一眼看到全部', text: '私聊里发“菜单”，所有项目的动静都在一张卡上，等你处理的排最前。', href: '/guide/features' },
    ] satisfies Cell[],
  },
  control: {
    title: '要你点头的，才来问你',
    lead: '什么该问，由你在 agent 里的设置说了算。飞书这边只管怎么回答，改完立即生效。',
    cells: [
      { title: '跟随 agent', text: '默认方式。agent 要问的变成卡片。点“允许，这轮不再问”，这一轮就真的不再问。', href: '/guide/security' },
      { title: '自动允许', text: '它要问的自动同意。改权限、白名单和通知渠道仍要你点头。', href: '/guide/security' },
      { title: '全部放行', text: '什么都不问。只在你完全信任的环境里打开。', href: '/guide/security' },
    ] satisfies Cell[],
  },
  local: {
    title: '一切都在你的电脑上',
    lead: '消息和代码不经过我们的服务器，也不要求注册账号。消息经飞书送达，代码留在本机，模型用你自己的。',
    cells: [
      { title: '不用公网', text: '本机主动连接飞书。不需要域名、服务器或内网穿透。', href: '/guide/quickstart' },
      { title: '接上就能用', text: '直接用你电脑上 agent 现有的登录和模型，不用再填 key。', href: '/guide/quickstart' },
      { title: '全部带走', text: '会话和设置存成一个文件，换台电脑接着用。源码也公开，每一行都能查看。', href: '/guide/features' },
    ] satisfies Cell[],
  },
  close: { title: '打开，扫码，就能用', note: '安装包自带所需的一切，不用碰终端。习惯命令行的，一条命令也行，需要 Node.js 24。', copy: '复制', copied: '已复制', docs: '查看安装步骤' },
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
    title: 'Your agent works. You live.',
    lead: 'HailIt is the reliable hand. Direct the agent on your computer from Feishu or Lark on your phone: say it, and it gets to work. Your phone nudges you at each step, and when it needs your nod, one tap is enough.',
    start: 'Download',
    source: 'Quick start',
    meta: 'Free · Public source · Runs on your computer · Messages and code do not pass through our servers',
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
    title: 'For the agent you already use',
    lead: 'It connects and forwards. It adds no rules and imposes no plans; the sign-in, the models and the permissions are the ones you set up in the agent. Switch agents and nothing changes for you.',
    cells: [
      { title: 'Claude Code and Codex', text: 'The ones already signed in on your computer. Approvals, questions and subtasks come to your chat.', href: '/guide/agents' },
      { title: 'DeepSeek Harness', text: 'The coding agent from DeepSeek. Its command is dsh.', href: '/guide/agents' },
      { title: 'Ultra Code and OpenCode', text: 'A coding agent built on OpenCode. Plain OpenCode 2 works just as well.', href: '/guide/agents' },
    ],
  },
  highlights: {
    title: 'Like chatting with a colleague',
    lead: 'Everything it says arrives as a normal message. Tool calls fold into a card you can open for details or scroll past.',
    cells: [
      { title: 'Know every step', text: 'Your phone gives a light nudge at each step, without another message in the chat. One command turns it off.', href: '/guide/features' },
      { title: 'Step in any time', text: 'Changed your mind halfway? Send a message. The agent reads it before its next step, without waiting for the task to end.', href: '/guide/features' },
      { title: 'One group per project', text: 'Just talk in the group, no @ needed. Every topic keeps its own context, so tasks can run side by side.', href: '/guide/features' },
      { title: 'Everything at a glance', text: 'Send “menu” in the direct chat to see all your projects on one card, with whatever waits for you on top.', href: '/guide/features' },
    ],
  },
  control: {
    title: 'It asks when it needs your nod',
    lead: 'What it asks about follows the settings you made in the agent. Here you choose how to answer, and a change applies at once.',
    cells: [
      { title: 'As the agent is set', text: 'The default. What the agent asks becomes a card. “Allow, and don’t ask again this turn” means just that.', href: '/guide/security' },
      { title: 'Allow automatically', text: 'What it asks is allowed. Changes to permissions, access and notification channels still need you.', href: '/guide/security' },
      { title: 'Bypass all permissions', text: 'It never asks. Use it only in an environment you fully trust.', href: '/guide/security' },
    ],
  },
  local: {
    title: 'It all runs on your computer',
    lead: 'Messages and code do not pass through our servers, and there is no account to create. Messages travel through Feishu or Lark, your code stays on your machine, and the model is your own.',
    cells: [
      { title: 'No public address', text: 'Your computer connects out to Feishu or Lark. You need no domain, server or tunnel.', href: '/guide/quickstart' },
      { title: 'Nothing to set up twice', text: 'It uses the sign-in and the models the agent on your computer already has. No key to enter again.', href: '/guide/quickstart' },
      { title: 'Take it all with you', text: 'Conversations and settings go into one file, ready for another computer. The source is public too.', href: '/guide/features' },
    ],
  },
  close: { title: 'Open it, scan, done', note: 'The installer brings everything it needs, no terminal involved. If you prefer one, a single command does it, with Node.js 24.', copy: 'Copy', copied: 'Copied', docs: 'See installation steps' },
};

export function useText(): ComputedRef<typeof zh> {
  const { lang } = useData();
  return computed(() => (lang.value === 'en' ? en : zh));
}

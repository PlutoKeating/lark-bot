import { useData } from 'vitepress';
import { computed, type ComputedRef } from 'vue';
import { version } from '../../../../package.json';

export const REPO = 'https://github.com/PlutoKeating/lark-bot';
export const INSTALL = 'npx -y https://github.com/PlutoKeating/lark-bot/releases/latest/download/hailit.tgz setup';
export const CONTACT = 'support@causally.xyz';
/** The current release: the site is published after its installers are in place. */
export const VERSION = version;
/** An installer of that release; each has its checksum beside it. */
export const asset = (suffix: string): string => `${REPO}/releases/download/v${version}/HailIt-${version}-${suffix}`;
/** The bot sends the same parameters; the site itself never calls this address. */
export const feedback = (lang: string): string => `https://id.causally.xyz/experience?product=hailit&platform=web&lang=${lang === 'en' ? 'en' : 'zh'}`;
export const YEAR = new Date().getFullYear();

const zh = {
  prefix: '',
  skip: '跳到正文',
  nav: { label: '站内导航', how: '怎么用', features: '能做什么', faq: '常见问题', download: '下载', lang: '语言' },
  home: '首页',
  crumbs: '面包屑导航',
  missing: { title: '这一页不存在', text: '链接可能已经改动。回首页看看。', back: '回首页' },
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
    title: ['当 agent 开始工作，', '人开始生活'],
    lead: '你电脑上装好的 agent，出门以后在手机上的飞书里接着指挥。说一句，它动手；要你点头，点一下就行。',
    download: '下载',
    start: '快速开始',
    meta: ['免费，源码公开', 'Windows、Mac 与 Linux', '消息和代码不经过我们的服务器'],
  },
  how: {
    eyebrow: '怎么用',
    title: '说一句，它动手',
    text: '像给同事发消息一样派活。它在你的电脑上做，做到哪一步、做成什么样，都回到聊天里。',
    saidLabel: '你在飞书里说',
    said: '把这周合进来的改动写成更新说明，放进 CHANGELOG，再跑一遍测试，没问题就推上去。',
    quote: ['「', '」'],
    gotLabel: '它回给你的',
    project: '项目群 · my-app',
    title2: '更新说明写好了',
    rows: [['内容', '三条新功能、五个修复，重要的排在前面。'], ['测试', '全部通过。']],
    askLabel: '要你点头：推送到远程',
    asks: [['允许', '这一次就推'], ['这轮不再问', '到这一轮结束都不用再点'], ['拒绝', '先不推，接着聊']],
  },
  features: {
    eyebrow: '能做什么',
    title: '人在外面，事情照样往前走',
    text: '只接通，只转发，不改 agent 的做事方式。',
    cells: [
      ['接上你已经在用的 agent', 'Claude Code、Codex、DeepSeek Harness、Ultra Code 和 OpenCode 2，用你电脑上现有的登录和模型。'],
      ['每一步都知道', '它每做一步，手机轻轻提醒一下，聊天里不多一条消息。不想要，一句话关掉。'],
      ['随时插话', '任务做到一半想改主意，直接发消息。它会在下一步之前读到，不用等任务结束。'],
      ['一个项目一个群', '进群直接说话，不用 @。每个话题各有自己的上下文，几项任务可以同时进行。'],
      ['一眼看到全部', '私聊里发「菜单」，所有项目的动静都在一张卡上，等你处理的排最前。'],
      ['全部带走', '会话和设置存成一个文件，换台电脑接着用。'],
    ],
  },
  chat: {
    eyebrow: '飞书群',
    title: '像和同事聊天一样',
    text: '它说的每句话都是一条正常消息，工具调用收进卡片。想看细节就展开，不想看就往下读。',
    label: '对话示意',
    name: '项目群',
    ask: '登录页在手机上错位了，修一下',
    first: '我先看看登录页的布局。',
    cardOne: { title: '3 步 · 12s', steps: [['read', 'src/pages/login.tsx'], ['grep', 'min-width'], ['read', 'src/styles/form.css']] },
    second: '原因找到了：表单写死了 480px 宽。我改成自适应，再跑一遍测试。',
    interject: '顺便把按钮也调大一点',
    received: '任务进行中发来，已插入',
    cardTwo: { title: '4 步 · 38s', steps: [['edit', 'src/styles/form.css'], ['edit', 'src/components/button.css'], ['shell', 'pnpm test'], ['shell', 'git diff --stat']] },
    last: '改好了。表单在小屏上会占满宽度，按钮高度从 36px 调到 44px，测试全部通过。',
    note: '示意对话，内容因任务和模型而异。',
  },
  faq: {
    eyebrow: '常见问题',
    title: '常见问题',
    text: '没找到答案？页面底部有使用文档、隐私政策和条款与条件。',
    items: [
      ['要花钱吗？', 'HailIt 免费，源码公开，由 Causally Inc. 开发和运营。agent 用的模型是你自己的，费用由你和它的服务商结算。'],
      ['消息和代码会经过你们的服务器吗？', '不会。消息经飞书或 Lark 送达，代码留在你的电脑上，模型用你自己的，也不用注册账号。只有你亲手接上 JellIt 时，交来的事会经我们的中转传一段密文，我们看不到内容。'],
      ['什么时候会来问我？', '该问什么，由你在 agent 里的设置决定。它要问的会变成一张卡片，点一下就行；也可以改成自动允许。'],
      ['需要服务器或公网地址吗？', '不需要。你的电脑主动连接飞书或 Lark，不用域名，也不用内网穿透。电脑要开着、连着网。'],
      ['能在哪些系统上用？', 'Windows 10 和 11、macOS（Apple 芯片与 Intel 芯片）、Debian 与 Ubuntu 有安装包；装了 Node.js 24 的电脑也可以用一条命令安装。'],
    ],
  },
  start: { eyebrow: '开始用', title: ['打开，扫码，', '就能用'], text: '安装包自带所需的一切，不用碰终端。', extra: '或者用一条命令安装' },
  download: {
    title: '下载',
    lead: '选你电脑的系统，打开安装包，用飞书或 Lark 扫码。',
    mine: '适合这台电脑',
    version: '版本',
    sums: '校验值',
    cards: [
      { os: 'windows', name: 'Windows', needs: 'Windows 10 或 11 · 不需要管理员', files: [['x64.exe', '下载 Windows 版']] },
      { os: 'macos', name: 'macOS', needs: '装好后从「应用程序」打开', files: [['arm64.pkg', 'Apple 芯片'], ['x64.pkg', 'Intel 芯片']] },
      { os: 'linux', name: 'Linux', needs: 'Debian 与 Ubuntu · 装好后从应用列表打开', files: [['amd64.deb', 'x64 deb'], ['arm64.deb', 'ARM64 deb']] },
    ],
    command: { title: '用一条命令安装', text: '三个系统都能用，需要 Node.js 24.22.3 以上的 24 版，或 26.13.1 以上的版本。终端里会显示二维码，扫码之后同上。' },
    steps: {
      title: '装好以后',
      items: [
        ['打开 HailIt', '浏览器里出现一张网页，点「用飞书扫码」。'],
        ['扫码', '用飞书或 Lark App 扫码，按提示创建或选择一个机器人应用。扫码的人成为管理员。'],
        ['说第一句话', '打开和机器人的私聊，直接说要做什么。电脑上要先有一个已经登录的 agent。'],
      ],
    },
    more: '所有版本与更新说明',
  },
  copy: { idle: '复制', done: '已复制' },
  foot: {
    label: '页脚',
    tagline: '出门以后，在手机上的飞书里接着指挥电脑上的 agent。',
    docs: '文档',
    feedback: '说说用得怎么样',
    legal: '条款',
    about: '关于我们',
    privacy: '隐私政策',
    terms: '条款与条件',
    more: '更多产品',
    family: [
      { name: 'SayIt', href: 'https://sayit.causally.xyz/', text: '碎碎念理成笔记' },
      { name: 'JellIt', href: 'https://jellit.causally.xyz/', text: '小事交给 Jennifer' },
      { name: 'GleanIt', href: 'https://gleanit.causally.xyz/', text: '让 AI 记住你的偏好' },
    ],
    license: '以 MITNC 许可公开源码',
    quirk: '说一句，它动手。',
  },
};

const en: typeof zh = {
  prefix: '/en',
  skip: 'Skip to content',
  nav: { label: 'Site', how: 'How it works', features: 'Features', faq: 'FAQ', download: 'Download', lang: 'Language' },
  home: 'Home',
  crumbs: 'Breadcrumb',
  missing: { title: 'This page does not exist', text: 'The link may have changed. Head back home.', back: 'Return home' },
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
    title: ['Your agent works.', 'You live.'],
    lead: 'Direct the agent on your computer from Feishu or Lark on your phone. Say it, and it gets to work. When it needs your nod, one tap is enough.',
    download: 'Download',
    start: 'Quick start',
    meta: ['Free, with public source', 'Windows, Mac and Linux', 'Messages and code do not pass through our servers'],
  },
  how: {
    eyebrow: 'How it works',
    title: 'Say it, and it gets to work',
    text: 'Hand over work the way you message a colleague. It happens on your computer, and every step and result comes back to the chat.',
    saidLabel: 'You say in Feishu or Lark',
    said: 'Write up this week’s merged changes as release notes, add them to the CHANGELOG, run the tests, and push if all is well.',
    quote: ['“', '”'],
    gotLabel: 'What comes back',
    project: 'Project group · my-app',
    title2: 'Release notes are ready',
    rows: [['Content', 'Three new features and five fixes, the important ones first.'], ['Tests', 'All pass.']],
    askLabel: 'Needs your nod: push to the remote',
    asks: [['Allow', 'Push this once'], ['Don’t ask again', 'No more questions until this turn ends'], ['Deny', 'Hold the push and keep talking']],
  },
  features: {
    eyebrow: 'Features',
    title: 'You are out. The work moves on.',
    text: 'It connects and forwards, and leaves the way your agent works alone.',
    cells: [
      ['For the agent you already use', 'Claude Code, Codex, DeepSeek Harness, Ultra Code and OpenCode 2, with the sign-in and models already on your computer.'],
      ['Know every step', 'Your phone gives a light nudge at each step, without another message in the chat. One command turns it off.'],
      ['Step in any time', 'Changed your mind halfway? Send a message. The agent reads it before its next step, without waiting for the task to end.'],
      ['One group per project', 'Just talk in the group, no @ needed. Every topic keeps its own context, so tasks can run side by side.'],
      ['Everything at a glance', 'Send “menu” in the direct chat to see all your projects on one card, with whatever waits for you on top.'],
      ['Take it all with you', 'Conversations and settings go into one file, ready for another computer.'],
    ],
  },
  chat: {
    eyebrow: 'In the group',
    title: 'Like chatting with a colleague',
    text: 'Everything it says arrives as a normal message. Tool calls fold into a card you can open for details or scroll past.',
    label: 'Example conversation',
    name: 'Project group',
    ask: 'The login page breaks on phones. Can you fix it?',
    first: 'Let me look at the login page layout first.',
    cardOne: { title: '3 steps · 12s', steps: [['read', 'src/pages/login.tsx'], ['grep', 'min-width'], ['read', 'src/styles/form.css']] },
    second: 'Found it: the form has a fixed width of 480px. I’ll make it fluid and run the tests.',
    interject: 'Make the buttons a bit bigger too',
    received: 'Sent mid-task, already inserted',
    cardTwo: { title: '4 steps · 38s', steps: [['edit', 'src/styles/form.css'], ['edit', 'src/components/button.css'], ['shell', 'pnpm test'], ['shell', 'git diff --stat']] },
    last: 'Done. The form now fills small screens, buttons grew from 36px to 44px, and all tests pass.',
    note: 'An illustration. Results depend on the task and model.',
  },
  faq: {
    eyebrow: 'FAQ',
    title: 'Questions',
    text: 'Not answered here? The docs, the Privacy Policy and the Terms & Conditions are linked at the bottom of the page.',
    items: [
      ['Does it cost anything?', 'HailIt is free and its source is public. Causally Inc. develops and runs it. The agent uses your own model, and you settle its cost with its provider.'],
      ['Do my messages and code pass through your servers?', 'No. Messages travel through Feishu or Lark, your code stays on your computer, the model is your own, and there is no account to create. Only when you connect JellIt yourself do the tasks it hands over pass through our relay, encrypted so that we cannot read them.'],
      ['When does it ask me?', 'The settings in your agent decide what needs asking. Each question becomes a card you answer with one tap. You can also have it allow everything automatically.'],
      ['Do I need a server or a public address?', 'No. Your computer connects out to Feishu or Lark, with no domain and no tunnel. It does need to be on and online.'],
      ['Which systems does it run on?', 'There are installers for Windows 10 and 11, macOS (Apple and Intel chips), and Debian and Ubuntu. Any of these computers with Node.js 24 can also install it with a single command.'],
    ],
  },
  start: { eyebrow: 'Get started', title: ['Open it, scan,', 'done'], text: 'The installer brings everything it needs, no terminal involved.', extra: 'Or install with one command' },
  download: {
    title: 'Download',
    lead: 'Pick your system, open the installer, and scan with Feishu or Lark.',
    mine: 'For this computer',
    version: 'Version',
    sums: 'Checksum',
    cards: [
      { os: 'windows', name: 'Windows', needs: 'Windows 10 or 11 · no administrator needed', files: [['x64.exe', 'Download for Windows']] },
      { os: 'macos', name: 'macOS', needs: 'Open it from Applications once installed', files: [['arm64.pkg', 'Apple chip'], ['x64.pkg', 'Intel chip']] },
      { os: 'linux', name: 'Linux', needs: 'Debian and Ubuntu · open it from your app list', files: [['amd64.deb', 'x64 deb'], ['arm64.deb', 'ARM64 deb']] },
    ],
    command: { title: 'Install with one command', text: 'Works on all three systems. Needs Node.js 24 from 24.22.3 on, or 26.13.1 and later. The terminal shows a QR code; scan it and continue as below.' },
    steps: {
      title: 'Once it is installed',
      items: [
        ['Open HailIt', 'A page appears in your browser. Choose to scan with Feishu.'],
        ['Scan', 'Scan with the Feishu or Lark app and create or choose a bot app when asked. Whoever scans becomes the admin.'],
        ['Say the first thing', 'Open the direct chat with the bot and say what you want done. The computer needs an agent that is already signed in.'],
      ],
    },
    more: 'All versions and release notes',
  },
  copy: { idle: 'Copy', done: 'Copied' },
  foot: {
    label: 'Footer',
    tagline: 'Direct the agent on your computer from Feishu or Lark on your phone.',
    docs: 'Docs',
    feedback: 'Tell us how it feels',
    legal: 'Legal',
    about: 'About Us',
    privacy: 'Privacy Policy',
    terms: 'Terms & Conditions',
    more: 'More products',
    family: [
      { name: 'SayIt', href: 'https://sayit.causally.xyz/', text: 'Ramble in. Clear notes out.' },
      { name: 'JellIt', href: 'https://jellit.causally.xyz/', text: 'Hand small things to Jennifer' },
      { name: 'GleanIt', href: 'https://gleanit.causally.xyz/', text: 'Your AI remembers what you prefer' },
    ],
    license: 'Source available under MITNC',
    quirk: 'Say it, and it gets to work.',
  },
};

export function useText(): ComputedRef<typeof zh> {
  const { lang } = useData();
  return computed(() => (lang.value === 'en' ? en : zh));
}

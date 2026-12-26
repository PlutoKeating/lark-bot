import { defineConfig, type HeadConfig } from 'vitepress';

const ORIGIN = 'https://lark-bot.plutokeating.beer';
const urlOf = (page: string): string =>
  `${ORIGIN}/${page.replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '')}`;

export default defineConfig({
  srcDir: 'docs',
  title: 'lark-bot',
  titleTemplate: ':title · lark-bot',
  cleanUrls: true,
  appearance: 'dark',
  sitemap: { hostname: ORIGIN },
  locales: {
    root: {
      label: '中文',
      lang: 'zh-CN',
      description: '把飞书和 Lark 变成所有 agent 的界面，现已支持 DeepSeek Harness、Ultra Code 和 OpenCode。开源，运行在你自己的电脑上，没有后端服务。',
    },
    en: {
      label: 'English',
      lang: 'en',
      description: 'Feishu and Lark as the interface of every agent. Works with DeepSeek Harness, Ultra Code and OpenCode today. Open source, runs on your own machine, no backend service.',
    },
  },
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/logo.svg' }],
    ['link', { rel: 'icon', sizes: '32x32', href: '/favicon.ico' }],
    ['link', { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' }],
    ['meta', { name: 'author', content: 'PlutoKeating' }],
    ['meta', { name: 'theme-color', content: '#161827' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:site_name', content: 'lark-bot' }],
    ['meta', { property: 'og:image', content: `${ORIGIN}/og.png` }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
  ],
  markdown: {
    theme: { light: 'github-light', dark: 'github-dark' },
    codeCopyButtonTitle: '复制 / Copy',
  },
  transformHead({ page, title, description }): HeadConfig[] {
    if (page === '404.md') return [['meta', { name: 'robots', content: 'noindex' }]];
    const chinese = page.replace(/^en\//, '');
    return [
      ['link', { rel: 'canonical', href: urlOf(page) }],
      ['link', { rel: 'alternate', hreflang: 'zh-CN', href: urlOf(chinese) }],
      ['link', { rel: 'alternate', hreflang: 'en', href: urlOf(`en/${chinese}`) }],
      ['meta', { property: 'og:title', content: title }],
      ['meta', { property: 'og:description', content: description }],
      ['meta', { property: 'og:url', content: urlOf(page) }],
    ];
  },
});

import { defineConfig, type HeadConfig } from 'vitepress';

const ORIGIN = 'https://lark-bot.plutokeating.beer';
const urlOf = (page: string): string =>
  `${ORIGIN}/${page.replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '')}`;

export default defineConfig({
  srcDir: 'docs',
  title: 'HailIt',
  titleTemplate: ':title · HailIt',
  cleanUrls: true,
  appearance: 'dark',
  sitemap: { hostname: ORIGIN },
  locales: {
    root: {
      label: '中文',
      lang: 'zh-CN',
      description: '可靠的手：在手机上的飞书和 Lark 里，指挥你电脑上已经装好的 Claude Code、Codex、DeepSeek Harness、Ultra Code 和 OpenCode。免费，源码公开，消息和代码不经过我们的服务器。',
    },
    en: {
      label: 'English',
      lang: 'en',
      description: 'The reliable hand: direct the Claude Code, Codex, DeepSeek Harness, Ultra Code or OpenCode already on your computer from Feishu and Lark. Free, with public source; messages and code do not pass through our servers.',
    },
  },
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/logo.svg' }],
    ['link', { rel: 'icon', sizes: '32x32', href: '/favicon.ico' }],
    ['link', { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' }],
    ['meta', { name: 'author', content: 'Causally Inc.' }],
    ['meta', { name: 'theme-color', content: '#0d1613' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:site_name', content: 'HailIt' }],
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

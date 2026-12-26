import type { Theme } from 'vitepress';
import MailLink from './components/MailLink.vue';
import SiteLayout from './SiteLayout.vue';
import './family.css';
import './site.css';

export default {
  Layout: SiteLayout,
  enhanceApp: ({ app }) => { app.component('MailLink', MailLink); },
} satisfies Theme;

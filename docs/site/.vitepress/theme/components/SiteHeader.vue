<script setup lang="ts">
import { useData, useRoute } from 'vitepress';
import { computed } from 'vue';
import { useText } from '../i18n';
import BrandLink from './BrandLink.vue';

const { page, lang } = useData();
const route = useRoute();
const t = useText();

/** This page in both languages; an unknown address leads to the two home pages. */
const langs = computed(() => {
  const path = page.value.isNotFound ? '/' : route.path.replace(/^\/en(?=\/|$)/, '') || '/';
  return [
    { name: '中', code: 'zh-CN', href: path, current: lang.value !== 'en' },
    { name: 'EN', code: 'en', href: `/en${path}`, current: lang.value === 'en' },
  ];
});
</script>

<template>
  <header class="site-header" data-skel="header">
    <BrandLink />
    <nav class="site-nav" :aria-label="t.nav.label">
      <a :href="`${t.prefix}/#how`" data-skel="nav-link">{{ t.nav.how }}</a>
      <a :href="`${t.prefix}/#features`" data-skel="nav-link">{{ t.nav.features }}</a>
      <a :href="`${t.prefix}/#faq`" data-skel="nav-link">{{ t.nav.faq }}</a>
      <a :href="`${t.prefix}/download`" :aria-current="route.path.endsWith('/download') ? 'page' : undefined" data-skel="nav-link">{{ t.nav.download }}</a>
    </nav>
    <nav class="site-lang" :aria-label="t.nav.lang" data-skel="lang">
      <a v-for="item in langs" :key="item.code" :href="item.href" :hreflang="item.code" :lang="item.code" :aria-current="item.current ? 'true' : undefined" data-skel="lang-cell">{{ item.name }}</a>
    </nav>
  </header>
</template>

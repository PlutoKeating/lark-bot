<script setup lang="ts">
import { useData } from 'vitepress';
import DocPage from './components/DocPage.vue';
import DownloadPage from './components/DownloadPage.vue';
import HomePage from './components/HomePage.vue';
import InfoPage from './components/InfoPage.vue';
import SiteFooter from './components/SiteFooter.vue';
import SiteHeader from './components/SiteHeader.vue';
import { useText } from './i18n';

const { page, frontmatter } = useData();
const t = useText();
</script>

<template>
  <a class="site-skip" href="#main">{{ t.skip }}</a>
  <div class="site-page">
    <div class="site-frame">
      <SiteHeader />
      <main id="main" class="site-main" tabindex="-1" data-skel="stack">
        <header v-if="page.isNotFound" class="site-head">
          <h1 class="site-h1" data-skel="page-title">{{ t.missing.title }}</h1>
          <p class="site-lead">{{ t.missing.text }}</p>
          <div class="site-actions"><a class="site-btn" :href="`${t.prefix}/`">{{ t.missing.back }}</a></div>
        </header>
        <HomePage v-else-if="frontmatter.layout === 'home'" />
        <DownloadPage v-else-if="frontmatter.layout === 'download'" />
        <InfoPage v-else-if="frontmatter.layout === 'info'" />
        <DocPage v-else />
      </main>
      <SiteFooter />
    </div>
  </div>
</template>

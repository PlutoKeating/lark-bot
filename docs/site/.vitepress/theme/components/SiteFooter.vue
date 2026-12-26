<script setup lang="ts">
import { useData, useRoute } from 'vitepress';
import { REPO, YEAR, feedback, useText } from '../i18n';
import BrandLink from './BrandLink.vue';

const { lang } = useData();
const route = useRoute();
const t = useText();
const legal = ['about', 'privacy', 'terms'] as const;
</script>

<template>
  <footer class="site-footer" data-skel="footer">
    <div class="site-footer-grid">
      <div class="site-footer-brand">
        <BrandLink foot />
        <p class="site-footer-tagline">{{ t.foot.tagline }}</p>
        <p class="site-footer-links">
          <a :href="`${t.prefix}/guide/quickstart`">{{ t.foot.docs }}</a>
          <a :href="REPO">GitHub</a>
          <a :href="feedback(lang)">{{ t.foot.feedback }}</a>
        </p>
      </div>
      <nav class="site-footer-col" :aria-label="t.foot.label">
        <p class="site-footer-title" data-skel="foot-title">{{ t.foot.legal }}</p>
        <a v-for="page in legal" :key="page" :href="`${t.prefix}/${page}`" :aria-current="route.path === `${t.prefix}/${page}` ? 'page' : undefined" data-skel="foot-link">{{ t.foot[page] }}</a>
      </nav>
      <div class="site-footer-col">
        <p class="site-footer-title">{{ t.foot.more }}</p>
        <a v-for="item in t.foot.family" :key="item.name" class="site-footer-product" :href="item.href"><span>{{ item.name }}</span><span class="site-footer-product-text">{{ item.text }}</span></a>
      </div>
    </div>
    <div class="site-footer-bottom" data-skel="foot-bottom">
      <p>© {{ YEAR }} Causally Inc. · {{ t.foot.license }}</p>
      <p class="site-footer-quirk">{{ t.foot.quirk }}</p>
    </div>
  </footer>
</template>

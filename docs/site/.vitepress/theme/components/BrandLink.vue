<script setup lang="ts">
import { useText } from '../i18n';

defineProps<{ foot?: boolean }>();
const t = useText();
</script>

<template>
  <a class="site-brand" :class="{ 'is-foot': foot }" :href="`${t.prefix}/`"><img src="/logo.svg" alt="" :width="foot ? 28 : 32" :height="foot ? 28 : 32" :data-skel="foot ? 'foot-icon' : 'brand-icon'"><span class="site-wordmark" data-skel="wordmark"><span class="site-wordmark-name">Hail</span>It</span></a>
</template>

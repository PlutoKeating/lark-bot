<script setup lang="ts">
defineProps<{ id: string; head: { eyebrow: string; title: string; text: string } }>();
</script>

<template>
  <section :id="id" class="site-block">
    <div class="site-block-head" data-skel="section-head">
      <p class="site-eyebrow" data-skel="eyebrow">{{ head.eyebrow }}</p>
      <h2 class="site-h2 is-center" data-skel="h2">{{ head.title }}</h2>
      <p class="site-block-sub" data-skel="section-sub">{{ head.text }}</p>
    </div>
    <slot />
  </section>
</template>

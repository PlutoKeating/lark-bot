<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { INSTALL, REPO, VERSION, asset, useText } from '../i18n';
import CommandLine from './CommandLine.vue';

const t = useText();
const mine = ref('');
onMounted(() => {
  const agent = navigator.userAgent;
  mine.value = /Android|iPhone|iPad/i.test(agent) ? '' : /Windows/i.test(agent) ? 'windows' : /Mac OS/i.test(agent) ? 'macos' : /Linux/i.test(agent) ? 'linux' : '';
});
/** The visitor's own system first. */
const cards = computed(() => [...t.value.download.cards].sort((a, b) => Number(b.os === mine.value) - Number(a.os === mine.value)));
</script>

<template>
  <header class="site-head">
    <h1 class="site-h1" data-skel="page-title">{{ t.download.title }}</h1>
    <p class="site-lead">{{ t.download.lead }}</p>
  </header>

  <section class="site-section">
    <div class="site-dl-grid">
      <article v-for="card in cards" :key="card.os" class="site-dl-card" :class="{ 'is-mine': card.os === mine }">
        <p v-if="card.os === mine" class="site-dl-mine">{{ t.download.mine }}</p>
        <h2 class="site-card-title">{{ card.name }}</h2>
        <p class="site-card-text">{{ card.needs }}</p>
        <p class="site-dl-version">{{ t.download.version }} {{ VERSION }}</p>
        <div class="site-dl-buttons"><a v-for="[file, label] in card.files" :key="file" class="site-btn" :href="asset(file)">{{ label }}</a></div>
        <p class="site-dl-meta">SHA-256{{ ' ' }}<template v-for="([file, label], index) in card.files" :key="file">{{ index ? ' · ' : '' }}<a :href="`${asset(file)}.sha256`">{{ card.files.length > 1 ? label : t.download.sums }}</a></template></p>
      </article>
    </div>
  </section>

  <section id="command" class="site-section">
    <h2 class="site-h2">{{ t.download.command.title }}</h2>
    <p class="site-section-text">{{ t.download.command.text }}</p>
    <CommandLine :command="INSTALL" />
  </section>

  <section class="site-section">
    <h2 class="site-h2">{{ t.download.steps.title }}</h2>
    <ol class="site-feats">
      <li v-for="([title, text], index) in t.download.steps.items" :key="title" class="site-feat" data-skel="card">
        <span class="site-feat-num" aria-hidden="true">0{{ index + 1 }}</span>
        <h3 class="site-feat-title" data-skel="card-title">{{ title }}</h3>
        <p class="site-feat-text" data-skel="card-text">{{ text }}</p>
      </li>
    </ol>
    <p class="site-actions">
      <a class="site-accent-link" :href="`${t.prefix}/guide/quickstart`">{{ t.hero.start }} <span class="site-arrow" aria-hidden="true">→</span></a>
      <a class="site-accent-link" :href="`${REPO}/releases`">{{ t.download.more }} <span class="site-arrow" aria-hidden="true">↗</span></a>
    </p>
  </section>
</template>

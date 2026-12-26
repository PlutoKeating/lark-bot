<script setup lang="ts">
import { useText } from '../i18n';
import art from '../../../../../assets/brand/hailit-square.svg?url';
import ChatStage from './ChatStage.vue';
import PlusIcon from './PlusIcon.vue';
import SiteBlock from './SiteBlock.vue';

const t = useText();
</script>

<template>
  <section class="site-hero" data-skel="hero">
    <img class="site-hero-icon" src="/logo.svg" alt="" width="112" height="112" data-skel="hero-icon">
    <h1 class="site-h1" data-skel="hero-title"><template v-for="part in t.hero.title" :key="part"><span class="phrase">{{ part }}</span>{{ t.prefix ? ' ' : '' }}</template></h1>
    <p class="site-lead" data-skel="hero-sub">{{ t.hero.lead }}</p>
    <div class="site-actions is-center">
      <a class="site-btn" :href="`${t.prefix}/download`" data-skel="btn-primary">{{ t.hero.download }}</a>
      <a class="site-btn is-ghost" :href="`${t.prefix}/guide/quickstart`" data-skel="btn-secondary">{{ t.hero.start }} <span class="site-arrow" aria-hidden="true">→</span></a>
    </div>
    <p class="site-meta" data-skel="hero-micro">{{ t.hero.meta.join(' · ') }}</p>
  </section>

  <SiteBlock id="how" :head="t.how">
    <div class="site-demo" data-skel="demo">
      <div class="site-demo-said">
        <p class="site-label">{{ t.how.saidLabel }}</p>
        <blockquote><p><span class="site-quote" aria-hidden="true">{{ t.how.quote[0] }}</span>{{ t.how.said }}<span class="site-quote" aria-hidden="true">{{ t.how.quote[1] }}</span></p></blockquote>
      </div>
      <div class="site-demo-got">
        <p class="site-label">{{ t.how.gotLabel }}</p>
        <div class="site-note-head"><p class="site-note-project">{{ t.how.project }}</p><h3 class="site-note-title">{{ t.how.title2 }}</h3></div>
        <dl class="site-note-rows"><div v-for="[name, text] in t.how.rows" :key="name"><dt>{{ name }}</dt><dd>{{ text }}</dd></div></dl>
        <p class="site-label is-todo">{{ t.how.askLabel }}</p>
        <ul class="site-todos"><li v-for="[name, text] in t.how.asks" :key="name"><span class="site-todo-when">{{ name }}</span><span>{{ text }}</span></li></ul>
      </div>
    </div>
  </SiteBlock>

  <SiteBlock id="features" :head="t.features">
    <div class="site-feats">
      <div v-for="[title, text] in t.features.cells" :key="title" class="site-feat" data-skel="card">
        <h3 class="site-feat-title" data-skel="card-title">{{ title }}</h3>
        <p class="site-feat-text" data-skel="card-text">{{ text }}</p>
      </div>
    </div>
  </SiteBlock>

  <SiteBlock id="chat" :head="t.chat"><ChatStage /></SiteBlock>

  <SiteBlock id="faq" :head="t.faq">
    <div class="site-faq" data-skel="faq">
      <details v-for="([question, answer], index) in t.faq.items" :key="question" class="site-faq-item" :open="index === 0">
        <summary class="site-faq-q" data-skel="faq-q"><span>{{ question }}</span><PlusIcon /></summary>
        <p class="site-faq-a" data-skel="faq-a">{{ answer }}</p>
      </details>
    </div>
  </SiteBlock>

  <section id="start" class="site-start" data-skel="band">
    <div class="site-start-text">
      <p class="site-eyebrow">{{ t.start.eyebrow }}</p>
      <h2 class="site-start-title" data-skel="band-title"><template v-for="part in t.start.title" :key="part"><span class="phrase">{{ part }}</span>{{ t.prefix ? ' ' : '' }}</template></h2>
      <p class="site-start-sub">{{ t.start.text }}</p>
      <div class="site-actions">
        <a class="site-btn" :href="`${t.prefix}/download`">{{ t.hero.download }}</a>
        <a class="site-btn is-ghost" :href="`${t.prefix}/guide/quickstart`">{{ t.hero.start }} <span class="site-arrow" aria-hidden="true">→</span></a>
      </div>
      <a class="site-accent-link site-start-extra" :href="`${t.prefix}/download#command`">{{ t.start.extra }} <span class="site-arrow" aria-hidden="true">→</span></a>
    </div>
    <div class="site-start-art" aria-hidden="true" data-skel="band-art"><img :src="art" alt="" width="400" height="400"></div>
  </section>
</template>

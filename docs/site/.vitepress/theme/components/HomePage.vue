<script setup lang="ts">
import { DOWNLOAD, INSTALL, useText } from '../i18n';
import ArrowIcon from './ArrowIcon.vue';
import CellRail from './CellRail.vue';
import ChatStage from './ChatStage.vue';
import CommandLine from './CommandLine.vue';

const t = useText();
</script>

<template>
  <section class="hero frame">
    <h1 class="display"><template v-for="part in t.hero.title.split(/(?<=[，.])\s*/u)" :key="part"><span>{{ part }}</span>{{ " " }}</template></h1>
    <p class="lead">{{ t.hero.lead }}</p>
    <div class="actions">
      <a class="button-solid" :href="DOWNLOAD">{{ t.hero.start }}</a>
      <a class="link-arrow" :href="`${t.prefix}/guide/quickstart`">{{ t.hero.source }}<ArrowIcon /></a>
    </div>
    <p class="meta-line">{{ t.hero.meta }}</p>
    <ChatStage />
  </section>
  <section v-for="(section, id) in { agents: t.agents, highlights: t.highlights, control: t.control, local: t.local }" :id="id" :key="id" class="section">
    <div class="frame">
      <h2 class="title">{{ section.title }}</h2>
      <p class="section-lead">{{ section.lead }}</p>
      <CellRail :cells="section.cells" />
    </div>
  </section>
  <section class="section close">
    <div class="frame">
      <h2 class="monument">{{ t.close.title }}</h2>
      <p class="section-lead">{{ t.close.note }}</p>
      <CommandLine :command="INSTALL" />
      <div class="actions"><a class="button-line" :href="`${t.prefix}/guide/quickstart`">{{ t.close.docs }}<ArrowIcon /></a></div>
    </div>
  </section>
</template>

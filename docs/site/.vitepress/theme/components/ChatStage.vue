<script setup lang="ts">
import { useText } from '../i18n';
import PlusIcon from './PlusIcon.vue';

const t = useText();
</script>

<template>
  <figure class="stage">
    <div class="chat" role="group" :aria-label="t.chat.label">
      <div class="chat-head">{{ t.chat.name }}</div>
      <div class="chat-body">
        <p class="bubble mine">{{ t.chat.ask }}</p>
        <p class="bubble">{{ t.chat.first }}</p>
        <details class="process site-faq-item">
          <summary><span>{{ t.chat.cardOne.title }}</span><PlusIcon /></summary>
          <ul><li v-for="[tool, arg] in t.chat.cardOne.steps" :key="arg"><b>{{ tool }}</b><code>{{ arg }}</code></li></ul>
        </details>
        <p class="bubble">{{ t.chat.second }}</p>
        <div class="mine-group">
          <p class="bubble mine">{{ t.chat.interject }}</p>
          <small>{{ t.chat.received }}</small>
        </div>
        <details class="process site-faq-item" open>
          <summary><span>{{ t.chat.cardTwo.title }}</span><PlusIcon /></summary>
          <ul><li v-for="[tool, arg] in t.chat.cardTwo.steps" :key="arg"><b>{{ tool }}</b><code>{{ arg }}</code></li></ul>
        </details>
        <p class="bubble">{{ t.chat.last }}</p>
      </div>
    </div>
    <figcaption>{{ t.chat.note }}</figcaption>
  </figure>
</template>

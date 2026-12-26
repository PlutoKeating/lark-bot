<script setup lang="ts">
import { ref } from 'vue';
import { useText } from '../i18n';

const props = defineProps<{ command: string }>();
const t = useText();
const copied = ref(false);

async function copy(): Promise<void> {
  await navigator.clipboard.writeText(props.command);
  copied.value = true;
  setTimeout(() => { copied.value = false; }, 1800);
}
</script>

<template>
  <div class="site-command">
    <code>{{ command }}</code>
    <button type="button" class="site-copy" :aria-label="`${t.copy.idle}: ${command}`" @click="copy"><span aria-live="polite">{{ copied ? t.copy.done : t.copy.idle }}</span></button>
  </div>
</template>

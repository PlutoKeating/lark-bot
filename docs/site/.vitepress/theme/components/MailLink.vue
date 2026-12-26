<script setup lang="ts">
import { CONTACT } from '../i18n';

// Cloudflare would rewrite a bare address into a link only a script can read; these marks keep it as it is.
const link = `<!--email_off--><a href="mailto:${CONTACT}">${CONTACT}</a><!--/email_off-->`;
</script>

<template><span v-html="link" /></template>

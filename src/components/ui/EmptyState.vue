<script setup lang="ts">
import Icon from './Icon.vue';

withDefaults(defineProps<{ icon?: string; title: string; description?: string }>(), { icon: 'layers' });
</script>

<template>
  <div class="ps-empty">
    <div class="ps-empty__icon"><Icon :name="icon" :size="28" :stroke="1.3" /></div>
    <div style="font-weight: 500; color: var(--ps-text-2)">{{ title }}</div>
    <div v-if="description" style="max-width: 360px; line-height: 1.6">{{ description }}</div>
    <slot />
  </div>
</template>

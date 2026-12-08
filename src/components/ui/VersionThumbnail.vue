<script setup lang="ts">
import SnapshotPreview from './SnapshotPreview.vue';
const props = defineProps<{ html: string }>();
</script>
<template>
  <div class="thumbnail" aria-hidden="true"><SnapshotPreview :html="props.html" loading="lazy" tabindex="-1" title="版本缩略图" /></div>
</template>
<style scoped>
.thumbnail { width: 86px; height: 57px; flex: none; overflow: hidden; background: white; border: 1px solid var(--ps-border); border-radius: 5px; pointer-events: none; }
.thumbnail :deep(iframe) { width: 1032px; height: 684px; transform: scale(.0833333); transform-origin: top left; border: 0; color-scheme: light; }
</style>

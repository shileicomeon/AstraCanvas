<script setup lang="ts">
import { watch } from 'vue';
import { useCanvas } from '@/editor/useCanvas';

const props = withDefaults(defineProps<{
  html: string;
  pageId?: string;
  title: string;
  pages?: { id: string; html: string }[];
  loading?: 'eager' | 'lazy';
}>(), { pages: () => [], loading: 'eager' });
const emit = defineEmits<{ navigate: [id: string] }>();
const canvas = useCanvas(true);
const frame = canvas.iframeRef;
defineExpose({ frame });

canvas.configure({
  annotations: () => [],
  showAnnotations: () => false,
  onHtmlChange: () => {},
  onAnnotationClick: () => {},
  onBubbleClick: () => {},
  onCommentSubmit: () => {},
  prototypePages: () => props.pages.length ? props.pages : [{ id: props.pageId ?? 'snapshot', html: props.html }],
  onPrototypeNavigate: id => emit('navigate', id)
});

watch([() => props.html, () => props.pageId, frame], ([html, pageId, element]) => {
  if (element) canvas.load(html, pageId ?? 'snapshot');
}, { immediate: true, flush: 'post' });
</script>

<template>
  <iframe ref="frame" class="snapshot-preview" :title="title" :loading="loading"
    sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads" />
</template>

<style scoped>
.snapshot-preview { width: 100%; height: 100%; min-width: 0; min-height: 0; border: 0; background: white; color-scheme: light; }
</style>

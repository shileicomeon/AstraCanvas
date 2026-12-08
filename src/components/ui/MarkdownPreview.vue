<script setup lang="ts">
import { computed, ref } from 'vue';
import { renderMarkdown } from '@/lib/markdown';

const props = defineProps<{ source: string }>();
const documentView = ref<HTMLElement | null>(null);
const rendered = computed(() => renderMarkdown(props.source));

function openAnchor(event: MouseEvent) {
  const anchor = (event.target as Element | null)?.closest<HTMLAnchorElement>('a[href^="#"]');
  if (!anchor) return;
  event.preventDefault();
  let id = anchor.getAttribute('href')?.slice(1) ?? '';
  try { id = decodeURIComponent(id); } catch { return; }
  if (id) documentView.value?.querySelector('#' + CSS.escape(id))?.scrollIntoView({ block: 'nearest' });
}
</script>

<template>
  <article ref="documentView" class="markdown-preview" v-html="rendered" @click="openAnchor" />
</template>

<style scoped>
.markdown-preview { min-width: 0; line-height: 1.75; overflow-wrap: anywhere; }
.markdown-preview :deep(:is(h1, h2, h3, h4, h5, h6)) { margin: 1em 0 .45em; line-height: 1.3; }
.markdown-preview :deep(h1) { font-size: clamp(22px, 4vw, 29px); }
.markdown-preview :deep(h2) { font-size: 20px; padding-top: .45em; border-top: 1px solid var(--ps-border); }
.markdown-preview :deep(h3) { font-size: 16px; }
.markdown-preview :deep(h4) { font-size: 14px; }
.markdown-preview :deep(:is(p, ul, ol, blockquote)) { margin: .55em 0; }
.markdown-preview :deep(:is(ul, ol)) { padding-left: 1.5em; }
.markdown-preview :deep(blockquote) { padding-inline: 12px; border-left: 3px solid var(--ps-border-strong); color: var(--ps-text-2); }
.markdown-preview :deep(pre) { overflow-x: auto; padding: 12px; border-radius: var(--ps-radius); background: var(--ps-surface-2); }
.markdown-preview :deep(code) { font-size: .9em; }
.markdown-preview :deep(:not(pre) > code) { padding: 2px 4px; border-radius: 4px; background: var(--ps-surface-3); }
.markdown-preview :deep(table) { display: block; width: max-content; max-width: 100%; overflow-x: auto; border-collapse: collapse; margin: 12px 0; }
.markdown-preview :deep(:is(th, td)) { padding: 6px 9px; border: 1px solid var(--ps-border); text-align: left; }
.markdown-preview :deep(th) { background: var(--ps-surface-2); }
.markdown-preview :deep(img) { max-width: 100%; height: auto; }
</style>

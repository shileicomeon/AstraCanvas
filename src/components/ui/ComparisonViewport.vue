<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import SnapshotPreview from './SnapshotPreview.vue';

const props = defineProps<{ html: string; title: string; width: number; fit: boolean; inactive?: boolean }>();
type ScrollPosition = { path: number[]; id: string | null; x: number; y: number };
const emit = defineEmits<{ scroll: [position: ScrollPosition] }>();
const snapshot = ref<InstanceType<typeof SnapshotPreview> | null>(null);
const token = Math.random().toString(36).slice(2);
let lastPosition: ScrollPosition | null = null;

// Embedded in each snapshot so scrolling works across opaque iframe origins.
function initializeScrollSync(token: string) {
  let receiving = false;
  document.addEventListener('scroll', event => {
    if (receiving) return;
    const element = event.target === document ? document.documentElement : event.target as Element;
    if (!(element instanceof Element)) return;
    const path: number[] = [];
    if (element !== document.documentElement) {
      let node: Element | null = element;
      while (node?.parentElement) {
        path.unshift(Array.prototype.indexOf.call(node.parentElement.children, node));
        node = node.parentElement;
      }
    }
    parent.postMessage({ source: 'ps-comparison-scroll', token, position: {
      path, id: element.getAttribute('data-ps-id'),
      x: element === document.documentElement ? scrollX : element.scrollLeft,
      y: element === document.documentElement ? scrollY : element.scrollTop
    } }, '*');
  }, true);
  window.addEventListener('message', event => {
    const data = event.data;
    if (event.source !== parent || data?.source !== 'ps-comparison-host' || data.token !== token) return;
    const position = data.position;
    let element: Element | null = document.documentElement;
    if (position.id) element = document.querySelector('[data-ps-id="' + CSS.escape(position.id) + '"]');
    else for (const index of position.path) element = element?.children[index] ?? null;
    if (!element) return;
    receiving = true;
    if (element === document.documentElement) window.scrollTo(position.x, position.y);
    else element.scrollTo(position.x, position.y);
    requestAnimationFrame(() => { receiving = false; });
  });
}
const syncedHtml = computed(() => {
  const doc = new DOMParser().parseFromString(props.html, 'text/html');
  const script = doc.createElement('script');
  script.textContent = '(' + initializeScrollSync.toString() + ')(' + JSON.stringify(token) + ')';
  doc.body.appendChild(script);
  return doc.documentElement.outerHTML;
});
function scrollTo(position: ScrollPosition) {
  lastPosition = position;
  snapshot.value?.frame?.contentWindow?.postMessage({ source: 'ps-comparison-host', token, position }, '*');
}
function onScrollMessage(event: MessageEvent) {
  if (event.source !== snapshot.value?.frame?.contentWindow || event.data?.source !== 'ps-comparison-scroll' || event.data.token !== token) return;
  const position = event.data.position as ScrollPosition;
  if (!position || !Array.isArray(position.path) || !position.path.every(Number.isInteger) ||
    !Number.isFinite(position.x) || !Number.isFinite(position.y) || (position.id !== null && typeof position.id !== 'string')) return;
  lastPosition = position;
  emit('scroll', position);
}
onMounted(() => window.addEventListener('message', onScrollMessage));
onBeforeUnmount(() => window.removeEventListener('message', onScrollMessage));
defineExpose({ scrollTo });
const viewport = ref<HTMLElement | null>(null);
const size = ref({ width: 1, height: 1 });
watch(viewport, (element, _, onCleanup) => {
  if (!element) return;
  const observer = new ResizeObserver(([entry]) => {
    size.value = { width: entry.contentRect.width, height: entry.contentRect.height };
  });
  observer.observe(element);
  onCleanup(() => observer.disconnect());
}, { flush: 'post' });
const dimensions = computed(() => {
  const width = Math.max(1, props.width);
  const scale = props.fit ? Math.max(.01, Math.min(1, size.value.width / width)) : 1;
  return {
    width: width + 'px',
    height: Math.max(1, size.value.height / scale) + 'px',
    left: props.fit ? Math.max(0, (size.value.width - width * scale) / 2) + 'px' : '0px',
    transform: `scale(${scale})`
  };
});
</script>

<template>
  <div ref="viewport" class="comparison-viewport" :class="{ 'comparison-viewport--inactive': inactive }" :aria-hidden="inactive || undefined" :inert="inactive">
    <SnapshotPreview ref="snapshot" :html="syncedHtml" :title="title" :style="dimensions" @load="lastPosition && scrollTo(lastPosition)" />
  </div>
</template>

<style scoped>
.comparison-viewport { position: relative; min-width: 0; min-height: 0; overflow: auto; background: #fff; }
.comparison-viewport--inactive { visibility: hidden; pointer-events: none; }
.comparison-viewport :deep(iframe) { position: absolute; top: 0; left: 0; transform-origin: top left; max-width: none; }
</style>

<script setup lang="ts">
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import LinkedDocument from '@/editor/LinkedDocument.vue';
import { useCanvas } from '@/editor/useCanvas';
import type { DocumentBinding, PageDocument } from '@/types';
const props = defineProps<{ slides: { id: string; title: string; html: string; documentation?: string; documentBindings?: DocumentBinding[] }[]; startId?: string }>();
const emit = defineEmits<{ close: [] }>();
const root = ref<HTMLElement | null>(null);
const canvas = useCanvas(true);
const frame = canvas.iframeRef;
const documentOpen = ref(true);
const activeSection = ref('');
const focusSequence = ref(0);
const index = ref(Math.max(0, props.slides.findIndex(s => s.id === props.startId)));
const slide = computed(() => props.slides[index.value]);
const linkedDocument = computed<PageDocument | null>(() => slide.value?.documentation ? {
  id: slide.value.id, pageId: slide.value.id, projectId: '', fileName: slide.value.title + '.md',
  markdown: slide.value.documentation, bindings: slide.value.documentBindings ?? [], createdAt: '', updatedAt: ''
} : null);
canvas.configure({ annotations: () => [], showAnnotations: () => false, onHtmlChange: () => {},
  prototypePages: () => props.slides.map(item => ({ id: item.id, html: item.html })),
  onPrototypeNavigate: id => { index.value = props.slides.findIndex(item => item.id === id); },
  onAnnotationClick: () => {}, onBubbleClick: () => {}, onCommentSubmit: () => {},
  onDocumentSection: id => { activeSection.value = id; focusSequence.value++; documentOpen.value = true; } });
function locateModule(binding: DocumentBinding) {
  activeSection.value = binding.sectionId;
  canvas.post({ type: 'focusDocument', binding: { ...binding } });
}
watch(slide, async current => {
  activeSection.value = '';
  await nextTick();
  if (!current) return;
  canvas.setDocumentLinks(current.documentBindings ?? []);
  canvas.load(current.html, current.id);
}, { immediate: true });
function move(delta: number) { index.value = Math.max(0, Math.min(props.slides.length - 1, index.value + delta)); }
function key(e: KeyboardEvent) {
  if (e.key === 'Escape') { emit('close'); return; }
  const target = e.target as HTMLElement;
  if (target?.matches('input,textarea,select,[contenteditable]')) return;
  if (['ArrowRight', 'PageDown', ' '].includes(e.key)) { e.preventDefault(); move(1); }
  if (['ArrowLeft', 'PageUp'].includes(e.key)) { e.preventDefault(); move(-1); }
  if (e.key === 'Home') index.value = 0;
  if (e.key === 'End') index.value = props.slides.length - 1;
}
let innerWindow: Window | null = null;
function loaded() {
  innerWindow?.removeEventListener('keydown', key);
  try { innerWindow = frame.value?.contentWindow ?? null; innerWindow?.addEventListener('keydown', key); } catch { innerWindow = null; }
}
function fullscreenChanged() { if (!document.fullscreenElement) emit('close'); }
onMounted(() => {
  window.addEventListener('keydown', key);
  document.addEventListener('fullscreenchange', fullscreenChanged);
  root.value?.requestFullscreen?.().catch(() => {});
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', key);
  innerWindow?.removeEventListener('keydown', key);
  document.removeEventListener('fullscreenchange', fullscreenChanged);
  if (document.fullscreenElement === root.value) void document.exitFullscreen();
});
</script>
<template>
  <Teleport to="body">
    <section ref="root" class="presentation" aria-label="全屏演示">
      <div class="presentation__body">
        <iframe v-if="slide" ref="frame" sandbox="allow-scripts allow-same-origin allow-forms allow-popups" title="演示页面" @load="loaded" />
        <aside v-if="slide && linkedDocument && documentOpen" class="presentation__document">
          <LinkedDocument :key="slide.id" :page-id="slide.id" :page-name="slide.title" :document="linkedDocument"
            :active-section="activeSection" :focus-sequence="focusSequence" read-only @locate="locateModule" @close="documentOpen = false" />
        </aside>
      </div>
      <nav class="presentation__controls" aria-label="演示控制">
        <button :disabled="index === 0" @click="move(-1)">← 上一页</button>
        <span>{{ index + 1 }} / {{ slides.length }} · {{ slide?.title }}</span>
        <button :disabled="index >= slides.length - 1" @click="move(1)">下一页 →</button>
        <button v-if="linkedDocument" :aria-pressed="documentOpen" @click="documentOpen = !documentOpen">模块说明</button>
        <button @click="emit('close')">退出 · Esc</button>
      </nav>
    </section>
  </Teleport>
</template>
<style scoped>
.presentation { position: fixed; inset: 0; z-index: 2147483600; background: #101522; display: flex; flex-direction: column; }
.presentation iframe { flex: 1; width: 100%; min-height: 0; border: 0; background: white; }
.presentation__body { display:flex; flex:1; min-height:0; }
.presentation__document { display:flex; width:350px; max-width:40vw; flex:none; border-left:1px solid var(--ps-border); }
.presentation__controls { display: flex; align-items: center; justify-content: center; gap: 18px; padding: 12px 20px; color: #e9edf8; font-size: 13px; }
.presentation__controls span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 45vw; }
.presentation button { border: 1px solid #46506a; border-radius: 12px; background: #242e45; color: white; padding: 10px 16px; cursor: pointer; }
.presentation button:disabled { opacity: .35; cursor: default; }
</style>

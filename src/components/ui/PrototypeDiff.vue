<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { diffLines, diffStats } from '@/lib/diff';
import ComparisonViewport from './ComparisonViewport.vue';
import { canvasMarks } from '@/ai/pageEdit';
import type { PageDocument } from '@/types';

const props = withDefaults(defineProps<{ before: string; after: string; beforeLabel?: string; afterLabel?: string; previewWidth?: number; beforeDocument?: Pick<PageDocument, 'markdown' | 'bindings'> | null; afterDocument?: Pick<PageDocument, 'markdown' | 'bindings'> | null }>(), {
  beforeLabel: '变更前',
  afterLabel: '变更后',
  previewWidth: 1280
});
const mode = ref<'visual' | 'split' | 'html' | 'documentation'>('visual');
const highlight = ref(true);
const fit = ref(true);
const selectedSide = ref<'before' | 'after'>('after');
const holdingBefore = ref(false);
const showingBefore = computed(() => holdingBefore.value || selectedSide.value === 'before');
const beforeViewport = ref<InstanceType<typeof ComparisonViewport> | null>(null);
const afterViewport = ref<InstanceType<typeof ComparisonViewport> | null>(null);
function startHold(event: PointerEvent) {
  if (event.button !== 0) return;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  holdingBefore.value = true;
}
function endHold() {
  if (!holdingBefore.value) return;
  holdingBefore.value = false;
  selectedSide.value = 'after';
}
watch([() => props.before, () => props.after, mode], () => {
  endHold();
  selectedSide.value = 'after';
});
onMounted(() => {
  window.addEventListener('blur', endHold);
  document.addEventListener('visibilitychange', endHold);
});
onBeforeUnmount(() => {
  window.removeEventListener('blur', endHold);
  document.removeEventListener('visibilitychange', endHold);
});
const marks = computed(() => canvasMarks(props.before, props.after));
function preview(html: string, side: 'before' | 'after'): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  if (highlight.value) for (const mark of marks.value) {
    if ((side === 'before' && mark.kind === 'add') || (side === 'after' && mark.kind === 'remove')) continue;
    const node = doc.querySelector(mark.selector) as HTMLElement | null;
    if (!node) continue;
    node.style.setProperty('outline', '3px solid ' + ({add:'#16a34a',remove:'#ef4444',update:'#f59e0b'}[mark.kind as 'add' | 'remove' | 'update'] ?? '#f59e0b'), 'important');
    node.style.setProperty('outline-offset', '2px', 'important');
  }
  return doc.documentElement.outerHTML;
}
const beforePreview = computed(() => preview(props.before, 'before'));
const afterPreview = computed(() => preview(props.after, 'after'));
const documentChanges = computed(() => diffLines(props.beforeDocument?.markdown ?? '', props.afterDocument?.markdown ?? '').filter(row => row.type !== 'equal'));
const bindingsChanged = computed(() => JSON.stringify(props.beforeDocument?.bindings ?? []) !== JSON.stringify(props.afterDocument?.bindings ?? []));
const changed = computed(() => {
  if (mode.value !== 'html') return [];
  return diffLines(props.before, props.after).filter((row) => row.type !== 'equal');
});
const counts = computed(() => diffStats(changed.value));
</script>

<template>
  <div class="compare">
    <div class="compare__tools">
      <div class="ps-row ps-gap-4" aria-label="对比方式">
        <button class="ps-btn ps-btn--sm" :class="{ 'ps-btn--primary': mode === 'visual' }" :aria-pressed="mode === 'visual'" @click="mode = 'visual'">原位切换</button>
        <button class="ps-btn ps-btn--sm" :class="{ 'ps-btn--primary': mode === 'split' }" :aria-pressed="mode === 'split'" @click="mode = 'split'">并排对比</button>
        <button class="ps-btn ps-btn--sm" :class="{ 'ps-btn--primary': mode === 'html' }" :aria-pressed="mode === 'html'" @click="mode = 'html'">HTML 差异</button>
        <button class="ps-btn ps-btn--sm" :aria-pressed="mode === 'documentation'" @click="mode = 'documentation'">说明差异</button>
      </div>
      <div v-if="mode === 'visual' || mode === 'split'" class="compare__options">
        <label class="compare-highlight"><input v-model="fit" type="checkbox" />适应宽度</label>
        <label class="compare-highlight"><input v-model="highlight" type="checkbox" />高亮变化</label>
      </div>
      <span v-if="mode === 'html'" class="ps-mono">+{{ counts.added }} / −{{ counts.removed }}</span>
    </div>
    <div v-if="mode === 'visual'" class="compare__switch">
      <button class="ps-btn ps-btn--primary ps-btn--sm compare__hold" :aria-pressed="holdingBefore"
        title="按住鼠标、触屏或空格键查看修改前，松开恢复修改后"
        @pointerdown="startHold" @pointerup="endHold" @pointercancel="endHold" @lostpointercapture="endHold" @contextmenu.prevent
        @keydown.space.prevent="holdingBefore = true" @keyup.space.prevent="endHold"
        @keydown.enter.prevent="holdingBefore = true" @keyup.enter.prevent="endHold" @blur="endHold">按住查看修改前</button>
      <select v-model="selectedSide" class="ps-select compare__side" aria-label="显示版本">
        <option value="after">{{ afterLabel }}</option>
        <option value="before">{{ beforeLabel }}</option>
      </select>
      <span class="compare__status" role="status">正在查看{{ showingBefore ? beforeLabel : afterLabel }}</span>
    </div>
    <div v-if="mode === 'visual' || mode === 'split'" class="compare__frames" :class="{ 'compare__frames--single': mode === 'visual' }">
      <section :class="{ 'compare__layer--hidden': mode === 'visual' && !showingBefore }" :aria-hidden="mode === 'visual' && !showingBefore || undefined">
        <h3 v-if="mode === 'split'">{{ beforeLabel }}</h3>
        <ComparisonViewport ref="beforeViewport" :html="beforePreview" :title="beforeLabel" :width="previewWidth" :fit="fit" :inactive="mode === 'visual' && !showingBefore" @scroll="afterViewport?.scrollTo($event)" />
      </section>
      <section :class="{ 'compare__layer--hidden': mode === 'visual' && showingBefore }" :aria-hidden="mode === 'visual' && showingBefore || undefined">
        <h3 v-if="mode === 'split'">{{ afterLabel }}</h3>
        <ComparisonViewport ref="afterViewport" :html="afterPreview" :title="afterLabel" :width="previewWidth" :fit="fit" :inactive="mode === 'visual' && showingBefore" @scroll="beforeViewport?.scrollTo($event)" />
      </section>
    </div>
    <div v-else-if="mode === 'documentation'" class="compare__code" tabindex="0" aria-label="说明差异">
      <p v-if="beforeDocument?.markdown === afterDocument?.markdown && !bindingsChanged" class="ps-empty">说明与绑定一致</p>
      <p v-if="bindingsChanged" class="ps-dim">模块绑定已更新，{{ beforeDocument?.bindings?.length ?? 0 }} → {{ afterDocument?.bindings?.length ?? 0 }} 项</p>
      <div v-for="(row,index) in documentChanges" :key="index" :data-kind="row.type"><span>{{ row.line || '' }}</span><code>{{ row.type === 'add' ? '+' : row.type === 'del' ? '−' : ' ' }} {{ row.content }}</code></div>
    </div>
    <div v-else class="compare__code" tabindex="0" aria-label="HTML 差异">
      <div v-if="!changed.length" class="ps-empty">没有 HTML 变更</div>
      <div v-for="(row, index) in changed.slice(0, 3000)" :key="index" :data-kind="row.type"><span>{{ row.line || '' }}</span><code>{{ row.type === 'add' ? '+' : '−' }} {{ row.content }}</code></div>
      <div v-if="changed.length > 3000" class="ps-dim">显示前 3000 个变更行</div>
    </div>
  </div>
</template>

<style scoped>
.compare { display: flex; flex: 1; min-height: 0; min-width: 0; flex-direction: column; }
.compare-highlight { display: flex; align-items: center; gap: 5px; white-space: nowrap; color: var(--ps-text-2); }
.compare__tools { flex-wrap: wrap; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 0; font-size: 12px; }
.compare__options, .compare__switch { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.compare__switch { flex: none; padding: 0 0 10px; gap: 8px; }
.compare__hold { touch-action: none; user-select: none; -webkit-user-select: none; }
.compare__hold[aria-pressed='true'] { background: var(--ps-text); }
.compare__side { width: auto; max-width: 180px; height: 30px; }
.compare__status { color: var(--ps-text-2); font-size: 12px; }
.compare__frames { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); gap: 8px; flex: 1; min-height: 0; overflow: hidden; }
.compare__frames section { display: flex; flex-direction: column; min-width: 0; min-height: 0; border: 1px solid var(--ps-border); overflow: hidden; }
.compare__frames section :deep(.comparison-viewport) { flex: 1; }
.compare__frames--single { grid-template-columns: minmax(0, 1fr); gap: 0; }
.compare__frames--single section { grid-area: 1 / 1; }
.compare__layer--hidden { visibility: hidden; pointer-events: none; }
.compare__frames h3 { padding: 8px 10px; margin: 0; font-size: 12px; overflow-wrap: anywhere; }
.compare iframe { width: 100%; height: 100%; border: 0; background: #fff; }
.compare__code { flex: 1; min-height: 0; overflow: auto; border: 1px solid var(--ps-border); font-size: 12px; padding: 4px 0; }
.compare__code > div[data-kind] { display: grid; grid-template-columns: 4ch 1fr; gap: 8px; padding: 2px 8px; }
.compare__code span { color: var(--ps-text-3); }
.compare__code code { white-space: pre-wrap; overflow-wrap: anywhere; }
.compare__code [data-kind="add"] { background: color-mix(in srgb, var(--ps-success) 14%, var(--ps-surface)); }
.compare__code [data-kind="del"] { background: color-mix(in srgb, var(--ps-danger) 14%, var(--ps-surface)); }
@media (max-width: 650px) { .compare__frames:not(.compare__frames--single) { grid-template-columns: minmax(0, 1fr); grid-template-rows: repeat(2, minmax(0, 1fr)); } }
</style>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { diffLines, diffStats } from '@/lib/diff';
import { snapshotDocument, sanitizeForEdit } from '@/editor/sanitize';
import { canvasMarks } from '@/ai/pageEdit';
import type { PageDocument } from '@/types';

const props = withDefaults(defineProps<{ before: string; after: string; beforeLabel?: string; afterLabel?: string; beforeDocument?: Pick<PageDocument, 'markdown' | 'bindings'> | null; afterDocument?: Pick<PageDocument, 'markdown' | 'bindings'> | null }>(), {
  beforeLabel: '变更前',
  afterLabel: '变更后'
});
const mode = ref<'visual' | 'html' | 'documentation'>('visual');
const highlight = ref(true);
const marks = computed(() => canvasMarks(props.before, props.after));
function preview(html: string, side: 'before' | 'after'): string {
  const doc = new DOMParser().parseFromString(sanitizeForEdit(html), 'text/html');
  if (highlight.value) for (const mark of marks.value) {
    if ((side === 'before' && mark.kind === 'add') || (side === 'after' && mark.kind === 'remove')) continue;
    const node = doc.querySelector(mark.selector) as HTMLElement | null;
    if (!node) continue;
    node.style.setProperty('outline', '3px solid ' + ({add:'#16a34a',remove:'#ef4444',update:'#f59e0b'}[mark.kind as 'add' | 'remove' | 'update'] ?? '#f59e0b'), 'important');
    node.style.setProperty('outline-offset', '2px', 'important');
  }
  return snapshotDocument(doc.documentElement.outerHTML);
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
        <button class="ps-btn ps-btn--sm" :class="{ 'ps-btn--primary': mode === 'visual' }" :aria-pressed="mode === 'visual'" @click="mode = 'visual'">视觉对比</button>
        <button class="ps-btn ps-btn--sm" :class="{ 'ps-btn--primary': mode === 'html' }" :aria-pressed="mode === 'html'" @click="mode = 'html'">HTML 差异</button>
        <button class="ps-btn ps-btn--sm" :aria-pressed="mode === 'documentation'" @click="mode = 'documentation'">说明差异</button>
      </div>
      <label v-if="mode === 'visual'" class="compare-highlight"><input v-model="highlight" type="checkbox" />高亮变化</label>
      <span v-if="mode === 'html'" class="ps-mono">+{{ counts.added }} / −{{ counts.removed }}</span>
    </div>
    <div v-if="mode === 'visual'" class="compare__frames">
      <section><h3>{{ beforeLabel }}</h3><iframe :srcdoc="beforePreview" sandbox="" :title="beforeLabel" /></section>
      <section><h3>{{ afterLabel }}</h3><iframe :srcdoc="afterPreview" sandbox="" :title="afterLabel" /></section>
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
.compare__frames { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 8px; flex: 1; min-height: 0; overflow: auto; }
.compare__frames section { display: grid; grid-template-rows: auto minmax(260px, 1fr); min-width: 0; border: 1px solid var(--ps-border); }
.compare__frames h3 { padding: 8px 10px; margin: 0; font-size: 12px; overflow-wrap: anywhere; }
.compare iframe { width: 100%; height: 100%; border: 0; background: #fff; }
.compare__code { min-height: 170px; overflow: auto; border: 1px solid var(--ps-border); font-size: 12px; padding: 4px 0; }
.compare__code > div[data-kind] { display: grid; grid-template-columns: 4ch 1fr; gap: 8px; padding: 2px 8px; }
.compare__code span { color: var(--ps-text-3); }
.compare__code code { white-space: pre-wrap; overflow-wrap: anywhere; }
.compare__code [data-kind="add"] { background: color-mix(in srgb, var(--ps-success) 14%, var(--ps-surface)); }
.compare__code [data-kind="del"] { background: color-mix(in srgb, var(--ps-danger) 14%, var(--ps-surface)); }
@media (max-width: 650px) { .compare__frames { grid-template-columns: minmax(0, 1fr); } }
</style>

<script setup lang="ts">
import { computed } from 'vue';
import type { AiEditReceipt } from '@/types';
import { state } from '@/store/state';
import { canMovePageHistory } from '@/editor/pageHistory';
const props = defineProps<{ receipt: AiEditReceipt; projectId: string; locked: boolean }>();
const emit = defineEmits<{ undo: []; compare: [receipt: AiEditReceipt] }>();
const page = computed(() => state.pages.find(page => page.id === props.receipt.pageId));
const resultLabel = computed(() => ({verified:'修改已保存并核对预览',unverified:'修改已保存，预览待核验',unchanged:'本轮没有产生变化',failed:'本轮修改未完成'}[props.receipt.status]));
const canUndo = computed(() => !!page.value && page.value.draftHtml === props.receipt.after && canMovePageHistory(page.value.id, page.value.draftHtml, 'undo'));
</script>
<template>
  <article class="edit-result" aria-label="AI 修改结果">
    <strong>{{ resultLabel }}</strong>
    <p>{{ receipt.summary }}</p>
    <small>{{ receipt.changedElements }} 处元素变化 · {{ receipt.verifiedElements }} 处通过预览核对</small>
    <small v-if="receipt.status === 'unverified'">可打开前后对比检查最终效果。</small>
    <div><button class="ps-btn ps-btn--sm" @click="emit('compare', receipt)">画布对比</button><button class="ps-btn ps-btn--sm" :disabled="!canUndo || locked" @click="emit('undo')">撤销本轮</button></div>
  </article>
</template>
<style scoped>
.edit-result { display: grid; gap: 7px; padding: 12px; margin: 10px 0; border: 1px solid var(--ps-border); border-left: 3px solid var(--ps-brand); border-radius: 8px; background: var(--ps-surface-2); font-size: 12px; }
.edit-result p { margin: 0; line-height: 1.6; }
.edit-result small { color: var(--ps-text-3); }
.edit-result > div { display: flex; gap: 6px; }
</style>

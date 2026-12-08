<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { state, toast } from '@/store/state';
import { pages, revisions } from '@/store/project';
import { pageDocuments } from '@/store/pageDocument';
import { formatDate } from '@/lib/format';
import { changeSummary, revisionSources } from '@/lib/changeSummary';
import VersionThumbnail from '@/components/ui/VersionThumbnail.vue';
import PrototypeDiff from '@/components/ui/PrototypeDiff.vue';
import Modal from '@/components/ui/Modal.vue';
import Icon from '@/components/ui/Icon.vue';
const props = defineProps<{ projectId: string; pageId: string; flushDraft: () => Promise<boolean>; locked?: boolean }>();
const emit = defineEmits<{ restored: []; close: [] }>();
const selected = ref('');
const comparing = ref(false);
const confirming = ref(false);
const busy = ref(false);
const list = computed(() => pages.pageRevisions(props.pageId));
const page = computed(() => state.pages.find(page => page.id === props.pageId));
const revision = computed(() => list.value.find(item => item.id === selected.value));
watch(() => props.pageId, () => { selected.value = list.value[0]?.id ?? ''; comparing.value = false; }, { immediate: true });
function summary(index: number) {
  const item = list.value[index], previous = list.value[index + 1];
  return previous ? changeSummary(previous.html, item.html, previous.documentation, item.documentation) : '初始页面';
}
async function restore() {
  if (!revision.value || busy.value || props.locked) return;
  busy.value = true;
  try {
    if (!await props.flushDraft()) return;
    await revisions.restore(props.pageId, revision.value.id);
    confirming.value = false;
    selected.value = list.value[0]?.id ?? '';
    emit('restored');
    toast('success', '页面与关联说明已恢复，并生成恢复记录');
  } catch (error) { toast('error', error instanceof Error ? error.message : '恢复失败'); }
  finally { busy.value = false; }
}
</script>
<template>
  <section class="page-history" aria-label="当前页面版本历史">
    <header><strong>页面历史</strong><button class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" aria-label="关闭历史" @click="emit('close')"><Icon name="x" :size="14" /></button></header>
    <RouterLink class="ps-btn ps-btn--sm history-link" :to="{name:'versions',params:{projectId},query:{page:pageId}}">查看项目历史</RouterLink>
    <div class="history-records">
      <button v-for="(item,index) in list" :key="item.id" class="record" :aria-pressed="selected === item.id" @click="selected = item.id">
        <VersionThumbnail :html="item.html" /><span><strong>{{ item.message || item.versionLabel }}</strong><small>{{ item.versionLabel }} · {{ revisionSources[item.source] }}</small><small>{{ formatDate(item.createdAt) }}</small><small>{{ summary(index) }}</small></span>
      </button>
      <p v-if="!list.length" class="ps-dim">保存版本后可查看历史。</p>
    </div>
    <template v-if="revision">
      <div class="history-actions"><button class="ps-btn ps-btn--sm" @click="comparing = true">对比当前草稿</button><button class="ps-btn ps-btn--sm" :disabled="locked" @click="confirming = true">恢复</button></div>
    </template>
    <Modal v-if="comparing && revision && page" title="版本与当前草稿对比" :width="1100" @close="comparing = false">
      <div class="history-comparison"><PrototypeDiff :before="revision.html" :after="page.draftHtml" :before-label="revision.versionLabel" after-label="当前草稿" :before-document="revision.documentation" :after-document="pageDocuments.forPage(pageId)" /></div>
    </Modal>
    <Modal v-if="confirming" title="恢复页面与说明" @close="!busy && (confirming = false)">
      <p>将「{{ page?.name }}」恢复至 {{ revision?.versionLabel }}，同时恢复该版本关联的 Markdown 和模块绑定，并生成一条恢复记录。</p>
      <template #footer><button class="ps-btn" :disabled="busy" @click="confirming = false">取消</button><button class="ps-btn ps-btn--primary" :disabled="busy || locked" @click="restore">{{ busy ? '恢复中…' : '确认恢复' }}</button></template>
    </Modal>
  </section>
</template>
<style scoped>
.page-history { display: flex; flex-direction: column; min-height: 0; flex: 1; }
.page-history > header { display: flex; align-items: center; justify-content: space-between; padding: 12px; }
.history-link { margin: 0 12px 10px; }
.history-records { min-height: 0; overflow: auto; padding: 0 8px; flex: 1; }
.record { display: flex; width: 100%; gap: 9px; padding: 10px 6px; text-align: left; border: 1px solid transparent; border-radius: 7px; background: transparent; color: var(--ps-text); }
.record[aria-pressed='true'] { background: var(--ps-brand-soft); border-color: var(--ps-brand); }
.record > span { min-width: 0; display: grid; gap: 4px; }
.record strong { font-size: 12px; overflow-wrap: anywhere; }
.record small { color: var(--ps-text-3); font-size: 10px; }
.history-actions { display: flex; gap: 8px; padding: 12px; border-top: 1px solid var(--ps-border); }
.history-comparison { height: min(65vh, 650px); display: flex; }
</style>

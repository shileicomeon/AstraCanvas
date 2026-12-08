<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '@/components/ui/Icon.vue';
import Modal from '@/components/ui/Modal.vue';
import Presentation from '@/components/ui/Presentation.vue';
import VersionThumbnail from '@/components/ui/VersionThumbnail.vue';
import SnapshotPreview from '@/components/ui/SnapshotPreview.vue';
import { changeSummary, revisionSources } from '@/lib/changeSummary';
import PrototypeDiff from '@/components/ui/PrototypeDiff.vue';
import { state, toast } from '@/store/state';
import { pages, revisions } from '@/store/project';
import { pageDocuments } from '@/store/pageDocument';
import { formatDate } from '@/lib/format';
import { withReviewAppendix } from '@/lib/exportHtml';
import { annotations } from '@/store/annotation';
import { specs } from '@/store/spec';

const props = defineProps<{ projectId: string; entryType?: string; entryId?: string }>();
const route = useRoute();
const router = useRouter();
const activeTab = ref<'pages' | 'releases'>('pages');
const selectedPageId = ref((route.query.page as string) ?? '');
const selectedRevisionId = ref('');
const selectedReleaseId = ref('');
const selectedReleasePageId = ref('');
const compareMode = ref(false);
const compareId = ref('draft');
const showRestore = ref(false);
const presenting = ref(false);
const restoring = ref(false);

const legacyRelease = computed(() => props.entryType === 'release' && !!props.entryId);
const pageList = computed(() => state.pages.filter((page) => page.projectId === props.projectId));
const selectedPage = computed(() => pageList.value.find((page) => page.id === selectedPageId.value) ?? null);
const revisionList = computed(() => selectedPage.value ? pages.pageRevisions(selectedPage.value.id) : []);
const selectedRevision = computed(() => revisionList.value.find((item) => item.id === selectedRevisionId.value) ?? null);
const compareOptions = computed(() => revisionList.value.filter(item => item.id !== selectedRevisionId.value));
const compareRevision = computed(() => compareOptions.value.find(item => item.id === compareId.value));
const compareLabel = computed(() => compareRevision.value
  ? `${compareRevision.value.versionLabel} · ${compareRevision.value.message}` : '当前草稿');
const currentRevision = computed(() => selectedPage.value ? pages.currentRevision(selectedPage.value.id) : null);
const hasDraftChanges = computed(() => !!selectedPage.value && pages.hasDraft(selectedPage.value.id));
const releaseList = computed(() => state.releases.filter(item => item.projectId === props.projectId));
const selectedRelease = computed(() => releaseList.value.find((item) => item.id === selectedReleaseId.value) ?? null);
const releasePageList = computed(() => selectedRelease.value
  ? state.releasePages.filter((page) => page.releaseId === selectedRelease.value!.id)
  : []);
const selectedReleasePage = computed(() => releasePageList.value.find((page) => page.id === selectedReleasePageId.value) ?? releasePageList.value[0] ?? null);
const previewHtml = computed(() => activeTab.value === 'pages'
  ? selectedRevision.value?.html ?? ''
  : selectedReleasePage.value?.html ?? '');
const previewPages = computed(() => {
  if (activeTab.value === 'releases') return releasePageList.value;
  const selected = selectedRevision.value;
  if (!selected) return [];
  return pageList.value.flatMap(page => {
    if (page.id === selected.pageId) return [selected];
    const records = pages.pageRevisions(page.id);
    const revision = records.find(item => item.createdAt <= selected.createdAt) ?? records.at(-1);
    return revision ? [revision] : [];
  });
});
function navigatePreview(id: string) {
  if (activeTab.value === 'releases') selectReleasePage(id);
  else selectRevision(id);
}
const selectedLabel = computed(() => activeTab.value === 'pages'
  ? selectedRevision.value ? `${selectedRevision.value.versionLabel} · ${selectedRevision.value.message}` : '选择一个页面版本'
  : selectedReleasePage.value ? `${selectedRelease.value?.version ?? ''} · ${selectedReleasePage.value.pageName}` : '选择一个发布快照');
const restorePageName = computed(() => activeTab.value === 'pages' ? selectedPage.value?.name : selectedReleasePage.value?.pageName);
const restoreVersionName = computed(() => activeTab.value === 'pages' ? selectedRevision.value?.versionLabel : selectedRelease.value?.version);

const canRestore = computed(() => activeTab.value === 'pages'
  ? !!selectedRevision.value && selectedRevision.value.pageId === selectedPage.value?.id
  : pageList.value.some((page) => page.id === selectedReleasePage.value?.pageId));
const presentationSlides = computed(() => activeTab.value === 'releases'
  ? releasePageList.value.map((page) => ({ id: page.id, title: page.pageName, html: page.html,
      documentation: page.documentation, documentBindings: page.documentBindings }))
  : revisionList.value.slice().reverse().map((revision) => ({ id: revision.id, title: `${revision.versionLabel} · ${revision.message}`, html: revision.html,
      documentation: revision.documentation?.markdown, documentBindings: revision.documentation?.bindings })));

const scope = ref<'page' | 'project'>('page');
const keyword = ref('');
const naming = ref(false);
const versionName = ref('');
const renaming = ref(false);
const visibleRevisions = computed(() => (scope.value === 'project' ? state.revisions.filter(item => item.projectId === props.projectId).sort((a,b) => b.createdAt.localeCompare(a.createdAt)) : revisionList.value)
  .filter(item => [item.message,item.versionLabel,pageList.value.find(page => page.id === item.pageId)?.name].join(' ').toLocaleLowerCase().includes(keyword.value.trim().toLocaleLowerCase())));
function summary(id: string) {
  const revision = state.revisions.find(item => item.id === id);
  if (!revision) return '';
  const previous = pages.pageRevisions(revision.pageId).find(item => item.version < revision.version);
  return previous ? changeSummary(previous.html,revision.html,previous.documentation,revision.documentation) : '初始页面';
}
function publishedIn(id: string) {
  const ids = new Set(state.releasePages.filter(page => page.revisionId === id).map(page => page.releaseId));
  return releaseList.value.filter(release => ids.has(release.id)).map(release => release.version).join('、');
}
async function renameVersion() {
  if (!selectedRevision.value || renaming.value) return;
  renaming.value = true;
  try { await revisions.rename(selectedRevision.value.id, versionName.value); naming.value = false; toast('success','版本名称已更新'); }
  catch(error) { toast('error',error instanceof Error ? error.message : '保存失败'); }
  finally { renaming.value = false; }
}
const loading = ref(true);

onMounted(async () => {
  try {
    await pages.load(props.projectId);
    syncRouteSelection();
  } catch {
    toast('error', '版本历史加载失败，请重新打开版本历史');
  } finally {
    loading.value = false;
  }
});

watch(() => [props.entryType, props.entryId, route.query.page] as const, () => {
  if (!loading.value) syncRouteSelection();
});
watch(selectedPageId, (id) => {
  selectedRevisionId.value = pages.pageRevisions(id)[0]?.id ?? '';
  compareMode.value = false;
  compareId.value = 'draft';
}, { flush: 'sync' });
watch(selectedRevisionId, (id) => {
  if (id === compareId.value) compareId.value = 'draft';
  showRestore.value = false;
});
watch(selectedReleaseId, () => {
  selectedReleasePageId.value = releasePageList.value[0]?.id ?? '';
}, { flush: 'sync' });

function syncRouteSelection() {
  if (legacyRelease.value) {
    activeTab.value = 'releases';
    selectedReleaseId.value = releaseList.value.find(item => item.id === props.entryId)?.id ?? releaseList.value[0]?.id ?? '';
    return;
  }

  activeTab.value = 'pages';
  const revision = props.entryType === 'revision' ? state.revisions.find(item =>
    item.id === props.entryId && item.projectId === props.projectId) : undefined;
  const requestedPage = revision?.pageId ?? route.query.page;
  const page = pageList.value.find(item => item.id === requestedPage) ?? pageList.value[0];
  selectedPageId.value = page?.id ?? '';
  selectedRevisionId.value = revision?.pageId === page?.id && revision
    ? revision.id : revisionList.value[0]?.id ?? '';
}

function selectPage(id: string) {
  selectedPageId.value = id;
  void router.replace({ name: 'versions', params: { projectId: props.projectId }, query: { page: id } });
}

function selectRevision(id: string) {
  const revision = state.revisions.find(item => item.id === id && item.projectId === props.projectId);
  if (!revision) return;
  selectedPageId.value = revision.pageId;
  selectedRevisionId.value = id;
  void router.replace({ name: 'versions', params: { projectId: props.projectId, entryType: 'revision', entryId: id } });
}

function selectRelease(id: string) {
  activeTab.value = 'releases';
  selectedReleaseId.value = id;
}

function selectReleasePage(id: string) {
  const page = state.releasePages.find((item) => item.id === id);
  if (!page) return;
  selectedReleaseId.value = page.releaseId;
  selectedReleasePageId.value = id;
}

function goEditor() {
  const pageId = activeTab.value === 'releases' ? selectedReleasePage.value?.pageId : selectedPageId.value;
  if (!pageId) return router.push('/projects/' + props.projectId);
  void router.push('/projects/' + props.projectId + '/editor/' + pageId);
}

async function restoreSelected() {
  if (!canRestore.value || restoring.value) return;
  const pageId = activeTab.value === 'pages' ? selectedRevision.value!.pageId : selectedReleasePage.value!.pageId;
  restoring.value = true;
  try {
    if (activeTab.value === 'pages') {
      await revisions.restore(pageId, selectedRevision.value!.id);
    } else {
      await revisions.create(pageId, {
        html: selectedReleasePage.value!.html,
        documentation: pageDocuments.fromSnapshot(selectedReleasePage.value!, props.projectId),
        message: `恢复到发布版本 ${selectedRelease.value?.version ?? ''}`,
        source: 'restore'
      });
    }
    await pages.load(props.projectId);
    activeTab.value = 'pages';
    selectedPageId.value = pageId;
    showRestore.value = false;
    const restored = pages.pageRevisions(pageId)[0];
    if (restored) selectRevision(restored.id);
    compareMode.value = false;
    toast('success', '已恢复为当前草稿，并生成新的恢复版本');
  } catch (error) {
    toast('error', error instanceof Error ? error.message : '恢复失败，请重试');
  } finally {
    restoring.value = false;
  }
}

function exportCurrent() {
  if (!previewHtml.value) return toast('error', '没有可导出的内容');
  const pageId = activeTab.value === 'pages' ? selectedPageId.value : selectedReleasePage.value?.pageId ?? '';
  const pageName = pageList.value.find((page) => page.id === pageId)?.name
    ?? (activeTab.value === 'releases' ? selectedReleasePage.value?.pageName : undefined);
  const pageAnnotations = pageId ? annotations.forPage(pageId) : [];
  const pageSpecs = pageId ? specs.forPage(pageId) : [];
  const html = withReviewAppendix(previewHtml.value, {
    annotations: pageAnnotations,
    specs: pageSpecs,
    pageName,
    exportedAt: new Date().toLocaleString('zh-CN')
  });
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = selectedLabel.value.replace(/[\\/:*?"<>|\s]+/g, '-') + '.html';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  if (pageAnnotations.length || pageSpecs.length) {
    toast('info', `已附带 ${pageAnnotations.length} 条评论、${pageSpecs.length} 条功能说明`);
  } else {
    toast('success', 'HTML 已导出');
  }
}
</script>

<template>
  <div class="history">
    <header class="history__head">
      <div>
        <h1 class="ps-view-title">{{ activeTab === 'pages' ? '版本历史' : '发布快照历史' }}</h1>
        <p class="history__sub">{{ activeTab === 'pages' ? '按页面查看保存记录、比较版本或恢复草稿' : '查看发布版本所包含的页面快照' }}</p>
      </div>
      <RouterLink :to="{ name: 'releases', params: { projectId, releaseId: selectedRelease?.id } }" class="ps-btn"><Icon name="rocket" :size="14" />发布管理</RouterLink>
    </header>

    <div v-if="loading" class="ps-empty ps-grow" role="status">正在加载版本历史…</div>
    <div v-else class="history__workspace">
      <aside class="history-sidebar" aria-label="历史记录">
        <template v-if="activeTab === 'pages'">
          <label class="history-page ps-label">
            页面
            <select v-if="pageList.length" class="ps-select" :value="selectedPageId" @change="selectPage(($event.target as HTMLSelectElement).value)">
              <option v-for="page in pageList" :key="page.id" :value="page.id">{{ page.name }}</option>
            </select>
            <span v-else class="ps-dim">该项目还没有页面</span>
          </label>

          <div class="history-scope" role="group" aria-label="历史范围"><button class="ps-btn ps-btn--sm" :aria-pressed="scope === 'page'" @click="scope = 'page'">当前页面</button><button class="ps-btn ps-btn--sm" :aria-pressed="scope === 'project'" @click="scope = 'project'">整个项目</button></div>
          <input v-model="keyword" class="ps-input history-search" placeholder="搜索页面或版本" aria-label="搜索版本" />
          <section class="history-section history-section--versions">
            <div class="history-section__heading"><strong>保存记录</strong><span>{{ visibleRevisions.length }}</span></div>
            <button v-for="revision in visibleRevisions" :key="revision.id" class="revision-row" :class="{ 'revision-row--active': revision.id === selectedRevisionId }" :aria-pressed="revision.id === selectedRevisionId" @click="selectRevision(revision.id)">
              <VersionThumbnail :html="revision.html" />
              <span class="revision-row__body">
                <span class="revision-row__top"><strong class="ps-mono">{{ revision.versionLabel }}</strong><small>{{ formatDate(revision.createdAt) }}</small></span>
                <span v-if="scope === 'project'" class="revision-row__page">{{ pageList.find(page => page.id === revision.pageId)?.name }}</span>
                <span class="revision-row__message">{{ revision.message }}</span>
                <small class="revision-row__summary">{{ summary(revision.id) }}</small>
                <small v-if="publishedIn(revision.id)" class="revision-row__summary">用于发布 {{ publishedIn(revision.id) }}</small>
                <span class="revision-row__meta">{{ revisionSources[revision.source] }} · {{ revision.authorName }}<span v-if="revision.id === currentRevision?.id" class="ps-tag ps-tag--success">当前保存版</span></span>
              </span>
            </button>
            <div v-if="selectedPage && !revisionList.length" class="history-empty">该页面还没有保存版本</div>
          </section>
        </template>

        <template v-else>
          <section class="history-section history-section--releases">
            <div class="history-section__heading"><strong>发布记录</strong><span>{{ releaseList.length }}</span></div>
            <button v-for="release in releaseList" :key="release.id" class="release-row" :class="{ 'release-row--active': release.id === selectedReleaseId }" :aria-pressed="release.id === selectedReleaseId" @click="selectRelease(release.id)">
              <span class="release-row__top"><strong class="ps-mono">{{ release.version }}</strong><small>{{ formatDate(release.createdAt) }}</small></span>
              <span class="release-row__name">{{ release.name }}</span>
              <span class="release-row__meta">{{ state.releasePages.filter((page) => page.releaseId === release.id).length }} 个页面 · {{ release.createdByName }}</span>
            </button>
            <div v-if="!releaseList.length" class="history-empty">还没有发布过版本</div>
            <div v-if="selectedRelease && releasePageList.length" class="snapshot-list">
              <div class="snapshot-list__heading">页面快照</div>
              <button v-for="page in releasePageList" :key="page.id" class="snapshot-row" :class="{ 'snapshot-row--active': page.id === selectedReleasePage?.id }" :aria-pressed="page.id === selectedReleasePage?.id" @click="selectReleasePage(page.id)">
                <Icon name="file" :size="13" /><span>{{ page.pageName }}</span><small class="ps-mono">{{ page.versionLabel }}</small>
              </button>
            </div>
          </section>
        </template>
      </aside>

      <section class="history-main">
        <header class="history-main__bar">
          <div class="history-main__identity">
            <span class="history-main__label">{{ activeTab === 'pages' ? '页面版本' : '发布快照' }}</span>
            <strong class="ps-truncate">{{ selectedLabel }}</strong>
          </div>
          <div class="ps-row ps-gap-6 history-main__tools">
            <template v-if="activeTab === 'pages' && selectedRevision">
              <button class="ps-btn ps-btn--sm" :aria-pressed="!compareMode" @click="compareMode = false"><Icon name="eye" :size="13" />预览</button>
              <button class="ps-btn ps-btn--sm" :aria-pressed="compareMode" @click="compareMode = true"><Icon name="diff" :size="13" />对比</button>
            </template>
            <button v-if="selectedRevision && activeTab === 'pages'" class="ps-btn ps-btn--sm" @click="versionName = selectedRevision.message; naming = true">命名版本</button>
            <button class="ps-btn ps-btn--sm" :disabled="!canRestore || restoring" @click="showRestore = true"><Icon name="undo" :size="13" />恢复到草稿</button>
            <details v-if="previewHtml || selectedPage" class="history-more">
              <summary class="ps-btn ps-btn--sm">更多</summary>
              <div class="history-more__menu" @click="($event.currentTarget as HTMLElement).closest('details')?.removeAttribute('open')">
                <button v-if="activeTab === 'releases' ? canRestore : selectedPage" class="ps-btn ps-btn--ghost ps-btn--sm" @click="goEditor"><Icon name="edit" :size="13" />打开编辑器</button>
                <button v-if="presentationSlides.length" class="ps-btn ps-btn--ghost ps-btn--sm" @click="presenting = true"><Icon name="maximize" :size="13" />演示</button>
                <button v-if="previewHtml" class="ps-btn ps-btn--ghost ps-btn--sm" @click="exportCurrent"><Icon name="download" :size="13" />导出 HTML</button>
              </div>
            </details>
          </div>
        </header>

        <div v-if="activeTab === 'pages' && selectedPage" class="history-statebar">
          <span class="history-statebar__page"><Icon name="file" :size="13" />{{ selectedPage.name }}</span>
          <span v-if="hasDraftChanges" class="history-statebar__draft"><span />草稿较当前保存版本有更新</span>
          <span v-else-if="currentRevision" class="history-statebar__clean"><Icon name="check" :size="12" />草稿与当前保存版本一致</span>
          <span v-if="currentRevision" class="history-statebar__saved">当前保存版 {{ currentRevision.versionLabel }}</span>
        </div>
        <div v-else-if="activeTab === 'releases' && selectedRelease" class="history-statebar">
          <span class="history-statebar__page"><Icon name="rocket" :size="13" />{{ selectedRelease.version }} · {{ selectedRelease.name }}</span>
          <span class="history-statebar__saved">{{ releasePageList.length }} 个页面快照 · 发布者 {{ selectedRelease.createdByName }}</span>
        </div>

        <label v-if="compareMode && activeTab === 'pages' && selectedRevision" class="history-compare ps-label">
          与此版本对比
          <select v-model="compareId" class="ps-select">
            <option value="draft">当前草稿</option>
            <option v-for="revision in compareOptions" :key="revision.id" :value="revision.id">{{ revision.versionLabel }} · {{ revision.message }}</option>
          </select>
        </label>
        <section class="history-preview">
          <template v-if="activeTab === 'pages' && selectedRevision && compareMode && selectedPage">
            <PrototypeDiff
              :before="selectedRevision.html"
              :after="compareRevision?.html ?? selectedPage.draftHtml"
              :before-label="`${selectedRevision.versionLabel} · ${selectedRevision.message}`"
              :after-label="compareLabel"
              :before-document="selectedRevision.documentation"
              :after-document="compareRevision ? compareRevision.documentation : pageDocuments.forPage(selectedPage.id)"
            />
          </template>
          <SnapshotPreview v-else-if="previewHtml" :html="previewHtml"
            :page-id="activeTab === 'pages' ? selectedRevisionId : selectedReleasePage?.id"
            :pages="previewPages" class="history-preview__frame" :title="selectedLabel" @navigate="navigatePreview" />
          <div v-else class="history-preview__empty">
            <Icon name="eye" :size="25" />
            <strong>选择一条记录查看内容</strong>
            <span>{{ activeTab === 'pages' ? '选择页面，再从保存记录中打开一个版本' : '选择发布版本，再选择其中一个页面快照' }}</span>
          </div>
        </section>
      </section>
    </div>

    <Modal v-if="naming" title="命名版本" @close="!renaming && (naming = false)">
      <label class="ps-label">版本名称<input v-model="versionName" class="ps-input" maxlength="120" placeholder="例如 客户确认稿" @keydown.enter="renameVersion" /></label>
      <template #footer><button class="ps-btn" :disabled="renaming" @click="naming = false">取消</button><button class="ps-btn ps-btn--primary" :disabled="renaming || !versionName.trim()" @click="renameVersion">保存名称</button></template>
    </Modal>
    <Modal v-if="showRestore" title="恢复到草稿" :subtitle="`${restorePageName} · ${restoreVersionName}`" @close="!restoring && (showRestore = false)">
      <p>将「{{ restorePageName }}」的页面内容、Markdown 说明与模块绑定恢复至 {{ restoreVersionName }}，并生成一条新的恢复记录。</p>
      <template #footer>
        <button class="ps-btn" :disabled="restoring" @click="showRestore = false">取消</button>
        <button class="ps-btn ps-btn--primary" :disabled="restoring || !canRestore" @click="restoreSelected">{{ restoring ? '恢复中…' : '确认恢复' }}</button>
      </template>
    </Modal>
    <Presentation v-if="presenting" :slides="presentationSlides" :start-id="activeTab === 'pages' ? selectedRevisionId : selectedReleasePage?.id" @close="presenting = false" />
  </div>
</template>

<style scoped>
.history { height: 100%; min-height: 0; display: flex; flex-direction: column; background: var(--ps-bg); }
.history__head { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 23px 28px 17px; flex: none; }
.history__sub { margin-top: 6px; color: var(--ps-text-2); font-size: 12px; }
.history-page { display: grid; gap: 6px; padding: 12px; }
.history-more { position: relative; }
.history-more summary { list-style: none; }
.history-more summary::-webkit-details-marker { display: none; }
.history-more__menu { position: absolute; top: calc(100% + 5px); right: 0; z-index: 2; padding: 4px; min-width: max-content; border: 1px solid var(--ps-border); border-radius: var(--ps-radius); background: var(--ps-surface); box-shadow: var(--ps-shadow-md); }
.history-more__menu button { display: flex; width: 100%; }
.history-compare { display: flex; align-items: center; gap: 10px; padding: 7px 13px; border-bottom: 1px solid var(--ps-border); }
.history-compare select { min-width: 0; max-width: min(100%, 330px); }
.history-main__tools button[aria-pressed='true'] { background: var(--ps-brand-soft); color: var(--ps-brand); }
.history__workspace { flex: 1; min-height: 0; display: grid; grid-template-columns: 310px minmax(0, 1fr); gap: 14px; padding: 0 28px 23px; }
.history-sidebar { min-height: 0; display: flex; flex-direction: column; overflow: hidden; border: 1px solid var(--ps-border); border-radius: 10px; background: var(--ps-surface); }
.history-section { min-height: 0; display: flex; flex-direction: column; padding: 10px; }
.history-section--versions,.history-section--releases { flex: 1; overflow: auto; border-top: 1px solid var(--ps-border); }
.history-section__heading { display: flex; align-items: center; justify-content: space-between; padding: 4px 4px 8px; color: var(--ps-text-2); font-size: 11px; }
.history-section__heading span { color: var(--ps-text-3); }
.release-row:hover,.revision-row:hover,.snapshot-row:hover { background: var(--ps-surface-2); }
.release-row--active,.revision-row--active,.snapshot-row--active { background: var(--ps-brand-soft); border-color: color-mix(in srgb, var(--ps-brand) 26%, var(--ps-border)); }
.history-statebar__draft > span { width: 7px; height: 7px; flex: none; border-radius: 50%; background: var(--ps-warning); }
.revision-row { width: 100%; display: flex; gap: 9px; padding: 8px 6px; border: 1px solid transparent; border-radius: 7px; background: transparent; color: var(--ps-text); text-align: left; cursor: pointer; }
.revision-row--active .revision-row__rail span { background: var(--ps-brand); }
.revision-row__rail { width: 13px; flex: none; position: relative; display: flex; justify-content: center; }
.revision-row__rail::before { position: absolute; top: 6px; bottom: -11px; width: 1px; background: var(--ps-border); content: ''; }
.revision-row:last-of-type .revision-row__rail::before { display: none; }
.revision-row__rail span { z-index: 1; width: 7px; height: 7px; margin-top: 4px; border: 2px solid var(--ps-brand); border-radius: 50%; background: var(--ps-surface); }
.revision-row__body { flex: 1; min-width: 0; display: grid; gap: 5px; }
.revision-row__top,.release-row__top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.revision-row__top strong,.release-row__top strong { color: var(--ps-brand); font-size: 11px; }
.revision-row__top small,.release-row__top small { color: var(--ps-text-3); font-size: 9px; }
.revision-row__message { overflow: hidden; font-size: 11px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.revision-row__meta { display: flex; align-items: center; justify-content: space-between; gap: 6px; color: var(--ps-text-3); font-size: 10px; }
.release-row { width: 100%; display: grid; gap: 6px; margin: 2px 0; padding: 10px; border: 1px solid transparent; border-radius: 7px; background: transparent; color: var(--ps-text); text-align: left; cursor: pointer; }
.release-row__name { overflow: hidden; font-size: 12px; font-weight: 650; text-overflow: ellipsis; white-space: nowrap; }
.release-row__meta { color: var(--ps-text-3); font-size: 10px; }
.snapshot-list { margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--ps-border); }
.snapshot-list__heading { padding: 0 4px 6px; color: var(--ps-text-3); font-size: 10px; }
.snapshot-row { width: 100%; display: flex; align-items: center; gap: 7px; min-height: 35px; padding: 6px 7px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--ps-text-2); text-align: left; cursor: pointer; }
.snapshot-row span { flex: 1; overflow: hidden; font-size: 10px; text-overflow: ellipsis; white-space: nowrap; }
.snapshot-row small { color: var(--ps-text-3); font-size: 9px; }
.history-empty { padding: 14px 5px; color: var(--ps-text-3); font-size: 11px; }
.history-main { min-width: 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden; border: 1px solid var(--ps-border); border-radius: 10px; background: var(--ps-surface); }
.history-main__bar { min-height: 55px; display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 12px; border-bottom: 1px solid var(--ps-border); background: var(--ps-surface-2); }
.history-main__identity { min-width: 0; display: flex; align-items: center; gap: 9px; }
.history-main__identity strong { font-size: 12px; }
.history-main__label { flex: none; padding: 5px 8px; border-radius: 6px; background: var(--ps-brand-soft); color: var(--ps-brand); font-size: 9px; }
.history-main__tools { flex: none; }
.history-statebar { min-height: 36px; display: flex; align-items: center; gap: 13px; padding: 7px 13px; border-bottom: 1px solid var(--ps-border); color: var(--ps-text-3); font-size: 10px; }
.history-statebar__page { display: flex; align-items: center; gap: 5px; color: var(--ps-text-2); font-weight: 650; }
.history-statebar__draft { display: flex; align-items: center; gap: 5px; color: var(--ps-warning); }
.history-statebar__clean { display: flex; align-items: center; gap: 4px; color: var(--ps-success); }
.history-statebar__saved { margin-left: auto; }
.history-preview { flex: 1; min-height: 0; display: flex; overflow: hidden; background: var(--ps-surface-3); }
.history-preview__frame { width: 100%; height: 100%; min-height: 0; border: 0; background: white; }
.history-preview__empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 9px; padding: 20px; color: var(--ps-text-3); text-align: center; }
.history-preview__empty strong { color: var(--ps-text-2); font-size: 13px; }
.history-preview__empty span { font-size: 11px; }
@media (max-width: 950px) {
  .history__head { padding: 20px; }
  .history__workspace { grid-template-columns: 270px minmax(0,1fr); padding: 0 20px 20px; }
}
@media (max-width: 700px) {
  .history { height: auto; min-height: 100%; }
  .history__workspace { grid-template-columns: 1fr; grid-template-rows: minmax(210px, 260px) minmax(420px,1fr); }
  .history-sidebar { min-height: 0; }
  .history-main__bar { align-items: flex-start; flex-direction: column; }
  .history-statebar { flex-wrap: wrap; }
  .history-statebar__saved { margin-left: 0; }
}
@media (max-width: 520px) {
  .history__head { padding: 16px 14px 12px; }
  .history__workspace { padding: 0 14px 14px; }
  .history-section { overflow: auto; }
  .history-main__identity { align-items: flex-start; flex-direction: column; }
  .history-main__tools { width: 100%; flex-wrap: wrap; }
}
@media (prefers-reduced-motion: reduce) { .history * { scroll-behavior: auto; } }
</style>

<style scoped>
.history-scope { display: flex; gap: 6px; padding: 4px 12px 10px; }
.history-scope button[aria-pressed='true'] { background: var(--ps-brand-soft); color: var(--ps-brand); }
.history-search { margin: 0 12px 10px; width: calc(100% - 24px); }
.revision-row { align-items: flex-start; gap: 9px; }
.revision-row :deep(.thumbnail) { width: 65px; height: 44px; }
.revision-row :deep(.thumbnail iframe) { transform: scale(.063); }
.revision-row__summary { color: var(--ps-text-3); font-size: 10px; line-height: 1.5; }
.revision-row__page { color: var(--ps-brand); font-size: 11px; }
.history-sidebar { width: auto; }
@media(max-width:720px) { .history-sidebar { width: auto; } }
</style>

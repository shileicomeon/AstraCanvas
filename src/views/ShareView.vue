<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import Icon from '@/components/ui/Icon.vue';
import ReviewComments from '@/components/ui/ReviewComments.vue';
import { byIndex, get } from '@/db';
import type { DocumentBinding, PageDocument, Project, Release, ReleasePage } from '@/types';
import { formatDate } from '@/lib/format';
import LinkedDocument from '@/editor/LinkedDocument.vue';
import { useCanvas } from '@/editor/useCanvas';
import { decodeSharedSnapshot } from '@/lib/shareSnapshot';
import { loadReview, loadLatestReview } from '@/lib/reviews';

const props = defineProps<{ releaseId: string }>();
const route = useRoute();

const activePageId = ref<string | null>(null);

const release = ref<Pick<Release, 'id' | 'name' | 'version' | 'createdAt'>>();
const project = ref<Pick<Project, 'name'>>();
const releasePages = ref<ReleasePage[]>([]);
const loading = ref(true);
const errorMessage = ref('');
const panel = ref<'documentation' | 'comments' | null>(null);
const latestReviewId = computed(() => typeof route.query.latest === 'string' ? route.query.latest : '');
const resolvedReviewId = ref('');
const reviewId = computed(() => latestReviewId.value ? resolvedReviewId.value : typeof route.query.review === 'string' ? route.query.review : '');

function togglePanel(next: 'documentation' | 'comments') {
  panel.value = panel.value === next ? null : next;
}
const activePage = computed(() => releasePages.value.find((rp) => rp.pageId === activePageId.value) ?? releasePages.value[0] ?? null);
const canvas = useCanvas(true);
const iframeRef = canvas.iframeRef;
const activeSection = ref('');
const focusSequence = ref(0);
const linkedDocument = computed<PageDocument | null>(() => {
  const page = activePage.value;
  return page?.documentation ? { id: page.id, projectId: '', pageId: page.pageId,
    fileName: page.pageName + '.md', markdown: page.documentation, bindings: page.documentBindings ?? [],
    createdAt: release.value?.createdAt ?? '', updatedAt: release.value?.createdAt ?? '' } : null;
});
canvas.configure({ annotations: () => [], showAnnotations: () => false, onHtmlChange: () => {},
  prototypePages: () => releasePages.value.map(page => ({ id: page.pageId, html: page.html })),
  onPrototypeNavigate: id => { activePageId.value = id; },
  onAnnotationClick: () => {}, onBubbleClick: () => {}, onCommentSubmit: () => {},
  onDocumentSection: id => { activeSection.value = id; focusSequence.value++; panel.value = 'documentation'; } });
function locateModule(binding: DocumentBinding) {
  activeSection.value = binding.sectionId;
  canvas.post({ type: 'focusDocument', binding: { ...binding } });
}
watch([activePage, loading], async ([page, busy]) => {
  if (busy || !page) return;
  activeSection.value = '';
  if (panel.value !== 'comments') panel.value = page.documentation ? 'documentation' : null;
  await nextTick();
  canvas.setDocumentLinks(page.documentBindings ?? []);
  canvas.load(page.html, page.pageId);
}, { flush: 'post' });

let request = 0;
async function load() {
  const current = ++request;
  loading.value = true;
  errorMessage.value = '';
  panel.value = reviewId.value ? 'comments' : null;
  activePageId.value = null;
  try {
    let loadedReviewId = typeof route.query.review === 'string' ? route.query.review : '';
    if (latestReviewId.value) loadedReviewId = (await loadLatestReview(latestReviewId.value)).reviewId;
    if (current !== request) return;
    resolvedReviewId.value = loadedReviewId;
    const encoded = route.query.snapshot;
    if (loadedReviewId || (typeof encoded === 'string' && encoded)) {
      const shared = loadedReviewId
        ? await loadReview(loadedReviewId)
        : await decodeSharedSnapshot(encoded as string, props.releaseId);
      if (!latestReviewId.value && shared.release.id !== props.releaseId) throw new Error('评审链接与发布版本不匹配');
      if (current !== request) return;
      release.value = shared.release;
      project.value = { name: shared.projectName };
      releasePages.value = shared.pages;
      return;
    }
    const snapshot = await get<Release>('releases', props.releaseId);
    const [owner, pages] = snapshot
      ? await Promise.all([get<Project>('projects', snapshot.projectId), byIndex<ReleasePage>('releasePages', 'releaseId', snapshot.id)])
      : [undefined, []];
    if (current !== request) return;
    release.value = snapshot;
    project.value = owner;
    releasePages.value = pages;
  } catch (error) {
    if (current === request) errorMessage.value = error instanceof Error ? error.message : '无法读取发布快照';
  } finally {
    if (current === request) loading.value = false;
  }
}
watch(() => [props.releaseId, route.query.snapshot, route.query.review, latestReviewId.value], load, { immediate: true });

watch(activePage, page => {
  if (!page?.documentation && panel.value === 'documentation') panel.value = reviewId.value ? 'comments' : null;
});
</script>

<template>
  <div class="share">
    <header class="share__bar">
      <div class="ps-row ps-gap-8" style="min-width: 0">
        <div class="share__logo"><Icon name="brand" :size="20" /></div>
        <div class="ps-col" style="min-width: 0">
          <span class="share__name ps-truncate">{{ project?.name ?? '产品原型' }}</span>
          <span class="share__ver ps-mono">{{ release?.version ?? '—' }} · {{ reviewId ? '评审' : '只读快照' }}</span>
        </div>
      </div>
      <div class="ps-row ps-gap-8">
        <span v-if="release" class="ps-tag ps-tag--success">发布于 {{ formatDate(release.createdAt) }}</span>
        <button v-if="!loading && !errorMessage && activePage?.documentation" class="ps-btn ps-btn--sm" :aria-pressed="panel === 'documentation'" @click="togglePanel('documentation')">
          <Icon name="file" :size="13" />模块说明
        </button>
        <button v-if="reviewId && !loading && !errorMessage" class="ps-btn ps-btn--sm" :aria-pressed="panel === 'comments'" @click="togglePanel('comments')">
          <Icon name="message" :size="13" />评论
        </button>
      </div>
    </header>

    <div v-if="loading" class="share__empty ps-empty" role="status">正在加载快照…</div>
    <div v-else-if="errorMessage" class="share__empty ps-empty" role="alert">
      {{ errorMessage }} <button class="ps-btn" @click="load">重试</button>
    </div>
    <div v-else-if="!release" class="share__empty ps-empty">
      <Icon name="alert" :size="26" style="opacity: 0.4" />
      <div>当前浏览器没有这份发布快照</div>
    </div>

    <div v-else class="share__body" :class="{ 'share__body--panel': panel && activePage }">
      <aside class="share__side">
        <div class="ps-label share__side-label">页面</div>
        <button
          v-for="rp in releasePages"
          :key="rp.id"
          class="share__item"
          :class="{ 'share__item--active': activePage?.id === rp.id }"
          :aria-pressed="activePage?.id === rp.id"
          @click="activePageId = rp.pageId"
        >
          <Icon name="file" :size="12" />
          <span class="ps-truncate ps-grow" style="text-align: left">{{ rp.pageName }}</span>
          <span class="ps-mono ps-dim" style="font-size: 10px">{{ rp.versionLabel }}</span>
        </button>
      </aside>
      <iframe v-if="activePage" ref="iframeRef" class="share__frame" sandbox="allow-scripts allow-forms allow-popups" title="发布页面预览" />
      <div v-else class="ps-empty">没有页面快照</div>
      <aside v-if="panel && activePage" class="share__panel">
        <header v-if="panel === 'comments'" class="share__panel-heading">
          <strong>评审评论</strong>
          <button class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" aria-label="关闭面板" @click="panel = null"><Icon name="x" :size="16" /></button>
        </header>
        <ReviewComments v-if="panel === 'comments'" :key="reviewId + ':' + activePage.pageId" :review-id="reviewId" :page-id="activePage.pageId" :page-name="activePage.pageName" :version="release?.version" />
        <LinkedDocument v-else :key="activePage.id" :page-id="activePage.pageId" :page-name="activePage.pageName"
          :document="linkedDocument" :active-section="activeSection" :focus-sequence="focusSequence" read-only @locate="locateModule" @close="panel = null" />
      </aside>
    </div>
  </div>
</template>

<style scoped>
.share { display: flex; flex-direction: column; height: 100dvh; background: var(--ps-bg); }
.share__empty { flex: 1; }
.share__bar {
  height: 48px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 16px;
  border-bottom: 1px solid var(--ps-border);
  background: var(--ps-surface);
}
.share__logo {
  width: 25px;
  height: 25px;
  flex: none;
  border-radius: 7px;
  background: var(--ps-brand-fill);
  color: var(--ps-on-brand);
  display: grid;
  place-items: center;
  font-size: 12px;
  font-weight: 700;
}
.share__name { font-size: 13px; font-weight: 600; }
.share__ver { font-size: 10.5px; color: var(--ps-text-3); }
.share__body { flex: 1; min-height: 0; display: grid; grid-template-columns: 190px minmax(0, 1fr); }
.share__side { border-right: 1px solid var(--ps-border); background: var(--ps-surface); overflow-y: auto; padding-bottom: 8px; }
.share__side-label { padding: 8px 10px; white-space: nowrap; }
.share__item {
  display: flex;
  align-items: center;
  gap: 6px;
  width: calc(100% - 12px);
  margin: 0 6px;
  padding: 6px 7px;
  border: 0;
  border-radius: var(--ps-radius-sm);
  background: transparent;
  font-size: 12px;
  color: var(--ps-text-2);
}
.share__item:hover { background: var(--ps-surface-3); }
.share__item--active { background: var(--ps-brand-soft); color: var(--ps-brand); font-weight: 550; }
.share__frame { width: 100%; height: 100%; border: 0; background: #fff; }
.share__body--panel { grid-template-columns: 190px minmax(0, 1fr) minmax(290px, 350px); }
.share__panel { display: flex; flex-direction: column; min-height: 0; min-width: 0; background: var(--ps-surface); border-left: 1px solid var(--ps-border); }
.share__panel-heading { padding: 7px 14px 7px 16px; display: flex; align-items: center; justify-content: space-between; gap: 8px; border-bottom: 1px solid var(--ps-border); }
.share__bar button[aria-pressed='true'] { background: var(--ps-brand-soft); color: var(--ps-brand); }
.share__documentation { overflow: auto; padding: 10px 17px 20px; line-height: 1.7; overflow-wrap: anywhere; }
@media (max-width: 900px) {
  .share__body--panel { grid-template-columns: 150px minmax(0, 1fr) minmax(260px, 305px); }
}
@media (max-width: 690px) {
  .share__body { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
  .share__body--panel { grid-template-rows: auto minmax(185px, 1fr) minmax(410px, 1.5fr); overflow: auto; }
  .share__panel { border-left: 0; border-top: 1px solid var(--ps-border); }
  .share__side { display: flex; align-items: center; overflow: auto; border: 0; border-bottom: 1px solid var(--ps-border); padding: 5px; }
  .share__item { flex: 0 0 auto; width: clamp(123px, 39vw, 180px); margin-inline: 3px; }
  .share__side-label { padding-inline: 6px; }
  .share__bar .ps-tag { display: none; }
}
</style>

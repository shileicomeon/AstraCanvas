<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import Presentation from '@/components/ui/Presentation.vue';
import Icon from '@/components/ui/Icon.vue';
import Modal from '@/components/ui/Modal.vue';
import { state, toast } from '@/store/state';
import { pageDocuments } from '@/store/pageDocument';
import { chatState } from '@/ai/chatTask';
import { changeSummary, sameDocumentation, snapshotDocumentation } from '@/lib/changeSummary';
import { buildPrototypeFiles, zipPrototypeFiles, prototypeFolderName } from '@/lib/prototypeExport';
import { pages, releases } from '@/store/project';
import { formatDate, suggestReleaseVersion } from '@/lib/format';
import { useCanvas } from '@/editor/useCanvas';
import { encodeSharedSnapshot, type SharedSnapshot } from '@/lib/shareSnapshot';
import { createReview, revokeReview, savedReview, savedLatestReview, updateLatestReview, loadReviewComments, resolveReviewComment, revokeLatestReview, type ReviewComment } from '@/lib/reviews';

const props = defineProps<{ projectId: string; releaseId?: string }>();
const router = useRouter();
const presenting = ref(false);
const showPublish = ref(false);
const publishing = ref(false);
const restoring = ref(false);
const showRestore = ref(false);
const publishError = ref('');
const form = ref({ version: '', name: '', description: '' });
const activeReleaseId = ref<string | null>(null);
const previewPageId = ref<string | null>(null);
const selectedPageIds = ref<string[]>([]);
const shareLinkValue = ref('');
const shareMode = ref<'review' | 'readonly'>('review');
const shareError = ref('');
const showRevoke = ref(false);
const showShareLink = ref(false);
const sharing = ref(false);
const shareTarget = ref<'fixed' | 'latest'>('fixed');
const latestLink = ref<ReturnType<typeof savedLatestReview>>(savedLatestReview(props.projectId));
const commentsOpen = ref(false);
const feedback = ref<(ReviewComment & {reviewId:string;releaseId:string;version:string;pageName:string})[]>([]);
const feedbackLoading = ref(false);
const feedbackError = ref('');
const feedbackStatus = ref<'Open' | 'Resolved' | 'all'>('Open');
const selectedFeedback = ref<(typeof feedback.value)[number] | null>(null);
const feedbackPageId = ref('');
const handlingComment = ref('');
const exporting = ref(false);
let feedbackRequest: AbortController | undefined;
onBeforeUnmount(() => feedbackRequest?.abort());
const visibleFeedback = computed(() => feedback.value.filter(item => feedbackStatus.value === 'all' || (item.status ?? 'Open') === feedbackStatus.value));
const projectPages = computed(() => state.pages.filter(page => page.projectId === props.projectId));
function pageChange(pageId: string, against?: string) {
  const page = projectPages.value.find(page => page.id === pageId);
  if (!page) return '页面已删除';
  const baseline = state.releasePages.find(item => item.releaseId === (against ?? latestRelease.value?.id) && item.pageId === pageId);
  if (!baseline) return '新增页面';
  return changeSummary(baseline.html,page.draftHtml,snapshotDocumentation(baseline.documentation,baseline.documentBindings),pageDocuments.forPage(pageId));
}
const selectedChanges = computed(() => selectedPublishPages.value.map(({page}) => ({page,summary:pageChange(page.id)})));
const pendingComments = computed(() => state.annotations.filter(item => item.projectId === props.projectId && selectedPageIds.value.includes(item.pageId) && item.status === 'Open').length + feedback.value.filter(item => selectedPageIds.value.includes(item.pageId) && item.status !== 'Resolved').length);
const publishSummary = computed(() => {
  const changed = selectedChanges.value.filter(item => item.summary !== '内容一致' && item.summary !== '新增页面').length;
  const added = selectedChanges.value.filter(item => item.summary === '新增页面').length;
  const documents = selectedPublishPages.value.filter(({page}) => {
    const baseline = state.releasePages.find(item => item.releaseId === latestRelease.value?.id && item.pageId === page.id);
    return !sameDocumentation(snapshotDocumentation(baseline?.documentation,baseline?.documentBindings),pageDocuments.forPage(page.id));
  }).length;
  return selectedPageIds.value.length + ' 页 · ' + changed + ' 页修改 · ' + added + ' 页新增 · ' + documents + ' 篇说明更新';
});
const activeReleaseChanges = computed(() => {
  if (!activeRelease.value) return [];
  const index = releaseList.value.findIndex(item => item.id === activeRelease.value!.id);
  const previous = releaseList.value[index + 1];
  return releasePageList.value.map(page => {
    const before = state.releasePages.find(item => item.releaseId === previous?.id && item.pageId === page.pageId);
    return {name:page.pageName,summary:before ? changeSummary(before.html,page.html,snapshotDocumentation(before.documentation,before.documentBindings),snapshotDocumentation(page.documentation,page.documentBindings)) : '新增页面'};
  });
});
async function refreshFeedback() {
  feedbackRequest?.abort();
  const request = new AbortController(); feedbackRequest = request;
  feedbackLoading.value = true; feedbackError.value = '';
  try {
    const requests = releaseList.value.flatMap(release => {
      const link = savedReview(release.id);
      if (!link?.ready) return [];
      return state.releasePages.filter(page => page.releaseId === release.id).map(async page => {
        const comments = await loadReviewComments(link.id,page.pageId,request.signal);
        return comments.map(comment => ({...comment,reviewId:link.id,releaseId:release.id,version:release.version,pageName:page.pageName}));
      });
    });
    const results = await Promise.allSettled(requests);
    if (request.signal.aborted) return;
    feedback.value = results.flatMap(result => result.status === 'fulfilled' ? result.value : []).sort((a,b) => b.createdAt.localeCompare(a.createdAt));
    if (results.some(result => result.status === 'rejected')) feedbackError.value = '部分评审评论加载失败，点击刷新重试。';
  } finally { if (!request.signal.aborted) feedbackLoading.value = false; }
}
async function handleFeedback(comment: (typeof feedback.value)[number]) {
  const link = savedReview(comment.releaseId); if (!link || handlingComment.value) return;
  handlingComment.value = comment.id;
  try { const updated = await resolveReviewComment(link,comment.pageId,comment.id,comment.status === 'Resolved' ? 'Open' : 'Resolved'); Object.assign(comment,updated); }
  catch(error) { toast('error',error instanceof Error ? error.message : '评论更新失败'); }
  finally { handlingComment.value = ''; }
}
function prepareFeedback(comment: (typeof feedback.value)[number]) {
  selectedFeedback.value = comment;
  feedbackPageId.value = projectPages.value.find(page => page.id === comment.pageId)?.id ?? '';
}
async function feedbackToRequirement() {
  const comment = selectedFeedback.value;
  const page = projectPages.value.find(page => page.id === feedbackPageId.value);
  if (!comment || !page) return;
  const chat = chatState(props.projectId,page.id);
  const text = '根据 ' + comment.version + '「' + comment.pageName + '」的评审反馈修改当前草稿：\n' + comment.content;
  chat.composerText = [chat.composerText,text].filter(Boolean).join('\n\n');
  selectedFeedback.value = null;
  await router.push({name:'editor',params:{projectId:props.projectId,pageId:page.id},query:{panel:'ai'}});
  toast('success','反馈已加入 AI 输入框，可确认后发送');
}
async function exportRelease() {
  if (!activeRelease.value || exporting.value) return;
  exporting.value = true;
  try {
    const name = (project.value?.name ?? '') + '-' + activeRelease.value.version;
    const files = buildPrototypeFiles(name,releasePageList.value.map(page => ({name:page.pageName,path:projectPages.value.find(item => item.id === page.pageId)?.path ?? page.pageId + '.html',html:page.html,documentation:page.documentation,documentBindings:page.documentBindings})));
    const blob = await zipPrototypeFiles(name,files);
    const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href=url;link.download=prototypeFolderName(name)+'.zip';link.click();setTimeout(() => URL.revokeObjectURL(url),1000);
  } catch(error) { toast('error',error instanceof Error ? error.message : '导出失败'); }
  finally { exporting.value = false; }
}


const project = computed(() => state.projects.find((item) => item.id === props.projectId) ?? null);
const releaseList = computed(() => state.releases.filter(item => item.projectId === props.projectId));
const activeRelease = computed(() => releaseList.value.find((item) => item.id === activeReleaseId.value) ?? null);
const releasePageList = computed(() =>
  activeRelease.value ? state.releasePages.filter((page) => page.releaseId === activeRelease.value!.id) : []
);
const activeReleasePage = computed(() =>
  releasePageList.value.find((page) => page.pageId === previewPageId.value) ?? releasePageList.value[0] ?? null
);
const previewCanvas = useCanvas(true);
const previewFrame = previewCanvas.iframeRef;
previewCanvas.configure({
  annotations: () => [],
  showAnnotations: () => false,
  onHtmlChange: () => {},
  onAnnotationClick: () => {},
  onBubbleClick: () => {},
  onCommentSubmit: () => {},
  onToast: message => toast('info', message),
  prototypePages: () => releasePageList.value.map(page => ({ id: page.pageId, html: page.html })),
  onPrototypeNavigate: id => { previewPageId.value = id; }
});
watch([activeReleasePage, previewFrame], ([page, frame]) => {
  if (page && frame) previewCanvas.load(page.html, page.pageId);
}, { flush: 'post' });
const publishablePages = computed(() => state.pages
  .filter((page) => page.projectId === props.projectId && (!!page.draftHtml.trim() || !!pages.currentRevision(page.id)))
  .map((page) => {
    const revision = pages.currentRevision(page.id);
    return { page, revision, hasDraft: pages.hasDraft(page.id) };
  }));
const selectedPublishPages = computed(() =>
  publishablePages.value.filter((item) => selectedPageIds.value.includes(item.page.id))
);
const latestRelease = computed(() => releaseList.value[0] ?? null);
const currentReview = ref<ReturnType<typeof savedReview>>(null);
const presentationSlides = computed(() => releasePageList.value.map((page) => ({
  id: page.id,
  title: page.pageName,
  html: page.html,
  documentation: page.documentation,
  documentBindings: page.documentBindings
})));

const loading = ref(true);

onMounted(async () => {
  try {
    await pages.load(props.projectId);
    void refreshFeedback();
  } catch {
    toast('error', '发布记录加载失败，请重新打开发布管理');
  } finally {
    loading.value = false;
  }
});

watch([() => props.releaseId, latestRelease], () => {
  const id = releaseList.value.find(item => item.id === props.releaseId)?.id ?? latestRelease.value?.id ?? null;
  if (activeReleaseId.value !== id) {
    activeReleaseId.value = id;
    previewPageId.value = null;
  }
}, { immediate: true });

function selectRelease(id: string) {
  if (activeReleaseId.value !== id) {
    activeReleaseId.value = id;
    previewPageId.value = null;
  }
  if (props.releaseId !== id) void router.replace({ name: 'releases', params: { projectId: props.projectId, releaseId: id } });
}

watch(activeReleaseId, () => {
  currentReview.value = activeReleaseId.value ? savedReview(activeReleaseId.value) : null;
  showShareLink.value = false;
  showRevoke.value = false;
}, { immediate: true });

function openPublish() {
  form.value = {
    version: suggestReleaseVersion(releaseList.value.map(item => item.version)),
    name: project.value?.name ?? '',
    description: ''
  };
  selectedPageIds.value = publishablePages.value.map((item) => item.page.id);
  publishError.value = '';
  showPublish.value = true;
}

async function publish() {
  if (publishing.value) return;
  const version = form.value.version.trim();
  if (!version) {
    publishError.value = '请填写版本号';
    return;
  }
  if (!selectedPageIds.value.length) {
    publishError.value = '至少选择一个页面';
    return;
  }
  if (releaseList.value.some((item) => item.version.trim().toLowerCase() === version.toLowerCase())) {
    publishError.value = '该项目已存在相同版本号';
    return;
  }

  publishing.value = true;
  publishError.value = '';
  try {
    const release = await releases.publish({
      projectId: props.projectId,
      version,
      name: form.value.name.trim() || project.value?.name || '版本',
      description: form.value.description.trim(),
      pageIds: [...selectedPageIds.value],
      includeDrafts: true,
      source: 'manual'
    });
    showPublish.value = false;
    selectRelease(release.id);
    latestLink.value = savedLatestReview(props.projectId);
    currentReview.value = savedReview(release.id);
    toast('success', '版本已发布，页面快照已保存');
  } catch (error) {
    publishError.value = error instanceof Error ? error.message : '发布失败，请检查发布记录后重试';
  } finally {
    publishing.value = false;
  }
}

async function restoreRelease() {
  if (!activeRelease.value || restoring.value) return;
  restoring.value = true;
  try {
    await releases.restoreRelease(props.projectId, activeRelease.value.id);
    showRestore.value = false;
    toast('success', `已将 ${activeRelease.value.version} 的页面恢复为新草稿版本`);
  } catch (error) {
    toast('error', error instanceof Error ? error.message : '回滚失败，请重试');
  } finally {
    restoring.value = false;
  }
}

function snapshot(): SharedSnapshot | null {
  const selected = activeRelease.value;
  if (!selected || !releasePageList.value.length) return null;
  return {
    format: 'productspace-share-v1',
    release: { id: selected.id, name: selected.name, version: selected.version, createdAt: selected.createdAt },
    projectName: project.value?.name || selected.name,
    pages: releasePageList.value
  };
}

function snapshotForLatest(): SharedSnapshot | null {
  const release = latestRelease.value;
  if (!release) return null;
  return {format:'productspace-share-v1',release:{id:release.id,name:release.name,version:release.version,createdAt:release.createdAt},projectName:project.value?.name ?? release.name,pages:state.releasePages.filter(page => page.releaseId === release.id)};
}

function linkFor(releaseId: string, query: Record<string, string>) {
  return new URL(router.resolve({ name: 'share', params: { releaseId }, query }).href, window.location.href).href;
}

function openShare() {
  if (!activeRelease.value) return;
  showShareLink.value = true;
  shareTarget.value = 'fixed';
  setShareMode('review');
}

function setShareMode(mode: 'review' | 'readonly') {
  shareMode.value = mode;
  shareError.value = '';
  shareLinkValue.value = shareTarget.value === 'latest' ? latestLink.value?.ready ? linkFor('latest', {latest:latestLink.value.id}) : '' : activeRelease.value && mode === 'review' && currentReview.value?.ready
    ? linkFor(activeRelease.value.id, { review: currentReview.value.id }) : '';
}

async function generateShare() {
  const selected = snapshot();
  if (!selected || sharing.value) return;
  const releaseId = selected.release.id;
  sharing.value = true;
  shareError.value = '';
  try {
    if (shareMode.value === 'review') {
      const selectedSnapshot = shareTarget.value === 'latest' ? snapshotForLatest() : selected;
      const link = await createReview(selectedSnapshot!);
      if (shareTarget.value === 'latest') {
        latestLink.value = await updateLatestReview(props.projectId,link);
        shareLinkValue.value = linkFor('latest',{latest:latestLink.value.id});
        return;
      }
      if (activeReleaseId.value !== releaseId) return;
      currentReview.value = link;
      shareLinkValue.value = linkFor(releaseId, { review: link.id });
    } else {
      const encoded = await encodeSharedSnapshot(selected);
      if (activeReleaseId.value === releaseId) shareLinkValue.value = linkFor(releaseId, { snapshot: encoded });
    }
  } catch (error) {
    if (activeReleaseId.value === releaseId) shareError.value = error instanceof Error ? error.message : '分享链接生成失败';
  } finally {
    sharing.value = false;
  }
}

async function disableLatest() {
  const link = latestLink.value;
  if (!link || sharing.value) return;
  sharing.value = true;
  try {
    await revokeLatestReview(props.projectId, link);
    latestLink.value = null;
    shareLinkValue.value = '';
    toast('success', '最新发布链接已撤销');
  } catch (error) { shareError.value = error instanceof Error ? error.message : '撤销失败'; }
  finally { sharing.value = false; }
}

async function disableReview() {
  const releaseId = activeRelease.value?.id;
  const link = currentReview.value;
  if (!releaseId || !link || sharing.value) return;
  sharing.value = true;
  shareError.value = '';
  try {
    await revokeReview(releaseId, link);
    if (activeReleaseId.value !== releaseId) return;
    currentReview.value = null;
    showRevoke.value = false;
    shareLinkValue.value = '';
    toast('success', '评审链接已撤销');
  } catch (error) {
    showRevoke.value = false;
    shareError.value = error instanceof Error ? error.message : '撤销评审链接失败';
  } finally {
    sharing.value = false;
  }
}

async function copyShareLinkFromDialog() {
  try {
    await navigator.clipboard.writeText(shareLinkValue.value);
    toast('success', '分享链接已复制');
  } catch {
    const input = document.querySelector<HTMLInputElement>('#release-share-link');
    input?.focus();
    input?.select();
    if (document.execCommand('copy')) toast('success', '分享链接已复制');
    else toast('info', '链接已选中，请按 Ctrl+C 或 ⌘C 复制');
  }
}
</script>

<template>
  <div class="releases">
    <header class="releases__head">
      <div>
        <h1 class="ps-view-title">发布管理</h1>
        <p class="releases__sub" v-if="latestRelease">最新发布 <strong class="ps-mono">{{ latestRelease.version }}</strong> · {{ formatDate(latestRelease.createdAt) }}</p>
      </div>
      <button class="ps-btn ps-btn--primary" :disabled="loading || !publishablePages.length" @click="openPublish">
        <Icon name="rocket" :size="14" />发布新版本
      </button>
    </header>

    <div v-if="loading" class="ps-empty ps-grow" role="status">正在加载发布记录…</div>
    <div v-else class="releases__layout" :class="{ 'releases__layout--empty': !releaseList.length }">
      <aside v-if="releaseList.length" class="release-list" aria-label="发布版本列表">
        <div class="release-list__head">
          <span>版本记录</span>
          <span class="release-list__count">{{ releaseList.length }}</span>
        </div>
        <button
          v-for="item in releaseList"
          :key="item.id"
          class="release-row"
          :class="{ 'release-row--active': item.id === activeReleaseId }"
          :aria-pressed="item.id === activeReleaseId"
          @click="selectRelease(item.id)"
        >
          <span class="release-row__top">
            <span class="release-row__version ps-mono">{{ item.version }}</span>
            <span v-if="item.id === latestRelease?.id" class="ps-tag ps-tag--success">最新</span>
          </span>
          <span class="release-row__name">{{ item.name }}</span>
          <span class="release-row__meta">{{ formatDate(item.createdAt) }} · {{ state.releasePages.filter((page) => page.releaseId === item.id).length }} 页</span>
        </button>
      </aside>

      <section class="release-content">
        <template v-if="activeRelease">
          <section class="release-overview">
            <div class="release-overview__identity">
              <span class="release-overview__version ps-mono">{{ activeRelease.version }}</span>
              <div class="release-overview__copy">
                <h2>{{ activeRelease.name }}</h2>
                <p v-if="activeRelease.description">{{ activeRelease.description }}</p>
              </div>
            </div>
            <div class="release-overview__meta">
              <span>{{ releasePageList.length }} 个页面</span>
              <span>{{ formatDate(activeRelease.createdAt) }}</span>
              <span>发布者 {{ activeRelease.createdByName }}</span>
            </div>
            <div class="ps-row ps-gap-6 release-overview__actions">
              <button class="ps-btn ps-btn--primary ps-btn--sm" :disabled="!releasePageList.length" @click="openShare">
                <Icon name="link" :size="13" />分享与评审
              </button>
              <button class="ps-btn ps-btn--sm" @click="commentsOpen = true; refreshFeedback()"><Icon name="message" :size="13" />评审反馈 <span>{{ feedback.filter(item => item.status !== 'Resolved').length }}</span></button>
              <button class="ps-btn ps-btn--tone ps-btn--export ps-btn--sm" :disabled="exporting" @click="exportRelease">导出此版本</button>
              <button class="ps-btn ps-btn--sm" @click="showRestore = true">
                <Icon name="undo" :size="13" />恢复此版本
              </button>
              <button class="ps-btn ps-btn--sm" :disabled="!releasePageList.length" @click="presenting = true">
                <Icon name="maximize" :size="13" />全屏演示
              </button>
            </div>
          </section>

          <details class="release-changes"><summary>本次发布变更 · {{ activeReleaseChanges.filter(item => item.summary !== '内容一致').length }} 页有变化</summary><ul><li v-for="item in activeReleaseChanges" :key="item.name">{{ item.name }} · {{ item.summary }}</li></ul></details>
          <section class="snapshot-workspace" :class="{ 'snapshot-workspace--single': releasePageList.length < 2 }" aria-label="页面快照预览">
            <aside v-if="releasePageList.length > 1" class="snapshot-pages">
              <div class="snapshot-pages__head">
                <strong>页面</strong>
                <span>{{ releasePageList.length }}</span>
              </div>
              <button
                v-for="page in releasePageList"
                :key="page.id"
                class="snapshot-page"
                :class="{ 'snapshot-page--active': activeReleasePage?.id === page.id }"
                :aria-pressed="activeReleasePage?.id === page.id"
                @click="previewPageId = page.pageId"
              >
                <Icon name="file" :size="14" />
                <span class="snapshot-page__text">
                  <strong>{{ page.pageName }}</strong>
                  <small class="ps-mono">{{ page.versionLabel }}</small>
                </span>
              </button>
              <div v-if="!releasePageList.length" class="snapshot-pages__empty">该版本没有页面快照</div>
            </aside>
            <div class="snapshot-preview">
              <div class="snapshot-preview__toolbar">
                <span>{{ activeReleasePage?.pageName ?? '页面预览' }}</span>
                <span v-if="activeReleasePage" class="ps-mono">页面保存版 {{ activeReleasePage.versionLabel }}</span>
              </div>
              <iframe
                v-if="activeReleasePage"
                ref="previewFrame"
                :key="activeReleasePage.id"
                class="snapshot-preview__frame"
                sandbox="allow-scripts allow-forms allow-popups"
                title="发布快照预览"
              />
              <div v-else class="snapshot-preview__empty">
                <Icon name="eye" :size="24" />
                <span>选择一个页面查看发布快照</span>
              </div>
            </div>
          </section>
        </template>
        <div v-else class="release-empty">
          <div class="release-empty__mark"><Icon name="rocket" :size="24" /></div>
          <h2>还没有发布版本</h2>
          <p>发布时可以选择页面，未保存的草稿会先生成一个保存版本。</p>
          <button v-if="publishablePages.length" class="ps-btn ps-btn--primary" @click="openPublish"><Icon name="rocket" :size="14" />发布第一个版本</button>
          <RouterLink v-else :to="{ name: 'editor', params: { projectId } }" class="ps-btn ps-btn--primary">去编辑页面</RouterLink>
        </div>
      </section>
    </div>

    <Presentation v-if="presenting" :slides="presentationSlides" :start-id="activeReleasePage?.id" @close="presenting = false" />

    <Modal v-if="showShareLink && !showRevoke" title="分享与评审" :subtitle="activeRelease?.version" @close="!sharing && (showShareLink = false)">
      <div class="share-modes" aria-label="链接版本"><button class="ps-btn" :disabled="sharing" :aria-pressed="shareTarget === 'fixed'" @click="shareTarget = 'fixed'; setShareMode(shareMode)">固定版本</button><button class="ps-btn" :disabled="sharing" :aria-pressed="shareTarget === 'latest'" @click="shareTarget = 'latest'; setShareMode('review')">最新发布</button></div>
      <p v-if="shareTarget === 'latest'" class="ps-dim">此地址打开最新发布 {{ latestRelease?.version }}，后续发布成功后会更新。评论按发布版本记录。</p>
      <div v-if="shareTarget === 'fixed'" class="share-modes" aria-label="链接权限">
        <button class="ps-btn" :aria-pressed="shareMode === 'review'" :disabled="sharing" @click="setShareMode('review')"><Icon name="message" :size="14" />允许评论</button>
        <button class="ps-btn" :aria-pressed="shareMode === 'readonly'" :disabled="sharing" @click="setShareMode('readonly')"><Icon name="eye" :size="14" />只读</button>
      </div>
      <p class="ps-dim">{{ shareMode === 'review' ? '持有链接的访客无需登录，可以按页面留下评论。你也可以打开同一链接查看反馈。' : '将快照放进链接，访客可浏览页面和说明。' }}</p>
      <label v-if="shareLinkValue" class="ps-col ps-gap-6">
        <span class="ps-label">分享链接</span>
        <input id="release-share-link" :value="shareLinkValue" class="ps-input ps-mono" readonly @focus="($event.target as HTMLInputElement).select()" />
      </label>
      <p v-if="shareError" class="publish-error" role="alert">{{ shareError }}</p>
      <template #footer>
        <button v-if="shareTarget === 'latest' && latestLink?.ready" class="ps-btn ps-btn--ghost" :disabled="sharing" @click="disableLatest">撤销最新链接</button>
        <button v-if="shareTarget === 'latest' && shareLinkValue" class="ps-btn" :disabled="sharing" @click="generateShare">{{ sharing ? '更新中…' : '更新为最新发布' }}</button>
        <button v-if="shareTarget === 'fixed' && shareMode === 'review' && currentReview?.ready" class="ps-btn ps-btn--ghost" @click="showRevoke = true">撤销链接</button>
        <template v-if="shareLinkValue">
          <a class="ps-btn" :href="shareLinkValue" target="_blank" rel="noopener">打开{{ shareMode === 'review' ? '评审' : '预览' }}</a>
          <button class="ps-btn ps-btn--primary" @click="copyShareLinkFromDialog"><Icon name="link" :size="13" />复制链接</button>
        </template>
        <button v-else class="ps-btn ps-btn--primary" :disabled="sharing" @click="generateShare">{{ sharing ? '正在生成…' : '生成链接' }}</button>
      </template>
    </Modal>

    <Modal v-if="showRevoke" title="撤销评审链接" subtitle="撤销将使该链接失效，并删除通过此链接提交的评论。" @close="!sharing && (showRevoke = false)">
      <template #footer>
        <button class="ps-btn" :disabled="sharing" @click="showRevoke = false">取消</button>
        <button class="ps-btn ps-btn--danger" :disabled="sharing" @click="disableReview">{{ sharing ? '撤销中…' : '撤销评审链接' }}</button>
      </template>
    </Modal>

    <Modal v-if="showPublish" title="发布新版本" subtitle="为发布快照选择页面，快照内容会固定保存" @close="!publishing && (showPublish = false)">
      <div class="publish-fields">
        <div class="ps-field">
          <label class="ps-label" for="release-version">版本号</label>
          <input id="release-version" v-model="form.version" class="ps-input ps-mono" placeholder="V1.0" />
        </div>
        <div class="ps-field">
          <label class="ps-label" for="release-name">版本名称</label>
          <input id="release-name" v-model="form.name" class="ps-input" placeholder="例如：首版原型" />
        </div>
        <div class="ps-field">
          <label class="ps-label" for="release-description">发布说明</label>
          <textarea id="release-description" v-model="form.description" class="ps-textarea" rows="2" placeholder="简述本次发布内容" />
        </div>
      </div>

      <section class="publish-check" aria-label="发布变更检查"><strong>{{ publishSummary }}</strong><p v-if="pendingComments">{{ pendingComments }} 条评论待处理，可继续发布。</p><p v-if="feedbackError" role="alert">{{ feedbackError }}</p><button class="ps-btn ps-btn--sm" @click="form.description = selectedChanges.filter(item => item.summary !== '内容一致').map(item => item.page.name + ' · ' + item.summary).join('\n')">填入变更说明</button></section>
      <section class="publish-pages">
        <header class="publish-pages__head">
          <div>
            <strong>纳入快照的页面</strong>
            <span>{{ selectedPageIds.length }} / {{ publishablePages.length }} 已选择</span>
          </div>
          <button class="ps-btn ps-btn--ghost ps-btn--sm" @click="selectedPageIds = selectedPageIds.length === publishablePages.length ? [] : publishablePages.map((item) => item.page.id)">
            {{ selectedPageIds.length === publishablePages.length ? '清空选择' : '全选页面' }}
          </button>
        </header>
        <div v-if="publishablePages.length" class="publish-pages__list">
          <label v-for="item in publishablePages" :key="item.page.id" class="publish-page">
            <input v-model="selectedPageIds" type="checkbox" :value="item.page.id" />
            <span class="publish-page__copy">
              <strong>{{ item.page.name }}</strong><small>{{ pageChange(item.page.id) }}</small>
              <small>{{ item.hasDraft ? '包含当前草稿，发布时会先保存新版本' : '使用最近保存版本' }}</small>
            </span>
            <span v-if="item.hasDraft" class="ps-tag ps-tag--warning">草稿有更新</span>
            <span v-else class="publish-page__version ps-mono">{{ item.revision?.versionLabel }}</span>
          </label>
        </div>
        <div v-else class="publish-pages__empty">当前项目还没有可发布的页面内容。</div>
      </section>

      <p v-if="publishError" class="publish-error" role="alert">{{ publishError }}</p>
      <template #footer>
        <button class="ps-btn" :disabled="publishing" @click="showPublish = false">取消</button>
        <button class="ps-btn ps-btn--primary" :disabled="publishing || !selectedPublishPages.length" @click="publish">
          <Icon name="rocket" :size="13" />{{ publishing ? '发布中…' : `发布 ${selectedPublishPages.length} 个页面` }}
        </button>
      </template>
    </Modal>

    <Modal v-if="commentsOpen" title="评审反馈" :width="760" @close="commentsOpen = false">
      <div class="feedback-tools"><select v-model="feedbackStatus" class="ps-select" aria-label="反馈状态"><option value="Open">待处理</option><option value="Resolved">已处理</option><option value="all">全部</option></select><button class="ps-btn ps-btn--sm" :disabled="feedbackLoading" @click="refreshFeedback">刷新</button></div>
      <p v-if="feedbackError" class="publish-error" role="alert">{{ feedbackError }}</p><p v-if="feedbackLoading" class="ps-dim">正在加载反馈…</p>
      <div class="feedback-list"><article v-for="comment in visibleFeedback" :key="comment.reviewId + comment.id" class="feedback-item"><header><strong>{{ comment.author }}</strong><small>{{ comment.version }} · {{ comment.pageName }} · {{ formatDate(comment.createdAt) }}</small></header><p>{{ comment.content }}</p><div class="ps-row ps-gap-6"><button class="ps-btn ps-btn--sm" @click="selectRelease(comment.releaseId); previewPageId = comment.pageId; commentsOpen = false">查看当时页面</button><button class="ps-btn ps-btn--tone ps-btn--request ps-btn--sm" @click="prepareFeedback(comment)">转为修改要求</button><button class="ps-btn ps-btn--sm" :disabled="!!handlingComment" @click="handleFeedback(comment)">{{ comment.status === 'Resolved' ? '重新打开' : '标记已处理' }}</button></div></article><p v-if="!feedbackLoading && !visibleFeedback.length" class="ps-dim">暂无此状态的评审反馈。</p></div>
    </Modal>
    <Modal v-if="selectedFeedback" title="将反馈应用到当前草稿" @close="selectedFeedback = null"><p>{{ selectedFeedback.version }} · {{ selectedFeedback.pageName }}</p><p>{{ selectedFeedback.content }}</p><label class="ps-label">目标页面<select v-model="feedbackPageId" class="ps-select"><option value="" disabled>选择当前项目中的页面</option><option v-for="page in projectPages" :key="page.id" :value="page.id">{{ page.name }}</option></select></label><template #footer><button class="ps-btn" @click="selectedFeedback = null">取消</button><button class="ps-btn ps-btn--primary" :disabled="!feedbackPageId" @click="feedbackToRequirement">加入修改要求</button></template></Modal>
    <Modal v-if="showRestore" title="恢复发布版本" :subtitle="activeRelease ? `将 ${activeRelease.version} 的页面内容保存为当前草稿的新版本` : ''" @close="!restoring && (showRestore = false)">
      <div class="restore-summary">
        <span class="restore-summary__icon"><Icon name="undo" :size="17" /></span>
        <div>
          <strong>{{ activeRelease?.name }}</strong>
          <p>{{ releasePageList.length }} 个页面将生成新的恢复版本，原有历史记录与发布快照会保留。</p>
        </div>
      </div>
      <template #footer>
        <button class="ps-btn" :disabled="restoring" @click="showRestore = false">取消</button>
        <button class="ps-btn ps-btn--primary" :disabled="restoring || !releasePageList.length" @click="restoreRelease">
          <Icon name="undo" :size="13" />{{ restoring ? '恢复中…' : '恢复为新版本' }}
        </button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.releases { height: 100%; min-height: 0; display: flex; flex-direction: column; background: var(--ps-bg); }
.releases__head { display: flex; align-items: center; justify-content: space-between; gap: 18px; padding: 24px 30px 17px; flex: none; }
.releases__sub { margin-top: 6px; color: var(--ps-text-2); font-size: 13px; }
.releases__sub strong { color: var(--ps-brand); }
.releases__layout { flex: 1; min-height: 0; display: grid; grid-template-columns: 238px minmax(0, 1fr); gap: 14px; padding: 0 30px 24px; }
.releases__layout.releases__layout--empty { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); }
.share-modes { display: flex; gap: 6px; }
.share-modes button[aria-pressed='true'] { background: var(--ps-brand-soft); color: var(--ps-brand); border-color: var(--ps-brand); }
.release-list { min-height: 0; overflow: auto; padding: 12px; border: 1px solid var(--ps-border); border-radius: 10px; background: var(--ps-surface); }
.release-list__head { display: flex; align-items: center; justify-content: space-between; padding: 3px 3px 11px; color: var(--ps-text); font-size: 13px; font-weight: 700; }
.release-list__count { min-width: 24px; padding: 3px 7px; border-radius: 999px; background: var(--ps-surface-3); color: var(--ps-text-2); font-size: 11px; text-align: center; }
.release-row { width: 100%; display: grid; gap: 7px; margin: 2px 0; padding: 12px; border: 1px solid transparent; border-radius: 8px; background: transparent; color: var(--ps-text); text-align: left; cursor: pointer; transition: background .15s ease, border-color .15s ease; }
.release-row:hover { background: var(--ps-surface-2); border-color: var(--ps-border); }
.release-row--active { background: var(--ps-brand-soft); border-color: color-mix(in srgb, var(--ps-brand) 32%, var(--ps-border)); }
.release-row__top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.release-row__version { color: var(--ps-brand); font-size: 13px; font-weight: 750; }
.release-row__name { overflow: hidden; font-size: 13px; font-weight: 650; text-overflow: ellipsis; white-space: nowrap; }
.release-row__meta { color: var(--ps-text-3); font-size: 11px; }
.release-content { min-width: 0; min-height: 0; display: flex; flex-direction: column; gap: 12px; }
.release-overview { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 12px 18px; flex: none; padding: 16px 18px; border: 1px solid var(--ps-border); border-radius: 10px; background: var(--ps-surface); }
.release-overview__identity { display: flex; align-items: flex-start; gap: 13px; min-width: 0; }
.release-overview__version { flex: none; display: inline-flex; min-height: 31px; align-items: center; padding: 0 10px; border-radius: 8px; background: var(--ps-brand-fill); color: var(--ps-on-brand); font-size: 13px; font-weight: 750; }
.release-overview__copy { min-width: 0; }
.release-overview__copy h2 { overflow: hidden; margin: 1px 0 5px; font-size: 16px; font-weight: 720; text-overflow: ellipsis; white-space: nowrap; }
.release-overview__copy p { margin: 0; color: var(--ps-text-2); font-size: 12px; line-height: 1.55; }
.release-overview__meta { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px 12px; color: var(--ps-text-3); font-size: 11px; }
.release-overview__actions { grid-column: 1 / -1; justify-content: flex-end; padding-top: 10px; border-top: 1px solid var(--ps-border); }
.snapshot-workspace { flex: 1; min-height: 0; display: grid; grid-template-columns: 220px minmax(0, 1fr); overflow: hidden; border: 1px solid var(--ps-border); border-radius: 10px; background: var(--ps-surface); }
.snapshot-pages { min-height: 0; overflow: auto; padding: 10px; border-right: 1px solid var(--ps-border); }
.snapshot-pages__head { display: flex; align-items: center; justify-content: space-between; padding: 4px 5px 10px; font-size: 12px; }
.snapshot-pages__head span { color: var(--ps-text-3); font-size: 11px; }
.snapshot-page { width: 100%; display: flex; align-items: center; gap: 9px; min-height: 53px; margin: 2px 0; padding: 8px; border: 1px solid transparent; border-radius: 7px; background: transparent; color: var(--ps-text-2); text-align: left; cursor: pointer; }
.snapshot-page:hover { background: var(--ps-surface-2); }
.snapshot-page--active { border-color: var(--ps-border); background: var(--ps-brand-soft); color: var(--ps-brand); }
.snapshot-page__text { min-width: 0; display: grid; gap: 3px; }
.snapshot-page__text strong { overflow: hidden; color: inherit; font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.snapshot-page__text small { color: var(--ps-text-3); font-size: 10px; }
.snapshot-pages__empty { padding: 14px 5px; color: var(--ps-text-3); font-size: 12px; }
.snapshot-preview { min-width: 0; min-height: 0; display: flex; flex-direction: column; background: var(--ps-surface-3); }
.snapshot-preview__toolbar { min-height: 40px; display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 0 13px; border-bottom: 1px solid var(--ps-border); background: var(--ps-surface-2); color: var(--ps-text-2); font-size: 11px; }
.snapshot-preview__frame { flex: 1; width: 100%; min-height: 0; border: 0; background: white; }
.snapshot-preview__empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; color: var(--ps-text-3); font-size: 12px; }
.release-empty { flex: 1; min-height: 300px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; padding: 28px; border: 1px dashed var(--ps-border); border-radius: 10px; background: var(--ps-surface); text-align: center; }
.release-empty__mark { width: 48px; height: 48px; display: grid; place-items: center; border-radius: 12px; background: var(--ps-brand-soft); color: var(--ps-brand); }
.release-empty h2 { margin: 0; font-size: 17px; }
.release-empty p { max-width: 38ch; margin: 0 0 4px; color: var(--ps-text-2); font-size: 12px; line-height: 1.6; }
.publish-fields { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 10px 12px; }
.publish-fields .ps-field:last-child { grid-column: 1 / -1; }
.publish-pages { display: grid; gap: 8px; }
.publish-pages__head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.publish-pages__head > div { display: grid; gap: 3px; }
.publish-pages__head strong { font-size: 12px; }
.publish-pages__head span { color: var(--ps-text-3); font-size: 10px; }
.publish-pages__list { max-height: 250px; overflow: auto; border: 1px solid var(--ps-border); border-radius: 8px; }
.publish-page { display: flex; align-items: center; gap: 10px; min-height: 54px; padding: 8px 10px; border-bottom: 1px solid var(--ps-border); cursor: pointer; }
.publish-page:last-child { border-bottom: 0; }
.publish-page input { accent-color: var(--ps-brand); }
.publish-page__copy { flex: 1; min-width: 0; display: grid; gap: 3px; }
.publish-page__copy strong { overflow: hidden; font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.publish-page__copy small { color: var(--ps-text-3); font-size: 10px; }
.publish-page__version { color: var(--ps-text-3); font-size: 10px; }
.publish-pages__empty { padding: 18px 12px; border: 1px dashed var(--ps-border); border-radius: 8px; color: var(--ps-text-3); font-size: 12px; }
.publish-error { margin: 0; color: var(--ps-danger); font-size: 12px; }
.restore-summary { display: flex; gap: 12px; padding: 13px; border: 1px solid var(--ps-border); border-radius: 9px; background: var(--ps-surface-2); }
.restore-summary__icon { flex: none; width: 34px; height: 34px; display: grid; place-items: center; border-radius: 8px; background: var(--ps-brand-soft); color: var(--ps-brand); }
.restore-summary strong { font-size: 13px; }
.restore-summary p { margin: 5px 0 0; color: var(--ps-text-2); font-size: 11px; line-height: 1.6; }
@media (max-width: 1050px) {
  .releases__head { padding: 20px 20px 14px; }
  .releases__layout { padding: 0 20px 20px; grid-template-columns: 235px minmax(0, 1fr); }
  .snapshot-workspace { grid-template-columns: 180px minmax(0, 1fr); }
}
@media (max-width: 720px) {
  .releases { height: auto; min-height: 100%; }
  .releases__head { align-items: center; }
  .releases__layout { grid-template-columns: 1fr; grid-template-rows: auto minmax(500px, 1fr); }
  .release-list { display: flex; flex-wrap: nowrap; gap: 6px; padding: 8px; }
  .release-list__head { flex: none; align-self: center; padding: 4px 8px; }
  .release-row { flex: 0 0 190px; }
  .release-overview { grid-template-columns: 1fr; }
  .release-overview__meta { justify-content: flex-start; }
  .release-overview__actions { justify-content: flex-start; overflow-x: auto; }
  .snapshot-workspace { grid-template-columns: 140px minmax(0, 1fr); }
}
@media (max-width: 520px) {
  .releases__head { padding: 17px 14px 12px; }
  .releases__layout { padding: 0 14px 14px; }
  .snapshot-workspace { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(260px, 1fr); }
  .snapshot-pages { max-height: 130px; border-right: 0; border-bottom: 1px solid var(--ps-border); }
  .snapshot-page { display: inline-flex; width: auto; min-width: 150px; vertical-align: top; }
  .publish-fields { grid-template-columns: 1fr; }
  .publish-fields .ps-field:last-child { grid-column: auto; }
}
@media (prefers-reduced-motion: reduce) { .release-row { transition: none; } }
.snapshot-workspace.snapshot-workspace--single { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(300px, 1fr); }
.release-overview__version { max-width: 21ch; overflow: hidden; overflow-wrap: anywhere; }
</style>

<style scoped>
.release-changes { border: 1px solid var(--ps-border); border-radius: 8px; padding: 10px 14px; background: var(--ps-surface); font-size: 12px; }
.release-changes summary { cursor: pointer; font-weight: 600; }
.release-changes ul { max-height: 170px; overflow: auto; line-height: 1.9; }
.publish-check { margin: 12px 0; padding: 12px; display: grid; gap: 8px; background: var(--ps-brand-soft); border-radius: 8px; font-size: 12px; }
.publish-check p { margin: 0; color: var(--ps-text-2); }
.publish-check button { justify-self: start; }
.feedback-tools { display: flex; justify-content: space-between; gap: 10px; }
.feedback-tools select { width: 130px; }
.feedback-list { max-height: 55vh; overflow: auto; }
.feedback-item { padding: 14px 0; border-bottom: 1px solid var(--ps-border); }
.feedback-item header { display: grid; gap: 5px; }
.feedback-item small { color: var(--ps-text-3); }
.feedback-item p { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.6; }
.feedback-item > div { flex-wrap: wrap; }
</style>

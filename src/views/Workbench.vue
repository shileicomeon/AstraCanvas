<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import Icon from '@/components/ui/Icon.vue';
import { state } from '@/store/state';
import { pages } from '@/store/project';
import { annotations } from '@/store/annotation';
import { memories } from '@/store/memory';
import { saveSettings } from '@/store/session';
import { ANNOTATION_TYPE_LABEL, MEMORY_LAYER_LABEL } from '@/types';
import { timeAgo, formatDate } from '@/lib/format';

const props = defineProps<{ projectId: string }>();
const router = useRouter();
const tab = ref<'overview' | 'annotations' | 'memory' | 'timeline'>('overview');

const project = computed(() => state.projects.find((p) => p.id === props.projectId) ?? null);
const projectPages = computed(() => state.pages.filter((page) => page.projectId === props.projectId));
const projectAnnotations = computed(() => state.annotations.filter((annotation) => annotation.projectId === props.projectId));
const stats = computed(() => ({
  pages: projectPages.value.length,
  revisions: state.revisions.filter((revision) => revision.projectId === props.projectId).length,
  open: annotations.stats(props.projectId).open,
  resolved: annotations.stats(props.projectId).resolved,
  releases: state.releases.filter(release => release.projectId === props.projectId).length
}));

const openAnnotations = computed(() =>
  state.annotations.filter((a) => a.projectId === props.projectId && a.status === 'Open').slice(0, 12)
);

const confirmedMemories = computed(() => memories.confirmed(props.projectId).slice(0, 10));
const recentEvents = computed(() => state.timeline.filter((event) => event.projectId === props.projectId).slice(0, 14));

onMounted(async () => {
  await pages.load(props.projectId);
  await saveSettings({ lastProjectId: props.projectId });
});

const projectOptions = computed(() =>
  [...state.projects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((p) => ({ id: p.id, name: p.name }))
);

async function switchProject(id: string) {
  if (!id || id === props.projectId) return;
  await saveSettings({ lastProjectId: id });
  router.push('/projects/' + id);
}

function openEditor(pageId?: string) {
  router.push('/projects/' + props.projectId + '/editor' + (pageId ? '/' + pageId : ''));
}

function pageName(pageId: string | null): string {
  return state.pages.find((p) => p.id === pageId)?.name ?? '—';
}
</script>

<template>
  <div class="ps-view wb">
    <header class="ps-view-header">
      <div>
        <h1 class="ps-view-title">{{ project?.name ?? '项目' }}</h1>
        <p v-if="project?.description" class="ps-view-description">{{ project.description }}</p>
      </div>
      <div class="ps-row ps-gap-8 wb__actions">
        <select v-if="projectOptions.length > 1" class="ps-select wb__switch" aria-label="切换项目" :value="props.projectId" @change="switchProject(($event.target as HTMLSelectElement).value)">
          <option v-for="p in projectOptions" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <button class="ps-btn ps-btn--primary" @click="openEditor()">
          <Icon name="edit" :size="13" />进入编辑
        </button>
      </div>
    </header>

    <nav class="wb__tabs" aria-label="项目视图">
      <button v-for="t in (['overview', 'annotations', 'memory', 'timeline'] as const)" :key="t" class="wb__tab" :class="{ 'wb__tab--active': tab === t }" :aria-pressed="tab === t" @click="tab = t">
        {{ { overview: '概览', annotations: '注释', memory: '项目规则', timeline: '时间线' }[t] }}
      </button>
    </nav>

    <div class="wb__body">
      <template v-if="tab === 'overview'">
        <section class="stats">
          <div class="stat"><div class="stat__label">页面</div><div class="stat__value">{{ stats.pages }}</div></div>
          <div class="stat"><div class="stat__label">版本</div><div class="stat__value">{{ stats.revisions }}</div></div>
          <div class="stat"><div class="stat__label">待处理注释</div><div class="stat__value stat__value--warn">{{ stats.open }}</div></div>
          <RouterLink :to="{ name: 'releases', params: { projectId } }" class="stat"><div class="stat__label">已发布版本</div><div class="stat__value stat__value--ai">{{ stats.releases }}</div></RouterLink>
        </section>

        <div class="cols">
          <section class="panel">
            <div class="panel__head">
              <h2 class="ps-panel-title">页面</h2>
              <button class="ps-btn ps-btn--ghost ps-btn--sm" @click="openEditor()">全部编辑 →</button>
            </div>
            <div class="page-list">
              <button v-for="p in projectPages" :key="p.id" class="page-item" @click="openEditor(p.id)">
                <div class="page-item__thumb">
                  <Icon name="file" :size="14" />
                </div>
                <div class="page-item__meta">
                  <span class="page-item__name ps-truncate">{{ p.name }}</span>
                  <span class="page-item__sub ps-mono">{{ pages.currentRevision(p.id)?.versionLabel ?? '暂无保存版本' }}</span>
                </div>
                <span v-if="pages.hasDraft(p.id)" class="ps-tag ps-tag--warning">草稿</span>
              </button>
              <div v-if="!projectPages.length" class="ps-empty" style="padding: 24px">暂无页面</div>
            </div>
          </section>

          <section class="panel">
            <div class="panel__head">
              <h2 class="ps-panel-title">待处理注释</h2>
              <span class="ps-tag ps-tag--warning">{{ stats.open }}</span>
            </div>
            <div v-if="!openAnnotations.length" class="ps-empty" style="padding: 24px">没有待处理注释</div>
            <ul v-else class="ann-list">
              <li v-for="a in openAnnotations" :key="a.id">
                <RouterLink class="ann-item" :to="{ name: 'editor', params: { projectId: props.projectId, pageId: a.pageId }, query: { annotation: a.id } }">
                <span class="ps-tag ps-tag--neutral">{{ ANNOTATION_TYPE_LABEL[a.type] }}</span>
                <div class="ann-item__body">
                  <div class="ann-item__text">{{ a.content }}</div>
                  <div class="ann-item__meta">{{ pageName(a.pageId) }} · {{ a.authorName }} · {{ timeAgo(a.createdAt) }}</div>
                </div>
                </RouterLink>
              </li>
            </ul>
          </section>
        </div>
      </template>

      <template v-else-if="tab === 'annotations'">
        <section class="panel">
          <div class="panel__head">
            <h2 class="ps-panel-title">全部注释</h2>
            <div class="ps-row ps-gap-6">
              <span class="ps-tag ps-tag--warning">待处理 {{ stats.open }}</span>
              <span class="ps-tag ps-tag--success">已解决 {{ stats.resolved }}</span>
            </div>
          </div>
          <div v-if="projectAnnotations.length" class="table-scroll">
          <table class="table">
            <thead>
              <tr><th style="width: 76px">类型</th><th>内容</th><th style="width: 120px">页面</th><th style="width: 110px">元素</th><th style="width: 88px">状态</th><th style="width: 96px">作者</th></tr>
            </thead>
            <tbody>
              <tr v-for="a in projectAnnotations" :key="a.id">
                <td><span class="ps-tag ps-tag--neutral">{{ ANNOTATION_TYPE_LABEL[a.type] }}</span></td>
                <td class="table__content"><RouterLink :to="{ name: 'editor', params: { projectId: props.projectId, pageId: a.pageId }, query: { annotation: a.id } }">{{ a.content }}</RouterLink></td>
                <td class="ps-muted">{{ pageName(a.pageId) }}</td>
                <td class="ps-mono ps-dim" style="font-size: 10.5px">{{ a.elementId ?? '位置' }}</td>
                <td>
                  <span class="ps-tag" :class="a.status === 'Open' ? 'ps-tag--warning' : 'ps-tag--success'">
                    {{ a.status === 'Open' ? '待处理' : '已解决' }}
                  </span>
                </td>
                <td class="ps-muted">{{ a.authorName }}</td>
              </tr>
            </tbody>
          </table>
          </div>
          <div v-else class="ps-empty">暂无注释</div>
        </section>
      </template>

      <template v-else-if="tab === 'memory'">
        <section class="panel">
          <div class="panel__head">
            <h2 class="ps-panel-title">已生效的项目规则</h2>
            <RouterLink :to="'/projects/' + props.projectId + '/memory'" class="ps-btn ps-btn--ghost ps-btn--sm">管理 →</RouterLink>
          </div>
          <div v-if="!confirmedMemories.length" class="ps-empty">暂无规则。可在管理中添加跨任务复用的产品约定。</div>
          <ul v-else class="mem-list">
            <li v-for="m in confirmedMemories" :key="m.id" class="mem-item">
              <div class="ps-row ps-gap-6">
                <span class="ps-tag ps-tag--ai">{{ MEMORY_LAYER_LABEL[m.layer] }}</span>
                <span class="ps-dim" style="font-size: 11px">{{ m.type }}</span>
              </div>
              <p class="mem-item__content">{{ m.content }}</p>
            </li>
          </ul>
        </section>
      </template>

      <template v-else>
        <section class="panel">
          <h2 class="ps-panel-title" style="margin-bottom: 14px">项目时间线</h2>
          <ol class="timeline">
            <li v-for="e in recentEvents" :key="e.id" class="tl-item">
              <span class="tl-dot" :class="{ 'tl-dot--ai': e.actorType === 'ai' }" />
              <div class="tl-body">
                <div class="tl-title">{{ e.title }}</div>
                <div class="tl-meta">{{ e.actorName }} · {{ formatDate(e.createdAt) }}</div>
              </div>
            </li>
          </ol>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.wb h1, .wb .ps-view-description { overflow-wrap: anywhere; }
.wb__actions { flex-wrap: wrap; }
.wb__switch { width: min(180px, 100%); }

.wb__tabs { display: flex; gap: 2px; margin-bottom: 14px; border-bottom: 1px solid var(--ps-border); }
.wb__tab {
  height: 32px;
  padding: 0 12px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  font-size: 13px;
  color: var(--ps-text-2);
  margin-bottom: -1px;
}
.wb__tab:hover { color: var(--ps-text); }
.wb__tab--active { color: var(--ps-brand); border-bottom-color: var(--ps-brand); font-weight: 550; }

.stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); border-bottom: 1px solid var(--ps-border); margin-bottom: 22px; }
.stat { padding: 10px 12px; border-inline-end: 1px solid var(--ps-border); }
.stat:last-child { border-inline-end: 0; }
.stat__label { font-size: 11.5px; color: var(--ps-text-2); }
.stat__value { font-size: 21px; font-weight: 600; margin-top: 2px; }
.stat__value--warn { color: var(--ps-warning); }
.stat__value--ai { color: var(--ps-ai); }

.cols { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 23px; }
@media (max-width: 720px) {
  .cols { grid-template-columns: minmax(0, 1fr); }
  .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .stat:nth-child(2) { border-inline-end: 0; }
  .stat:nth-child(n + 3) { border-top: 1px solid var(--ps-border); }
}

.panel { min-width: 0; }
.panel__head { display: flex; align-items: center; justify-content: space-between; padding-bottom: 8px; margin-bottom: 8px; border-bottom: 1px solid var(--ps-border); }

.page-list { display: flex; flex-direction: column; gap: 1px; }
.page-item {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 7px;
  border: 0;
  border-radius: var(--ps-radius-sm);
  background: transparent;
  text-align: left;
}
.page-item:hover { background: var(--ps-surface-3); }
.page-item__thumb {
  width: 26px;
  height: 26px;
  flex: none;
  border-radius: 6px;
  background: var(--ps-surface-3);
  color: var(--ps-text-3);
  display: grid;
  place-items: center;
}
.page-item__meta { flex: 1; min-width: 0; display: flex; flex-direction: column; line-height: 1.35; }
.page-item__name { font-size: 13px; font-weight: 500; }
.page-item__sub { font-size: 10.5px; color: var(--ps-text-3); }

.ann-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 7px; }
.ann-item { display: flex; gap: 8px; padding: 8px; border-bottom: 1px solid var(--ps-border); color: var(--ps-text); }
.ann-item:hover { background: var(--ps-brand-soft); text-decoration: none; }
.ann-item__body { min-width: 0; }
.ann-item__text { font-size: 12px; line-height: 1.55; }
.ann-item__meta { font-size: 10.5px; color: var(--ps-text-3); margin-top: 2px; }

.table-scroll { overflow-x: auto; }
.table { width: 100%; min-width: 570px; border-collapse: collapse; font-size: 12.5px; }
.table th { text-align: left; font-size: 11px; font-weight: 500; color: var(--ps-text-3); padding: 7px 8px; border-bottom: 1px solid var(--ps-border); }
.table td { padding: 9px 8px; border-bottom: 1px solid var(--ps-surface-3); vertical-align: top; }
.table tbody tr:hover { background: var(--ps-surface-2); }
.table__content { line-height: 1.55; max-width: 380px; }

.mem-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.mem-item { padding: 9px 10px; border: 1px solid var(--ps-border); border-radius: var(--ps-radius); }
.mem-item__content { font-size: 12.5px; line-height: 1.6; margin-top: 5px; }

.timeline { list-style: none; margin: 0; padding: 0 0 0 4px; display: flex; flex-direction: column; gap: 14px; }
.tl-item { display: flex; gap: 10px; position: relative; padding-left: 12px; }
.tl-item::before { content: ''; position: absolute; left: 2px; top: 10px; bottom: -14px; width: 1px; background: var(--ps-border); }
.tl-item:last-child::before { display: none; }
.tl-dot { position: absolute; left: -1px; top: 5px; width: 7px; height: 7px; border-radius: 50%; background: var(--ps-brand); border: 1.5px solid var(--ps-surface); }
.tl-dot--ai { background: var(--ps-ai); }
.tl-title { font-size: 12.5px; line-height: 1.5; }
.tl-meta { font-size: 10.5px; color: var(--ps-text-3); margin-top: 1px; }
</style>

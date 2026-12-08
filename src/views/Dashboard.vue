<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import Icon from '@/components/ui/Icon.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import { all } from '@/db';
import { state } from '@/store/state';
import { canWrite } from '@/store/session';
import { timeAgo } from '@/lib/format';
import type { Annotation, Page, Release, TimelineEvent } from '@/types';

const workspace = computed(() => state.workspaces.find((item) => item.id === state.activeWorkspaceId));
const projectIds = computed(() => new Set(state.projects.map((item) => item.id)));
const records = ref<{ pages: Page[]; annotations: Annotation[]; releases: Release[]; events: TimelineEvent[] } | null>(null);
const loadError = ref(false);
let request = 0;

async function refresh() {
  const current = ++request;
  records.value = null;
  loadError.value = false;
  try {
    const [pages, annotations, releases, events] = await Promise.all([
      all<Page>('pages'), all<Annotation>('annotations'), all<Release>('releases'), all<TimelineEvent>('timeline')
    ]);
    if (current === request) records.value = { pages, annotations, releases, events };
  } catch {
    if (current === request) loadError.value = true;
  }
}

watch(() => state.activeWorkspaceId, refresh, { immediate: true });

const metrics = computed(() => {
  const belongs = (item: { projectId: string }) => projectIds.value.has(item.projectId);
  const data = records.value;
  return [
    { label: '项目', icon: 'folder', value: state.projects.length },
    { label: '原型页面', icon: 'file', value: data?.pages.filter(belongs).length },
    { label: '待处理评论', icon: 'message', value: data?.annotations.filter((item) => belongs(item) && item.status === 'Open').length },
    { label: '已发布版本', icon: 'rocket', value: data?.releases.filter(belongs).length }
  ];
});
const recent = computed(() => [...state.projects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6));
const events = computed(() => records.value?.events.filter((item) => projectIds.value.has(item.projectId))
  .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 6) ?? []);
const activeProject = computed(() => recent.value.find((item) => item.id === state.settings.lastProjectId) ?? recent.value[0]);
const statuses = { Draft: '草稿', InProgress: '进行中', Review: '评审中', Released: '已发布', Archived: '已归档' };
</script>

<template>
  <div class="ps-view dashboard">
    <header class="ps-view-header">
      <div>
        <h1 class="ps-view-title">工作台</h1>
        <p class="ps-view-description">{{ workspace?.name }}</p>
      </div>
      <RouterLink v-if="canWrite()" :to="{ name: 'projects', query: { action: 'create' } }" class="ps-btn ps-btn--primary">
        <Icon name="plus" :size="16" /> 新建项目
      </RouterLink>
    </header>

    <dl class="metrics" aria-label="工作空间统计" :aria-busy="!records && !loadError">
      <div v-for="metric in metrics" :key="metric.label" class="metric">
        <dt><Icon :name="metric.icon" :size="16" />{{ metric.label }}</dt>
        <dd v-if="metric.value !== undefined">{{ metric.value }}</dd>
        <dd v-else-if="!loadError" class="ps-skeleton"><span class="ps-sr-only">加载中</span></dd>
        <dd v-else>—</dd>
      </div>
    </dl>

    <div class="dashboard-grid">
      <section class="dashboard-section" aria-labelledby="recent-projects">
        <header class="section-head">
          <h2 id="recent-projects">最近项目</h2>
          <RouterLink :to="{ name: 'projects' }" class="ps-btn ps-btn--ghost ps-btn--sm">所有项目 <Icon name="arrowRight" :size="14" /></RouterLink>
        </header>
        <RouterLink v-if="activeProject" :to="{ name: 'editor', params: { projectId: activeProject.id } }" class="continue">
          <span class="ps-icon-tile"><Icon name="edit" :size="18" /></span>
          <span class="continue__meta"><small>继续编辑</small><strong class="ps-truncate">{{ activeProject.name }}</strong></span>
          <Icon name="arrowUpRight" :size="18" />
        </RouterLink>
        <div v-if="recent.length" class="project-rows">
          <RouterLink v-for="project in recent" :key="project.id" :to="{ name: 'workbench', params: { projectId: project.id } }" class="project-row">
            <span class="ps-icon-tile"><Icon name="folder" :size="17" /></span>
            <span class="project-row__meta"><strong class="ps-truncate">{{ project.name }}</strong><small v-if="project.description" class="ps-truncate">{{ project.description }}</small></span>
            <span class="ps-tag ps-tag--neutral">{{ statuses[project.status] }}</span>
            <time :datetime="project.updatedAt">{{ timeAgo(project.updatedAt) }}</time>
          </RouterLink>
        </div>
        <EmptyState v-else icon="folder" title="还没有项目">
          <RouterLink v-if="canWrite()" :to="{ name: 'projects', query: { action: 'import' } }" class="ps-btn">
            <Icon name="upload" :size="15" /> 导入原型
          </RouterLink>
        </EmptyState>
      </section>

      <section class="dashboard-section activity" aria-labelledby="workspace-activity">
        <header class="section-head"><h2 id="workspace-activity">最近动态</h2><Icon name="clock" :size="17" class="ps-dim" /></header>
        <div v-if="loadError" class="ps-empty" role="alert">无法加载工作空间动态<button class="ps-btn ps-btn--sm" @click="refresh">重试</button></div>
        <div v-else-if="!records" class="activity__loading" aria-label="正在加载动态">
          <span v-for="row in 3" :key="row" class="ps-skeleton" />
        </div>
        <ul v-else-if="events.length" class="events">
          <li v-for="event in events" :key="event.id">
            <RouterLink :to="{ name: 'timeline', params: { projectId: event.projectId } }" class="event">
              <span class="event__icon"><Icon :name="event.actorType === 'ai' ? 'sparkles' : 'clock'" :size="14" /></span>
              <span><strong>{{ event.title }}</strong><small>{{ event.actorName }} · {{ timeAgo(event.createdAt) }}</small></span>
            </RouterLink>
          </li>
        </ul>
        <div v-else class="ps-empty">暂无动态</div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.metrics { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); margin: 0 0 32px; border-block: 1px solid var(--ps-border); }
.metric { min-width: 0; padding: 17px 20px; }
.metric:first-child { padding-left: 0; }
.metric + .metric { border-left: 1px solid var(--ps-border); }
.metric dt { display: flex; align-items: center; gap: 7px; font-size: 12px; color: var(--ps-text-2); }
.metric dt svg { color: var(--ps-brand); }
.metric dd { margin: 5px 0 0; font-size: 30px; line-height: 1.15; font-weight: 680; font-variant-numeric: tabular-nums; }
.metric dd.ps-skeleton { width: 29px; height: 25px; margin-top: 10px; }
.dashboard-grid { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr); gap: 34px; }
.dashboard-section { min-width: 0; }
.section-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 43px; padding: 0 0 9px; border-bottom: 1px solid var(--ps-border); }
.section-head h2 { font-size: 16px; font-weight: 680; }
.continue { display: flex; align-items: center; gap: 12px; margin-top: 12px; padding: 13px; border: 1px solid var(--ps-border); border-radius: 8px; color: var(--ps-brand); background: var(--ps-brand-soft); }
.continue:hover, .project-row:hover, .event:hover { text-decoration: none; background: var(--ps-surface-3); }
.continue__meta, .project-row__meta { display: grid; flex: 1; min-width: 0; }
.continue__meta strong { font-size: 15px; color: var(--ps-text); }
.continue__meta small { font-size: 11px; }
.project-rows { margin-top: 8px; }
.project-row { display: flex; align-items: center; gap: 11px; min-height: 59px; padding: 8px 7px; color: var(--ps-text); border-bottom: 1px solid var(--ps-border); }
.project-row small, .project-row time, .event small { color: var(--ps-text-3); font-size: 11px; }
.project-row time { white-space: nowrap; }
.project-row strong, .event strong { font-weight: 610; }
.events { list-style: none; margin: 0; padding: 0; }
.event { display: flex; align-items: flex-start; gap: 10px; padding: 11px 7px; border-bottom: 1px solid var(--ps-border); color: var(--ps-text); overflow-wrap: anywhere; }
.event strong, .event small { display: block; }
.event__icon { display: grid; place-items: center; flex: none; width: 28px; height: 28px; border-radius: 7px; color: var(--ps-brand); background: var(--ps-brand-soft); }
.activity__loading { display: grid; gap: 14px; padding: 20px 0; }
.activity__loading span { height: 23px; }
@media (max-width: 1080px) { .dashboard-grid { gap: 21px; } }
@media (max-width: 680px) {
  .metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); margin-bottom: 23px; }
  .metric { padding: 11px 12px; }
  .metric:nth-child(3) { border-left: 0; padding-left: 0; }
  .metric:nth-child(n + 3) { border-top: 1px solid var(--ps-border); }
  .metric dd { font-size: 25px; }
  .dashboard-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 440px) { .project-row time { display: none; } }
</style>

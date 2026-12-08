<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '../ui/Icon.vue';
import Modal from '../ui/Modal.vue';
import ProjectRenameModal from '../ProjectRenameModal.vue';
import WorkspaceMenu from './WorkspaceMenu.vue';
import { state } from '@/store/state';
import { canWrite, saveSettings } from '@/store/session';
import { all } from '@/db';
import type { Page } from '@/types';

const route = useRoute();
const router = useRouter();
const collapsed = ref(false);
const mobileOpen = ref(false);
const mobileToggle = ref<HTMLElement | null>(null);
const sideNav = ref<HTMLElement | null>(null);
const searchOpen = ref(false);
const showProjectRename = ref(false);
const query = ref('');
const selected = ref(0);
const searchResults = ref<HTMLElement | null>(null);
const searchablePages = ref<Page[]>([]);
const searchPending = ref(false);
const searchIncomplete = ref(false);
let searchRequest = 0;
const mainContent = ref<HTMLElement | null>(null);

const primaryNav = [
  { label: '工作台', icon: 'home', name: 'dashboard' },
  { label: '所有项目', icon: 'grid', name: 'projects' },
  { label: '知识库', icon: 'layers', name: 'knowledge' },
  { label: '插件与集成', icon: 'puzzle', name: 'plugins' }
];
const projectNav = [
  { label: '项目概览', icon: 'folder', name: 'workbench' },
  { label: '设计编辑', icon: 'edit', name: 'editor' },
  { label: '版本历史', icon: 'git', name: 'versions' },
  { label: '发布管理', icon: 'rocket', name: 'releases' },
  { label: '时间线', icon: 'clock', name: 'timeline' }
];
const project = computed(() => {
  const id = route.params.projectId || state.settings.lastProjectId;
  return state.projects.find((item) => item.id === id);
});
const currentLabel = computed(() => route.name === 'memory' ? '项目规则' :
  [...primaryNav, ...projectNav].find((item) => item.name === route.name)?.label ?? '设置'
);
const entries = computed(() => {
  const search = query.value.trim().toLocaleLowerCase();
  const matches = (label: string) => label.toLocaleLowerCase().includes(search);
  const projectNames = new Map(state.projects.map(item => [item.id, item.name]));
  const locations = [...primaryNav, { label: '设置', name: 'settings', icon: 'settings' }]
    .filter(item => matches(item.label))
    .map(item => ({ key: item.name, label: item.label, detail: '工作空间', icon: item.icon, to: { name: item.name } }));
  const projects = state.projects.filter(item => matches(item.name)).map(item => ({
    key: item.id, label: item.name, detail: '项目', icon: 'folder', to: { name: 'workbench', params: { projectId: item.id } }
  }));
  const pages = search ? searchablePages.value
    .filter(page => projectNames.has(page.projectId) && matches(page.name))
    .sort((a, b) => Number(b.projectId === project.value?.id) - Number(a.projectId === project.value?.id))
    .map(page => ({
      key: page.id, label: page.name, detail: projectNames.get(page.projectId), icon: 'file',
      to: { name: 'editor', params: { projectId: page.projectId, pageId: page.id } }
    })) : [];
  return [...pages, ...projects, ...locations].slice(0, 10);
});

watch(query, () => { selected.value = 0; });
watch(() => route.fullPath, () => {
  mobileOpen.value = false;
  searchOpen.value = false;
});
watch(() => state.activeWorkspaceId, () => {
  searchRequest++;
  searchablePages.value = [];
  searchPending.value = false;
  searchIncomplete.value = false;
  searchOpen.value = false;
});

async function openSearch() {
  mobileOpen.value = false;
  query.value = '';
  selected.value = 0;
  searchOpen.value = true;
  searchablePages.value = [];
  searchPending.value = true;
  searchIncomplete.value = false;
  const request = ++searchRequest;
  try {
    const rows = await all<Page>('pages');
    if (request === searchRequest) searchablePages.value = rows;
  } catch {
    if (request === searchRequest) searchIncomplete.value = true;
  } finally {
    if (request === searchRequest) searchPending.value = false;
  }
}

function choose(index: number) {
  const item = entries.value[index];
  if (!item) return;
  searchOpen.value = false;
  void router.push(item.to);
}

function moveSelection(delta: number) {
  const count = entries.value.length;
  if (!count) return;
  selected.value = (selected.value + delta + count) % count;
  searchResults.value?.children[selected.value]?.scrollIntoView({ block: 'nearest' });
}

async function toggleMobile() {
  mobileOpen.value = !mobileOpen.value;
  if (!mobileOpen.value) return;
  await nextTick();
  sideNav.value?.querySelector<HTMLElement>('[aria-current="page"], .nav-item')?.focus();
}

function closeMobile() {
  mobileOpen.value = false;
  mobileToggle.value?.focus();
}

function onShortcut(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    if (searchOpen.value) searchOpen.value = false;
    else openSearch();
  }
  if (event.key === 'Escape' && mobileOpen.value && !event.defaultPrevented) closeMobile();
}

async function toggleTheme() {
  await saveSettings({ theme: state.settings.theme === 'light' ? 'dark' : 'light' });
}
async function onWorkspaceChanged() {
  mobileOpen.value = false;
  if (route.params.projectId) await router.push({ name: 'dashboard' });
}

onMounted(() => window.addEventListener('keydown', onShortcut));
onBeforeUnmount(() => window.removeEventListener('keydown', onShortcut));
</script>

<template>
  <slot v-if="route.name === 'share'" />
  <div v-else class="shell" :class="{ 'shell--collapsed': collapsed, 'shell--drawer': mobileOpen, 'shell--editor': route.name === 'editor' }">
    <a class="skip-link" href="#workspace-content" @click.prevent="mainContent?.focus()">跳到主内容</a>
    <button v-if="mobileOpen" type="button" class="sidebar-overlay" aria-label="关闭导航" tabindex="-1" @click="closeMobile" />
    <aside ref="sideNav" id="workspace-navigation" class="sidebar">
      <RouterLink :to="{ name: 'dashboard' }" class="sidebar__brand" aria-label="ProductSpace 工作台">
        <span class="brand-mark"><Icon name="brand" :size="24" :stroke="1.75" /></span>
        <span class="brand-name">ProductSpace</span>
      </RouterLink>

      <div class="sidebar__workspace">
        <WorkspaceMenu :collapsed="collapsed && !mobileOpen" @change="onWorkspaceChanged" />
      </div>

      <nav class="sidebar__nav" aria-label="工作空间导航">
        <div class="nav-caption">工作空间</div>
        <RouterLink v-for="item in primaryNav" :key="item.name" :to="{ name: item.name }" class="nav-item" :class="{ 'nav-item--active': route.name === item.name }" :title="item.label">
          <Icon :name="item.icon" :size="17" />
          <span>{{ item.label }}</span>
        </RouterLink>

        <template v-if="project">
          <div class="nav-caption nav-caption--project">
            <span class="ps-truncate ps-grow" :title="project.name">{{ project.name }}</span>
            <button v-if="canWrite()" type="button" class="project-rename" title="重命名项目" aria-label="重命名当前项目" @click="showProjectRename = true"><Icon name="edit" :size="13" /></button>
          </div>
          <RouterLink
            v-for="item in projectNav"
            :key="item.name"
            :to="{ name: item.name, params: { projectId: project.id } }"
            class="nav-item"
            :class="{ 'nav-item--active': route.name === item.name }"
            :title="item.label"
            :aria-current="route.name === item.name ? 'page' : undefined"
          >
            <Icon :name="item.icon" :size="17" />
            <span>{{ item.label }}</span>
          </RouterLink>
        </template>
      </nav>

      <div class="sidebar__foot">
        <RouterLink :to="{ name: 'settings' }" class="nav-item" :class="{ 'nav-item--active': route.name === 'settings' }" title="设置">
          <Icon name="settings" :size="17" /><span>设置</span>
        </RouterLink>
        <button type="button" class="nav-item sidebar__collapse" :title="collapsed ? '展开侧栏' : '收起侧栏'" @click="collapsed = !collapsed">
          <Icon name="panel" :size="17" /><span>{{ collapsed ? '展开侧栏' : '收起侧栏' }}</span>
        </button>
      </div>
    </aside>

    <div class="main" :inert="mobileOpen">
      <header class="topbar">
        <button ref="mobileToggle" class="ps-btn ps-btn--ghost ps-btn--icon mobile-toggle" type="button" aria-label="打开导航" :aria-expanded="mobileOpen" aria-controls="workspace-navigation" @click="toggleMobile">
          <Icon name="menu" :size="19" />
        </button>
        <nav class="breadcrumbs" aria-label="当前位置">
          <template v-if="route.params.projectId">
            <RouterLink :to="{ name: 'projects' }" class="crumb crumb--parent">所有项目</RouterLink>
            <Icon name="chevronRight" :size="12" class="crumb--parent" />
            <RouterLink v-if="route.name !== 'workbench'" :to="{ name: 'workbench', params: { projectId: route.params.projectId } }" class="crumb ps-truncate">
              {{ project?.name ?? '项目' }}
            </RouterLink>
            <Icon v-if="route.name !== 'workbench'" name="chevronRight" :size="12" />
          </template>
          <span class="crumb crumb--current ps-truncate" aria-current="page">{{ route.name === 'workbench' ? project?.name ?? '项目' : currentLabel }}</span>
        </nav>
        <div class="topbar__tools">
          <button class="search-trigger" type="button" aria-label="搜索项目与页面" @click="openSearch">
            <Icon name="search" :size="16" />
            <span>搜索项目与页面</span><kbd>⌘ / Ctrl K</kbd>
          </button>
          <button class="ps-btn ps-btn--ghost ps-btn--icon" type="button" :aria-label="state.settings.theme === 'light' ? '切换到深色' : '切换到浅色'" :title="state.settings.theme === 'light' ? '切换到深色' : '切换到浅色'" @click="toggleTheme">
            <Icon :name="state.settings.theme === 'light' ? 'moon' : 'sun'" :size="18" />
          </button>
          <RouterLink :to="{ name: 'settings' }" class="avatar" :title="state.currentUser?.name" aria-label="个人与工作空间设置">
            {{ state.currentUser?.name?.slice(0, 1) ?? 'U' }}
          </RouterLink>
        </div>
      </header>
      <main id="workspace-content" ref="mainContent" class="content" tabindex="-1"><slot /></main>
    </div>

    <ProjectRenameModal v-if="showProjectRename && project" :key="project.id" :project="project" @close="showProjectRename = false" />
    <Modal v-if="searchOpen" title="快速搜索" :width="520" @close="searchOpen = false">
      <div class="command-search">
        <Icon name="search" :size="18" />
        <input
          v-model="query"
          type="search"
          aria-label="搜索项目与页面"
          placeholder="输入项目或页面名称" :aria-busy="searchPending"
          @keydown.down.prevent="moveSelection(1)"
          @keydown.up.prevent="moveSelection(-1)"
          @keydown.enter.prevent="choose(selected)"
        />
      </div>
      <div v-if="entries.length" ref="searchResults" class="command-results">
        <button v-for="(item, index) in entries" :key="item.key" type="button" class="command-item" :class="{ 'command-item--active': index === selected }" @click="choose(index)" @pointerenter="selected = index">
          <Icon :name="item.icon" :size="16" />
          <span class="ps-grow ps-truncate">{{ item.label }}</span>
          <small class="ps-truncate">{{ item.detail }}</small>
          <Icon name="arrowRight" :size="14" />
        </button>
      </div>
      <p v-else class="command-empty" role="status">{{ searchPending ? '正在查找页面…' : '没有匹配的项目或页面' }}</p>
      <p v-if="searchIncomplete" class="command-empty" role="status">页面搜索暂时不可用</p>
    </Modal>
  </div>
</template>

<style scoped>
.shell { display: grid; grid-template-columns: var(--ps-sidebar-w) minmax(0, 1fr); height: 100dvh; overflow: hidden; background: var(--ps-bg); }
.shell--collapsed { grid-template-columns: 68px minmax(0, 1fr); }
.sidebar { display: flex; flex-direction: column; min-width: 0; min-height: 0; background: var(--ps-rail); color: var(--ps-rail-text); border-right: 1px solid var(--ps-rail-border); z-index: 10; }
.sidebar__brand { display: flex; align-items: center; gap: 10px; min-height: var(--ps-header-h); padding: 0 19px; color: var(--ps-rail-text); text-decoration: none; flex: none; }
.brand-mark { display: grid; place-items: center; flex: none; width: 36px; height: 36px; border-radius: 10px; background: var(--ps-rail-accent); color: var(--ps-on-brand); }
.brand-name { font-size: 17px; font-weight: 720; letter-spacing: -.022em; white-space: nowrap; }
.sidebar__workspace { padding: 7px 12px 15px; }
.sidebar__nav { flex: 1; overflow-y: auto; padding: 3px 12px 12px; }
.nav-caption { padding: 13px 10px 7px; color: var(--ps-rail-caption); font-size: 11px; font-weight: 650; }
.nav-caption--project { display: flex; align-items: center; gap: 5px; margin-top: 15px; border-top: 1px solid var(--ps-rail-border); }
.project-rename { display: grid; place-items: center; flex: none; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 5px; background: transparent; color: var(--ps-rail-muted); }
.project-rename:hover { background: var(--ps-rail-active); color: var(--ps-rail-accent); }
.nav-item { position: relative; display: flex; align-items: center; gap: 10px; width: 100%; min-height: 40px; margin-bottom: 3px; padding: 0 10px; border: 1px solid transparent; border-radius: var(--ps-radius); background: transparent; color: var(--ps-rail-muted); text-align: left; font-size: 13px; font-weight: 560; white-space: nowrap; }
.nav-item:hover { background: var(--ps-rail-hover); color: var(--ps-rail-text); text-decoration: none; }
.sidebar :focus-visible { outline-color: var(--ps-rail-accent); }
.nav-item--active, .nav-item--active:hover { color: var(--ps-rail-accent); background: var(--ps-rail-active); font-weight: 680; }
.nav-item--active::before { content: ''; position: absolute; inset: 10px auto 10px -12px; width: 3px; border-radius: 0 4px 4px 0; background: var(--ps-rail-accent); }
.sidebar__foot { border-top: 1px solid var(--ps-rail-border); padding: 10px 12px 13px; }
.shell--collapsed .sidebar__brand { justify-content: center; padding-inline: 0; }
.shell--collapsed :is(.brand-name, .nav-caption, .nav-item span) { display: none; }
.shell--collapsed .nav-item { justify-content: center; padding: 0; }
.shell--collapsed .sidebar__workspace { padding-inline: 11px; }
.main { display: grid; grid-template-rows: var(--ps-header-h) minmax(0, 1fr); min-width: 0; min-height: 0; }
.topbar { display: flex; align-items: center; gap: 16px; min-width: 0; padding: 0 clamp(16px, 3.4vw, 48px); border-bottom: 1px solid var(--ps-border); background: var(--ps-surface); }
.shell--editor { --ps-header-h: 52px; }
.shell--editor .topbar { padding-inline: 16px; }
.breadcrumbs { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; color: var(--ps-text-3); }
.crumb { color: var(--ps-text-2); white-space: nowrap; font-size: 13px; }
.crumb--current { color: var(--ps-text); font-weight: 680; }
.topbar__tools { display: flex; align-items: center; gap: 11px; flex: none; }
.search-trigger { display: flex; align-items: center; gap: 8px; min-height: 36px; padding: 0 8px 0 11px; border: 1px solid var(--ps-border); border-radius: 9px; background: var(--ps-surface-2); color: var(--ps-text-2); font-size: 12px; }
.search-trigger:hover { background: var(--ps-surface-3); }
.search-trigger kbd { margin-left: 10px; padding: 2px 5px; border: 1px solid var(--ps-border); border-radius: 5px; background: var(--ps-surface); color: var(--ps-text-3); font-size: 10px; }
.avatar { display: grid; place-items: center; flex: none; width: 34px; height: 34px; border-radius: 50%; border: 1px solid var(--ps-border); background: var(--ps-brand-soft); color: var(--ps-brand); font-size: 13px; font-weight: 700; }
.avatar:hover { text-decoration: none; border-color: var(--ps-brand); }
.content { min-height: 0; min-width: 0; overflow: auto; scrollbar-gutter: stable; }
.content:focus { outline: none; }
.shell--editor .content { scrollbar-gutter: auto; }
.mobile-toggle, .sidebar-overlay { display: none; }
.skip-link { position: fixed; z-index: 100; top: 8px; left: 8px; padding: 10px; border-radius: var(--ps-radius); background: var(--ps-brand-fill); color: var(--ps-on-brand); transform: translateY(-160%); }
.skip-link:focus { transform: translateY(0); }
.command-search { display: flex; align-items: center; gap: 10px; padding-inline: 12px; border: 1px solid var(--ps-border); background: var(--ps-surface-2); color: var(--ps-brand); border-radius: var(--ps-radius); }
.command-search:focus-within { outline: 2px solid var(--ps-brand); outline-offset: 1px; }
.command-search input { flex: 1; min-width: 0; background: transparent; padding: 12px 0; border: 0; outline: 0; }
.command-results { overflow: auto; max-height: min(340px, 48dvh); padding: 2px; }
.command-item { width: 100%; min-height: 41px; display: flex; align-items: center; gap: 10px; padding: 0 10px; border: 0; border-radius: 7px; background: transparent; text-align: left; }
.command-item--active { background: var(--ps-brand-soft); color: var(--ps-brand); }
.command-item small { max-width: 36%; color: var(--ps-text-3); }
.command-empty { padding: 15px 4px 10px; color: var(--ps-text-2); }
@media (max-width: 900px) {
  .shell, .shell--collapsed { grid-template-columns: minmax(0, 1fr); }
  .sidebar { position: fixed; z-index: 60; inset: 0 auto 0 0; width: min(275px, calc(100vw - 52px)); transform: translateX(-105%); visibility: hidden; transition: transform .22s ease; }
  .shell--drawer .sidebar { visibility: visible; transform: translateX(0); }
  .shell--collapsed .sidebar__brand { justify-content: flex-start; padding-inline: 21px; }
  .shell--collapsed :is(.brand-name, .nav-caption, .nav-item span) { display: block; }
  .shell--collapsed .nav-caption--project { display: flex; }
  .shell--collapsed .nav-item { justify-content: flex-start; padding-inline: 10px; }
  .sidebar__collapse { display: none; }
  .mobile-toggle { display: inline-flex; }
  .sidebar-overlay { display: block; position: fixed; z-index: 55; inset: 0; border: 0; background: var(--ps-overlay); }
}
@media (max-width: 640px) {
  .shell { --ps-header-h: 54px; }
  .topbar { padding-inline: 10px 13px; gap: 6px; }
  .topbar__tools { gap: 5px; }
  .search-trigger { width: var(--ps-h-control); justify-content: center; padding: 0; border-color: transparent; background: transparent; }
  .search-trigger span, .search-trigger kbd, .crumb--parent { display: none; }
}
</style>

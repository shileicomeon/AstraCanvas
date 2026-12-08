<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '@/components/ui/Icon.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import Modal from '@/components/ui/Modal.vue';
import ProjectRenameModal from '@/components/ProjectRenameModal.vue';
import { state, toast } from '@/store/state';
import { projects, pages } from '@/store/project';
import { saveSettings, canWrite } from '@/store/session';
import { extractTitle } from '@/lib/html';
import { droppedPrototypeFiles, importDirectoryPrototype, importZipPrototype } from '@/lib/zipImport';
import { formatDate, timeAgo } from '@/lib/format';
import type { Project, ProjectType } from '@/types';

const router = useRouter();
const route = useRoute();
const keyword = ref('');
const statuses = ['Draft', 'InProgress', 'Review', 'Released', 'Archived'] as const;
const status = computed(() => statuses.find(value => value === route.query.status) ?? 'all');
const sort = computed(() => route.query.sort === 'name' ? 'name' : 'updated');
const filtersActive = computed(() => !!keyword.value.trim() || status.value !== 'all');

function setFilters(updates: { status?: string; sort?: string }) {
  const nextStatus = updates.status ?? status.value;
  const nextSort = updates.sort ?? sort.value;
  void router.replace({ name: 'projects', query: {
    ...route.query, status: nextStatus === 'all' ? undefined : nextStatus, sort: nextSort === 'updated' ? undefined : nextSort
  } });
}

function clearFilters() {
  keyword.value = '';
  setFilters({ status: 'all' });
}
const showCreate = ref(false);
const form = ref<{ name: string; description: string; type: ProjectType }>({ name: '', description: '', type: 'Complex' });
const creating = ref(false);
const createError = ref('');
const deleteTarget = ref<Project | null>(null);
const renameTarget = ref<Project | null>(null);
const deleting = ref(false);
const importing = ref(false);
const importInput = ref<HTMLInputElement | null>(null);
const directoryInput = ref<HTMLInputElement | null>(null);
const showImport = ref(false);
const importProgress = ref('');
const importError = ref('');

const filtered = computed(() =>
  state.projects.filter((p) => {
    const query = keyword.value.trim().toLocaleLowerCase();
    const matchKeyword = [p.name, p.description].some((value) => value.toLocaleLowerCase().includes(query));
    const matchStatus = status.value === 'all' || p.status === status.value;
    return matchKeyword && matchStatus;
  }).sort((a, b) => sort.value === 'name' ? a.name.localeCompare(b.name, 'zh-CN') : b.updatedAt.localeCompare(a.updatedAt))
);

const statusLabel: Record<string, string> = {
  Draft: '草稿', InProgress: '进行中', Review: '评审中', Released: '已发布', Archived: '已归档'
};
const statusTag: Record<string, string> = {
  Draft: 'ps-tag--neutral', InProgress: 'ps-tag', Review: 'ps-tag--warning', Released: 'ps-tag--success', Archived: 'ps-tag--neutral'
};

watch(() => route.query.action, (action) => {
  if (!canWrite() || !['create', 'import', 'import-folder'].includes(String(action))) return;
  if (action === 'create') showCreate.value = true;
  else { showImport.value = true; importError.value = ''; }
  void router.replace({ name: 'projects', query: { ...route.query, action: undefined } });
}, { immediate: true });

async function open(id: string) {
  await saveSettings({ lastProjectId: id });
  router.push('/projects/' + id);
}

async function create() {
  if (creating.value) return;
  const name = form.value.name.trim();
  if (!name) {
    createError.value = '请填写项目名称';
    return;
  }
  creating.value = true;
  createError.value = '';
  try {
    const p = await projects.create({ name, description: form.value.description.trim(), type: form.value.type });
    showCreate.value = false;
    form.value = { name: '', description: '', type: 'Complex' };
    toast('success', '项目已创建');
    await open(p.id);
  } catch {
    createError.value = '创建项目失败，请重试';
  } finally {
    creating.value = false;
  }
}

async function destroy() {
  if (!deleteTarget.value || deleting.value) return;
  deleting.value = true;
  try {
    await projects.destroy(deleteTarget.value.id);
    deleteTarget.value = null;
    toast('success', '项目已删除');
  } catch {
    toast('error', '删除项目失败，请重试');
  } finally {
    deleting.value = false;
  }
}

/* Single HTML files stay independent. Folders and ZIPs become one project with linked pages. */
async function importFiles(files: File[]): Promise<void> {
  if (!canWrite() || importing.value || !files.length) return;
  const directory = files.some(file => file.webkitRelativePath.includes('/'));
  const zips = files.filter((f) => /\.zip$/i.test(f.name));
  const list = files.filter((f) => /\.(html?|htm)$/i.test(f.name) || (f.type || '').includes('html'));
  if (!directory && !list.length && !zips.length) {
    toast('error', '请选择 .html 文件或原型包 .zip');
    return;
  }
  importing.value = true;
  showImport.value = true;
  importError.value = '';
  importProgress.value = '正在读取原型文件…';
  let firstId = '';
  let ok = 0;
  try {
    if (directory) {
      const imported = await importDirectoryPrototype(files, message => { importProgress.value = message; });
      const name = files.find(file => file.webkitRelativePath)?.webkitRelativePath.split('/')[0] || '导入原型';
      firstId = await projects.importPrototype(name, name, imported);
      ok++;
    }
    for (const file of directory ? [] : zips) {
      const out = await importZipPrototype(file, message => { importProgress.value = message; });
      const name = file.name.replace(/\.zip$/i, '') || '原型包';
      const id = await projects.importPrototype(name, file.name, out);
      ok++;
      if (!firstId) firstId = id;
    }
    for (const file of directory ? [] : list) {
      const html = await file.text();
      if (!html.trim()) {
        toast('error', file.name + ' 内容为空，已跳过');
        continue;
      }
      const name = extractTitle(html, file.name.replace(/\.[^.]+$/, '') || '导入项目');
      const project = await projects.create({ name, description: '由 HTML 导入（' + file.name + '）', type: 'Simple' });
      await pages.load(project.id);
      await pages.create({ projectId: project.id, name, html });
      ok++;
      if (!firstId) firstId = project.id;
    }
    if (ok) {
      showImport.value = false;
      toast('success', '已导入 ' + ok + ' 个项目');
      await open(firstId);
    }
  } catch (err) {
    importError.value = err instanceof Error ? err.message : '导入失败';
    toast('error', importError.value);
  } finally {
    importing.value = false;
    if (importInput.value) importInput.value.value = '';
    if (directoryInput.value) directoryInput.value.value = '';
  }
}

function onImportFile(ev: Event) {
  const input = ev.target as HTMLInputElement;
  void importFiles(Array.from(input.files ?? []));
}

const dragging = ref(false);
function onDragOver(event: DragEvent) {
  if (!canWrite() || importing.value || !event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
  dragging.value = true;
}
function onDragLeave(event: DragEvent) {
  if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) dragging.value = false;
}
async function onDrop(ev: DragEvent) {
  dragging.value = false;
  if (!canWrite() || importing.value || !ev.dataTransfer) return;
  try { await importFiles(await droppedPrototypeFiles(ev.dataTransfer)); }
  catch (error) { toast('error', error instanceof Error ? error.message : '无法读取拖入的原型文件夹'); }
}
</script>

<template>
  <div
    class="ps-view projects-view"
    :class="{ 'page--drop': dragging }"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop.prevent="onDrop"
  >
    <header class="ps-view-header">
      <div>
        <h1 class="ps-view-title">所有项目</h1>
        <p class="ps-view-description">{{ filtersActive ? `显示 ${filtered.length} / ${state.projects.length} 个项目` : `${state.projects.length} 个项目` }}</p>
      </div>
      <div class="ps-row ps-gap-8 project-import-actions">
        <button v-if="canWrite()" class="ps-btn ps-btn--tone ps-btn--import" aria-label="导入" :disabled="importing" @click="showImport = true; importError = ''">
          <Icon name="upload" :size="16" />导入<span class="import-formats">HTML / 文件夹 / ZIP</span>
        </button>
        <button v-if="canWrite()" class="ps-btn ps-btn--primary" @click="showCreate = true">
          <Icon name="plus" :size="15" />新建项目
        </button>
        <input ref="importInput" type="file" multiple accept=".html,.htm,.xhtml,.zip,text/html,application/zip" style="display: none" @change="onImportFile" />
        <input ref="directoryInput" type="file" webkitdirectory multiple style="display: none" @change="onImportFile" />
      </div>
    </header>

    <div v-if="state.projects.length" class="toolbar" role="search" aria-label="筛选项目">
      <label class="search">
        <Icon name="search" :size="14" class="ps-dim" />
        <input v-model="keyword" class="search__input" type="search" aria-label="搜索项目名称或描述" placeholder="搜索名称或描述" />
      </label>
      <select :value="status" class="ps-select" aria-label="项目状态" @change="setFilters({ status: ($event.target as HTMLSelectElement).value })">
        <option value="all">全部状态</option>
        <option value="Draft">草稿</option>
        <option value="InProgress">进行中</option>
        <option value="Review">评审中</option>
        <option value="Released">已发布</option>
        <option value="Archived">已归档</option>
      </select>
      <select :value="sort" class="ps-select" aria-label="项目排序" @change="setFilters({ sort: ($event.target as HTMLSelectElement).value })">
        <option value="updated">最近更新</option>
        <option value="name">按名称</option>
      </select>
      <button v-if="filtersActive" class="ps-btn ps-btn--ghost" @click="clearFilters">清除筛选</button>
    </div>

    <button v-if="canWrite() && (dragging || route.query.action === 'import')" class="import-target" :disabled="importing" @click="showImport = true; importError = ''">
      <Icon name="upload" :size="19" />{{ dragging ? '松开以导入原型' : '选择 HTML、ZIP 或原型文件夹' }}
    </button>
    <div v-if="!filtered.length" class="project-empty">
      <EmptyState icon="folder" :title="state.projects.length ? '没有匹配的项目' : '还没有项目'">
        <p v-if="!state.projects.length && canWrite()">新建一个项目，或导入 HTML、ZIP、完整原型文件夹。</p>
        <button v-if="state.projects.length" class="ps-btn" @click="clearFilters">清除筛选</button>
      </EmptyState>
    </div>

    <section v-else class="project-catalog" aria-label="项目列表">
      <div class="results-head" aria-hidden="true"><span>项目名称</span><span>状态</span><span>最近更新</span><span /></div>
      <ul class="project-list">
        <li v-for="p in filtered" :key="p.id" class="project-row">
          <RouterLink :to="{ name: 'workbench', params: { projectId: p.id } }" class="project-link" :aria-label="'打开项目 ' + p.name">
            <span class="ps-icon-tile"><Icon :name="p.type === 'Template' ? 'layers' : 'folder'" :size="19" /></span>
            <span class="project-info"><strong class="ps-truncate">{{ p.name }}</strong><small v-if="p.description" class="ps-truncate">{{ p.description }}</small></span>
            <span class="ps-tag" :class="statusTag[p.status]">{{ statusLabel[p.status] }}</span>
            <time :datetime="p.updatedAt" :title="formatDate(p.updatedAt)">{{ timeAgo(p.updatedAt) }}</time>
          </RouterLink>
          <div class="project-actions">
            <button v-if="canWrite()" class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm"
              :title="'重命名项目 ' + p.name" :aria-label="'重命名项目 ' + p.name" @click="renameTarget = p">
              <Icon name="type" :size="15" />
            </button>
            <RouterLink :to="{ name: 'editor', params: { projectId: p.id } }" class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm"
              :title="'编辑原型 ' + p.name" :aria-label="'编辑原型 ' + p.name">
              <Icon name="edit" :size="15" />
            </RouterLink>
            <button v-if="canWrite()" class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm row-delete"
              :title="'删除项目 ' + p.name" :aria-label="'删除项目 ' + p.name" @click="deleteTarget = p">
              <Icon name="trash" :size="15" />
            </button>
          </div>
        </li>
      </ul>
    </section>

    <ProjectRenameModal v-if="renameTarget" :project="renameTarget" @close="renameTarget = null" />
    <Modal v-if="showImport" title="导入原型" subtitle="多页面原型请选择完整文件夹或 ZIP，包含其中的 CSS、JS 和图片" @close="!importing && (showImport = false)">
      <div class="import-choices">
        <button class="import-choice" :disabled="importing" @click="directoryInput?.click()">
          <Icon name="folder" :size="22" /><span><strong>选择原型文件夹</strong><small>整个文件夹导入为一个项目，保留页面跳转和交互</small></span><Icon name="chevronRight" :size="16" />
        </button>
        <button class="import-choice" :disabled="importing" @click="importInput?.click()">
          <Icon name="upload" :size="22" /><span><strong>选择 HTML 或 ZIP</strong><small>支持单文件页面，或包含资源目录的原型压缩包</small></span><Icon name="chevronRight" :size="16" />
        </button>
      </div>
      <p v-if="importing" class="import-progress" role="status" aria-live="polite">{{ importProgress }}</p>
      <p v-if="importError" class="field-error" role="alert">{{ importError }}</p>
      <p class="ps-muted" style="font-size: 12px">也可以将原型文件夹或 ZIP 直接拖到项目列表。</p>
    </Modal>
    <Modal v-if="showCreate" title="新建项目" @close="!creating && (showCreate = false)">
      <div class="ps-field">
        <label class="ps-label" for="project-name">项目名称</label>
        <input id="project-name" v-model="form.name" class="ps-input" :aria-invalid="!!createError" :aria-describedby="createError ? 'project-create-error' : undefined" placeholder="例如：物流管理系统" @keydown.enter="create" @input="createError = ''" />
        <p v-if="createError" id="project-create-error" class="field-error" role="alert">{{ createError }}</p>
      </div>
      <div class="ps-field">
        <label class="ps-label" for="project-description">项目描述</label>
        <textarea id="project-description" v-model="form.description" class="ps-textarea" rows="3" />
      </div>
      <div class="ps-field">
        <label class="ps-label" for="project-type">项目类型</label>
        <select id="project-type" v-model="form.type" class="ps-select">
          <option value="Complex">复杂项目</option>
          <option value="Simple">简单项目</option>
          <option value="Template">模板项目</option>
        </select>
      </div>
      <template #footer>
        <button class="ps-btn" :disabled="creating" @click="showCreate = false">取消</button>
        <button class="ps-btn ps-btn--primary" :disabled="creating" @click="create">{{ creating ? '创建中…' : '创建' }}</button>
      </template>
    </Modal>
    <Modal v-if="deleteTarget" title="删除项目" @close="!deleting && (deleteTarget = null)">
      <p>确定删除「{{ deleteTarget.name }}」？项目中的页面、版本和评论也将删除。</p>
      <template #footer>
        <button class="ps-btn" :disabled="deleting" @click="deleteTarget = null">取消</button>
        <button class="ps-btn ps-btn--danger" :disabled="deleting" @click="destroy">{{ deleting ? '删除中…' : '删除项目' }}</button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.project-import-actions { flex-wrap: wrap; }
.import-formats { font-size: 12px; font-weight: 400; opacity: .8; margin-left: 3px; }
.projects-view { min-height: 100%; }
.import-choices { display: grid; gap: 10px; }
.import-choice { display: flex; align-items: center; gap: 14px; width: 100%; padding: 17px 14px; text-align: left; color: var(--ps-text); border: 1px solid var(--ps-border); border-radius: var(--ps-radius-lg); background: var(--ps-surface); cursor: pointer; }
.import-choice:hover:not(:disabled) { border-color: var(--ps-brand); background: var(--ps-brand-soft); }
.import-choice:disabled { opacity: .55; cursor: wait; }
.import-choice > svg:first-child { color: var(--ps-brand); flex: none; }
.import-choice > span { display: grid; gap: 4px; flex: 1; }
.import-choice strong { font-size: 14px; font-weight: 600; }
.import-choice small { font-size: 12px; color: var(--ps-text-3); line-height: 1.6; }
.import-progress { margin: 0; color: var(--ps-brand); font-size: 13px; }
.toolbar { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 13px; }
.toolbar .ps-select { width: 132px; }
.search { display: flex; align-items: center; gap: 9px; flex: 1; min-width: min(100%, 230px); padding-inline: 11px; border: 1px solid var(--ps-border); border-radius: var(--ps-radius); background: var(--ps-surface); color: var(--ps-text-3); }
.search:focus-within { outline: 2px solid var(--ps-brand); outline-offset: 1px; }
.search input { width: 100%; height: 36px; border: 0; outline: 0; background: transparent; color: var(--ps-text); }
.import-target { width: 100%; display: flex; align-items: center; justify-content: center; gap: 10px; padding: 18px; margin-bottom: 18px; border: 1px dashed var(--ps-brand); border-radius: 8px; background: var(--ps-brand-soft); color: var(--ps-brand); }
.project-catalog, .project-empty { border: 1px solid var(--ps-border); border-radius: var(--ps-radius-lg); background: var(--ps-surface); box-shadow: var(--ps-shadow-xs); }
.project-empty { padding-block: 18px; }
.results-head, .project-row, .project-link { display: grid; align-items: center; gap: 12px; }
.results-head { grid-template-columns: minmax(0, 1fr) 100px 100px 102px; padding: 9px 13px; border-bottom: 1px solid var(--ps-border); border-radius: var(--ps-radius-lg) var(--ps-radius-lg) 0 0; background: var(--ps-surface-2); color: var(--ps-text-3); font-size: 12px; }
.project-list { list-style: none; margin: 0; padding: 0; }
.project-row { grid-template-columns: minmax(0, 1fr) 102px; padding: 7px 13px; min-height: 66px; border-bottom: 1px solid var(--ps-border); }
.project-row:last-child { border-bottom: 0; border-radius: 0 0 var(--ps-radius-lg) var(--ps-radius-lg); }
.project-row:focus-within, .project-row:hover { background: var(--ps-surface-2); }
.project-actions { display: flex; gap: 3px; }
.project-link { color: var(--ps-text); grid-template-columns: 38px minmax(0, 1fr) 100px 100px; min-width: 0; }
.project-link:hover { text-decoration: none; }
.project-link .ps-tag { justify-self: start; }
.project-info { display: grid; min-width: 0; }
.project-info small, time { font-size: 12px; color: var(--ps-text-3); white-space: nowrap; }
.row-delete:hover { color: var(--ps-danger); background: var(--ps-danger-soft); }
.field-error { color: var(--ps-danger); font-size: 12px; }
@media (max-width: 620px) {
  .results-head { grid-template-columns: minmax(0, 1fr) 65px 102px; }
  .results-head span:nth-child(3), .project-link time { display: none; }
  .project-link { grid-template-columns: 34px minmax(0, 1fr) 65px; gap: 8px; }
  .project-link .ps-icon-tile { width: 34px; height: 34px; }
}
@media (max-width: 425px) {
  .search { flex-basis: 100%; }
  .results-head, .project-row { padding-inline: 7px; gap: 5px; }
  .project-link { grid-template-columns: 30px minmax(0, 1fr) 65px; gap: 5px; }
  .project-link .ps-icon-tile { width: 30px; height: 30px; }
}
</style>

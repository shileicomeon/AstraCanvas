<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import Icon from '@/components/ui/Icon.vue';
import Modal from '@/components/ui/Modal.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import { state, toast } from '@/store/state';
import { knowledge, type KnowledgeHit } from '@/store/knowledge';
import { saveSettings } from '@/store/session';
import { timeAgo } from '@/lib/format';
import type { KnowledgeDoc } from '@/types';

const scope = ref<'project' | 'all'>('project');
const keyword = ref('');
const showEdit = ref(false);
const editing = ref<KnowledgeDoc | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const testQuery = ref('');
const testHits = ref<KnowledgeHit[]>([]);

const form = ref({ title: '', url: '', content: '', source: 'paste' as KnowledgeDoc['source'], tags: '', scope: 'project' as 'project' | 'global' });

const projectId = computed(() => state.settings.lastProjectId ?? null);
const projectName = computed(() => state.projects.find((p) => p.id === projectId.value)?.name ?? '未选择项目');

const docs = computed(() => {
  const list = scope.value === 'all' ? knowledge.all(null) : knowledge.all(projectId.value);
  const kw = keyword.value.trim().toLowerCase();
  if (!kw) return list;
  return list.filter((d) => d.title.toLowerCase().includes(kw) || d.content.toLowerCase().includes(kw));
});

const totalChars = computed(() => docs.value.reduce((s, d) => s + d.chars, 0));

onMounted(async () => {
  await knowledge.load();
});

function openCreate() {
  editing.value = null;
  form.value = { title: '', url: '', content: '', source: 'paste', tags: '', scope: projectId.value ? 'project' : 'global' };
  showEdit.value = true;
}

function openEdit(doc: KnowledgeDoc) {
  editing.value = doc;
  form.value = { title: doc.title, url: doc.url ?? '', content: doc.content, source: doc.source, tags: doc.tags.join(', '), scope: doc.projectId ? 'project' : 'global' };
  showEdit.value = true;
}

async function save() {
  const content = form.value.content.trim();
  if (!content) return toast('error', '内容不能为空');
  const tags = form.value.tags.split(/[,，]/).map((t) => t.trim()).filter(Boolean);
  const title = form.value.title.trim() || content.slice(0, 24);
  if (editing.value) {
    await knowledge.update(editing.value.id, { title, content, tags });
    toast('success', '已更新');
  } else {
    await knowledge.create({ projectId: form.value.scope === 'global' ? null : projectId.value, title, content, source: form.value.source, url: form.value.url || null, tags });
    toast('success', '已加入知识库');
  }
  showEdit.value = false;
}

async function fetchUrl() {
  const url = form.value.url.trim();
  if (!url) return toast('error', '请填写 URL');
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    const cleaned = text
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    form.value.content = cleaned.slice(0, 200000);
    if (!form.value.title) form.value.title = url.replace(/^https?:\/\//, '').slice(0, 40);
    toast('success', '已抓取 ' + cleaned.length + ' 字符');
  } catch (err) {
    toast('error', '抓取失败（多为跨域限制），请手动粘贴内容：' + (err instanceof Error ? err.message : ''));
  }
}

async function importFiles(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = '';
  if (!files.length) return;
  let count = 0;
  for (const file of files) {
    const text = await file.text();
    if (!text.trim()) continue;
    await knowledge.create({
      projectId: projectId.value,
      title: file.name.replace(/\.[^.]+$/, ''),
      content: text,
      source: 'file',
      tags: [file.name.split('.').pop() ?? '']
    });
    count++;
  }
  toast('success', '已导入 ' + count + ' 份文档');
}

async function destroy(doc: KnowledgeDoc) {
  if (!window.confirm('删除文档「' + doc.title + '」？')) return;
  await knowledge.destroy(doc.id);
  toast('success', '已删除');
}

function runTest() {
  if (!testQuery.value.trim()) {
    testHits.value = [];
    return;
  }
  testHits.value = knowledge.search(testQuery.value, scope.value === 'all' ? null : projectId.value, 5);
}

async function switchScope(next: 'project' | 'all') {
  scope.value = next;
  if (next === 'project' && !projectId.value && state.projects[0]) {
    await saveSettings({ lastProjectId: state.projects[0].id });
  }
}
</script>

<template>
  <div class="kb ps-view">
    <header class="ps-view-header">
      <div>
        <h1 class="ps-view-title">外部知识库</h1>
        <p class="ps-view-description">
          {{ scope === 'all' ? '全部文档' : projectName }} · {{ docs.length }} 份 · {{ totalChars.toLocaleString() }} 字符
          <span class="ps-dim">· AI 用 knowledge.search 按关键词检索片段，不整篇塞进上下文</span>
        </p>
      </div>
      <div class="ps-row ps-gap-8">
        <button class="ps-btn ps-btn--sm" @click="fileInput?.click()"><Icon name="upload" :size="13" />导入文件</button>
        <button class="ps-btn ps-btn--primary ps-btn--sm" @click="openCreate"><Icon name="plus" :size="14" />新建文档</button>
        <input ref="fileInput" type="file" multiple accept=".txt,.md,.html,.htm,.json,.csv,.log" style="display: none" @change="importFiles" />
      </div>
    </header>

    <div class="kb__bar">
      <div class="kb__scope">
        <button class="scope" :class="{ 'scope--active': scope === 'project' }" @click="switchScope('project')">当前项目</button>
        <button class="scope" :class="{ 'scope--active': scope === 'all' }" @click="switchScope('all')">全部</button>
      </div>
      <div class="search">
        <Icon name="search" :size="14" class="ps-dim" />
        <input v-model="keyword" class="search__input" placeholder="按标题 / 内容筛选" />
      </div>
      <div class="ps-grow" />
      <div class="test">
        <input v-model="testQuery" class="search__input" placeholder="检索测试：输入关键词" @keyup.enter="runTest" />
        <button class="ps-btn ps-btn--ghost ps-btn--sm" @click="runTest">测试</button>
      </div>
    </div>

    <div v-if="testHits.length" class="ps-card hits">
      <div class="hits__title">检索命中 {{ testHits.length }} 段（AI 看到的就是这些片段）</div>
      <div v-for="h in testHits" :key="h.docId + h.score" class="hit">
        <div class="ps-row ps-gap-6">
          <span class="ps-tag ps-tag--ai">{{ h.source }}</span>
          <strong class="hit__title">{{ h.title }}</strong>
          <span class="ps-dim" style="font-size: 11px">score {{ h.score }}</span>
        </div>
        <p class="hit__chunk">{{ h.chunk.slice(0, 400) }}</p>
      </div>
    </div>

    <EmptyState v-if="!docs.length" icon="layers" title="知识库还是空的" description="粘贴 PRD、导入接口文档或抓取 URL，AI 修改页面时会检索这里的结论。" />

    <div v-else class="kb__grid">
      <article v-for="d in docs" :key="d.id" class="doc">
        <div class="doc__head">
          <div class="ps-row ps-gap-6" style="min-width: 0">
            <Icon name="file" :size="13" class="ps-dim" />
            <strong class="doc__title ps-truncate">{{ d.title }}</strong>
          </div>
          <div class="ps-row ps-gap-4">
            <button class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" title="编辑" @click="openEdit(d)"><Icon name="edit" :size="13" /></button>
            <button class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" title="删除" @click="destroy(d)"><Icon name="trash" :size="13" /></button>
          </div>
        </div>
        <p class="doc__preview">{{ d.content.slice(0, 180) }}</p>
        <div class="doc__meta">
          <span class="ps-tag ps-tag--neutral">{{ d.source }}</span>
          <span v-if="!d.projectId" class="ps-tag ps-tag--ai">全局</span>
          <span>{{ d.chars.toLocaleString() }} 字符</span>
          <span>·</span>
          <span>{{ timeAgo(d.updatedAt) }}</span>
        </div>
      </article>
    </div>

    <Modal v-if="showEdit" :title="editing ? '编辑文档' : '新建文档'" subtitle="长文档会自动切片，AI 按关键词命中片段" @close="showEdit = false">
      <div class="ps-col ps-gap-10">
        <label class="ps-col ps-gap-4">
          <span class="fld">标题</span>
          <input v-model="form.title" class="ps-input" placeholder="例如：土方运输结算规则 v2" />
        </label>
        <div class="ps-row ps-gap-8">
          <label class="ps-col ps-gap-4" style="flex: 1">
            <span class="fld">来源</span>
            <select v-model="form.scope" class="ps-select">
              <option value="project">只用于本项目</option>
              <option value="global">全局（所有项目可用）</option>
            </select>
            <select v-model="form.source" class="ps-select">
              <option value="paste">粘贴</option>
              <option value="file">文件</option>
              <option value="url">URL</option>
            </select>
          </label>
          <label v-if="form.source === 'url'" class="ps-col ps-gap-4" style="flex: 2">
            <span class="fld">链接</span>
            <div class="ps-row ps-gap-6">
              <input v-model="form.url" class="ps-input" placeholder="https://..." />
              <button class="ps-btn ps-btn--sm" @click="fetchUrl">抓取</button>
            </div>
          </label>
        </div>
        <label class="ps-col ps-gap-4">
          <span class="fld">标签（逗号分隔）</span>
          <input v-model="form.tags" class="ps-input" placeholder="结算, 规则" />
        </label>
        <label class="ps-col ps-gap-4">
          <span class="fld">内容</span>
          <textarea v-model="form.content" class="ps-textarea" rows="12" placeholder="粘贴 PRD / 接口说明 / 业务规则…" />
        </label>
      </div>
      <template #footer>
        <button class="ps-btn" @click="showEdit = false">取消</button>
        <button class="ps-btn ps-btn--primary" @click="save">保存</button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.kb__bar { display: flex; align-items: center; gap: 10px; margin-bottom: 14px; flex-wrap: wrap; }
.kb__scope { display: flex; gap: 2px; padding: 2px; background: var(--ps-surface-3); border-radius: 7px; }
.scope { border: 0; background: transparent; font-size: 11.5px; color: var(--ps-text-2); padding: 4px 10px; border-radius: 5px; }
.scope--active { background: var(--ps-surface); color: var(--ps-text); font-weight: 550; box-shadow: 0 1px 3px rgba(0,0,0,.08); }
.search { display: flex; align-items: center; gap: 6px; background: var(--ps-surface); border: 1px solid var(--ps-border); border-radius: 8px; padding: 0 9px; height: 30px; min-width: 220px; }
.search__input { border: 0; outline: 0; background: transparent; font-size: 12.5px; width: 100%; color: var(--ps-text); }
.test { display: flex; align-items: center; gap: 6px; }
.test .search__input { border: 1px solid var(--ps-border); border-radius: 8px; height: 30px; padding: 0 9px; background: var(--ps-surface); }
.hits { padding: 12px 14px; margin-bottom: 14px; }
.hits__title { font-size: 11.5px; color: var(--ps-text-2); margin-bottom: 8px; }
.hit { padding: 8px 0; border-top: 1px solid var(--ps-border); }
.hit__title { font-size: 12.5px; }
.hit__chunk { font-size: 12px; color: var(--ps-text-2); margin-top: 4px; line-height: 1.6; }
.kb__grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr)); gap: 12px; }
.doc { background: var(--ps-surface); border: 1px solid var(--ps-border); border-radius: 10px; padding: 12px 13px; display: flex; flex-direction: column; gap: 8px; }
.doc__head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.doc__title { font-size: 13px; }
.doc__preview { font-size: 12px; color: var(--ps-text-2); line-height: 1.6; height: 58px; overflow: hidden; }
.doc__meta { display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--ps-text-3); }
.fld { font-size: 11.5px; color: var(--ps-text-2); }
</style>

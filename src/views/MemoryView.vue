<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import Icon from '@/components/ui/Icon.vue';
import Modal from '@/components/ui/Modal.vue';
import { state, toast } from '@/store/state';
import { memories } from '@/store/memory';
import { pages } from '@/store/project';
import { MEMORY_LAYER_LABEL } from '@/types';
import type { MemoryLayer } from '@/types';
import { timeAgo } from '@/lib/format';

const props = defineProps<{ projectId: string }>();

const layer = ref<'all' | MemoryLayer>('all');
const status = ref<'all' | 'Candidate' | 'Confirmed' | 'Archived'>('all');
const keyword = ref('');
const showCreate = ref(false);
const form = ref({ layer: 'Project' as MemoryLayer, type: '业务规则', content: '', pageId: '' });
const editingId = ref<string | null>(null);
const editingContent = ref('');
const editingPageId = ref('');

const projectPages = computed(() => state.pages.filter(page => page.projectId === props.projectId));
const layers: MemoryLayer[] = ['Project', 'Module', 'Page', 'Version', 'Decision'];

const list = computed(() =>
  memories.forProject(props.projectId).filter((m) => {
    const matchLayer = layer.value === 'all' || m.layer === layer.value;
    const matchStatus = status.value === 'all' || m.status === status.value;
    const matchKeyword = !keyword.value || m.content.toLowerCase().includes(keyword.value.toLowerCase());
    return matchLayer && matchStatus && matchKeyword;
  })
);

const counts = computed(() => {
  const all = memories.forProject(props.projectId);
  return {
    candidate: all.filter((m) => m.status === 'Candidate').length,
    confirmed: all.filter((m) => m.status === 'Confirmed').length,
    archived: all.filter((m) => m.status === 'Archived').length
  };
});

onMounted(() => pages.load(props.projectId));

async function create() {
  const content = form.value.content.trim();
  if (!content) return toast('error', '请填写规则内容');
  if (form.value.layer === 'Page' && !form.value.pageId) return toast('error', '请选择规则适用的页面');
  await memories.create({
    projectId: props.projectId,
    layer: form.value.layer,
    type: form.value.type,
    pageId: form.value.layer === 'Page' ? form.value.pageId : null,
    content,
    status: 'Confirmed',
    source: 'manual'
  });
  showCreate.value = false;
  form.value = { layer: 'Project', type: '业务规则', content: '', pageId: '' };
  toast('success', '规则已添加');
}

async function confirm(id: string) {
  await memories.confirm(id);
  toast('success', '已确认');
}

async function archive(id: string) {
  await memories.archive(id);
}

async function destroy(id: string) {
  if (!window.confirm('删除这条规则？')) return;
  await memories.destroy(id);
}

function startEdit(id: string, content: string, pageId: string | null) {
  editingId.value = id;
  editingContent.value = content;
  editingPageId.value = projectPages.value.some(page => page.id === pageId) ? pageId! : '';
}

async function saveEdit() {
  if (!editingId.value || !editingContent.value.trim()) return;
  const rule = list.value.find(memory => memory.id === editingId.value);
  if (rule?.layer === 'Page' && !editingPageId.value) return toast('error', '请选择规则适用的页面');
  await memories.update(editingId.value, editingContent.value.trim(),
    rule?.layer === 'Page' ? editingPageId.value : undefined);
  editingId.value = null;
  toast('success', '已更新');
}

const statusTone: Record<string, string> = {
  Candidate: 'ps-tag--warning',
  Confirmed: 'ps-tag--success',
  Archived: 'ps-tag--neutral',
  Superseded: 'ps-tag--neutral'
};
const statusLabel: Record<string, string> = {
  Candidate: '待确认',
  Confirmed: '已生效',
  Archived: '已归档',
  Superseded: '已取代'
};
</script>

<template>
  <div class="mem ps-view">
    <header class="ps-view-header">
      <div>
        <h1 class="ps-view-title">项目规则</h1>
        <p class="ps-view-description">记录长期有效的产品约定。确认后，AI 会在适用的项目或页面中读取。</p>
      </div>
      <button class="ps-btn ps-btn--primary ps-btn--sm" @click="showCreate = true">
        <Icon name="plus" :size="13" />添加规则
      </button>
    </header>

    <div class="mem__stats">
      <button v-if="counts.candidate" class="mstat" :class="{ 'mstat--active': status === 'Candidate' }" @click="status = status === 'Candidate' ? 'all' : 'Candidate'">
        <span class="mstat__label">待确认</span>
        <span class="mstat__value mstat__value--warn">{{ counts.candidate }}</span>
      </button>
      <button class="mstat" :class="{ 'mstat--active': status === 'Confirmed' }" @click="status = status === 'Confirmed' ? 'all' : 'Confirmed'">
        <span class="mstat__label">已生效</span>
        <span class="mstat__value mstat__value--ok">{{ counts.confirmed }}</span>
      </button>
      <button class="mstat" :class="{ 'mstat--active': status === 'Archived' }" @click="status = status === 'Archived' ? 'all' : 'Archived'">
        <span class="mstat__label">已归档</span>
        <span class="mstat__value">{{ counts.archived }}</span>
      </button>
    </div>

    <div class="mem__toolbar">
      <div class="layers">
        <button class="layer" :class="{ 'layer--active': layer === 'all' }" @click="layer = 'all'">全部</button>
        <button v-for="l in layers" :key="l" class="layer" :class="{ 'layer--active': layer === l }" @click="layer = l">
          {{ MEMORY_LAYER_LABEL[l] }}
        </button>
      </div>
      <div class="search">
        <Icon name="search" :size="13" class="ps-dim" />
        <input v-model="keyword" placeholder="搜索规则内容" />
      </div>
    </div>

    <div v-if="!list.length" class="ps-empty">
      <Icon name="brain" :size="26" style="opacity: 0.4" />
      <div>暂无规则</div>
      <div style="font-size: 12px">可手动添加规则，或确认 AI 在你要求记住时提交的规则。</div>
    </div>

    <div v-else class="mem__list">
      <article v-for="m in list" :key="m.id" class="card">
        <div class="card__head">
          <span class="ps-tag ps-tag--ai">{{ MEMORY_LAYER_LABEL[m.layer] }}</span>
          <span class="ps-tag ps-tag--neutral">{{ m.type }}</span>
          <span class="ps-tag" :class="statusTone[m.status]">{{ statusLabel[m.status] }}</span>
          <span class="ps-grow" />
          <span class="ps-dim" style="font-size: 10.5px">{{ timeAgo(m.updatedAt) }}</span>
        </div>

        <template v-if="editingId === m.id">
          <label v-if="m.layer === 'Page'" class="ps-field ps-label">适用页面
            <select v-model="editingPageId" class="ps-select">
              <option value="">请选择页面</option>
              <option v-for="page in projectPages" :key="page.id" :value="page.id">{{ page.name }}</option>
            </select>
          </label>
          <textarea v-model="editingContent" class="ps-textarea" maxlength="1200" rows="3" />
          <div class="ps-row ps-gap-6" style="margin-top: 7px">
            <button class="ps-btn ps-btn--primary ps-btn--sm" @click="saveEdit">保存</button>
            <button class="ps-btn ps-btn--sm" @click="editingId = null">取消</button>
          </div>
        </template>
        <template v-else>
          <p class="card__content">{{ m.content }}</p>
          <div class="card__actions">
            <button v-if="m.status === 'Candidate'" class="ps-btn ps-btn--ghost ps-btn--sm" @click="confirm(m.id)">
              <Icon name="check" :size="12" />确认
            </button>
            <button class="ps-btn ps-btn--ghost ps-btn--sm" @click="startEdit(m.id, m.content, m.pageId)">
              <Icon name="edit" :size="12" />编辑
            </button>
            <button v-if="m.status !== 'Archived'" class="ps-btn ps-btn--ghost ps-btn--sm" @click="archive(m.id)">
              <Icon name="download" :size="12" />归档
            </button>
            <button class="ps-btn ps-btn--ghost ps-btn--sm" @click="destroy(m.id)">
              <Icon name="trash" :size="12" />
            </button>
            <span class="ps-grow" />
            <span v-if="m.pageId || m.layer === 'Page'" class="ps-dim" style="font-size: 10.5px">
              {{ state.pages.find((p) => p.id === m.pageId)?.name ?? '待绑定适用页面' }}
            </span>
          </div>
        </template>
      </article>
    </div>

    <Modal v-if="showCreate" title="添加项目规则" subtitle="手动添加的规则保存后生效" @close="showCreate = false">
      <div class="ps-field">
        <label class="ps-label">层级</label>
        <select v-model="form.layer" class="ps-select">
          <option v-for="l in layers" :key="l" :value="l">{{ MEMORY_LAYER_LABEL[l] }}</option>
        </select>
      </div>
      <label v-if="form.layer === 'Page'" class="ps-field ps-label">适用页面
        <select v-model="form.pageId" class="ps-select">
          <option value="">请选择页面</option>
          <option v-for="page in projectPages" :key="page.id" :value="page.id">{{ page.name }}</option>
        </select>
      </label>
      <div class="ps-field">
        <label class="ps-label">类型</label>
        <input v-model="form.type" class="ps-input" placeholder="例如：业务规则 / 交互约定 / 决策" />
      </div>
      <div class="ps-field">
        <label class="ps-label">内容</label>
        <textarea v-model="form.content" class="ps-textarea" maxlength="1200" rows="4" placeholder="用一句完整的话描述这条记忆，AI 会把它作为约束" />
      </div>
      <template #footer>
        <button class="ps-btn" @click="showCreate = false">取消</button>
        <button class="ps-btn ps-btn--primary" @click="create">添加</button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>

.mem__stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-bottom: 14px; }
.mstat {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 11px 14px;
  border: 1px solid var(--ps-border);
  border-radius: var(--ps-radius-lg);
  background: var(--ps-surface);
  text-align: left;
}
.mstat:hover { border-color: var(--ps-border-strong); }
.mstat--active { border-color: var(--ps-brand); background: var(--ps-brand-soft); }
.mstat__label { font-size: 11.5px; color: var(--ps-text-2); }
.mstat__value { font-size: 20px; font-weight: 600; }
.mstat__value--warn { color: var(--ps-warning); }
.mstat__value--ok { color: var(--ps-success); }

.mem__toolbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px; flex-wrap: wrap; }
.layers { display: flex; gap: 2px; flex-wrap: wrap; }
.layer { height: 25px; padding: 0 9px; border: 0; border-radius: 5px; background: transparent; font-size: 11.5px; color: var(--ps-text-2); }
.layer:hover { background: var(--ps-surface-3); }
.layer--active { background: var(--ps-brand-soft); color: var(--ps-brand); font-weight: 550; }
.search { display: flex; align-items: center; gap: 6px; height: 30px; padding: 0 9px; border: 1px solid var(--ps-border); border-radius: var(--ps-radius); background: var(--ps-surface); }
.search input { border: 0; outline: none; background: transparent; font-size: 12.5px; width: 160px; }

.mem__list { display: flex; flex-direction: column; gap: 8px; }
.card { padding: 11px 13px; border: 1px solid var(--ps-border); border-radius: var(--ps-radius-lg); background: var(--ps-surface); }
.card:hover { border-color: var(--ps-border-strong); }
.card__head { display: flex; align-items: center; gap: 6px; }
.card__content { font-size: 13px; line-height: 1.65; margin-top: 7px; }
.card__actions { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; margin-top: 8px; }
</style>

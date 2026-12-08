<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '@/components/ui/Icon.vue';
import Modal from '@/components/ui/Modal.vue';
import { state, toast } from '@/store/state';
import { providers } from '@/store/provider';
import { canConnect, listModels, localProxyAvailable, localProxyRoute, testModelCapabilities } from '@/ai/client';
import { saveSettings } from '@/store/session';
import { exportBackup, downloadBackup, importBackup, resetAll } from '@/store/backup';
import { deleteDatabase } from '@/db';
import type { AiProvider, WorkspaceAccent } from '@/types';

const route = useRoute();
const router = useRouter();
const tabs = ['general', 'ai', 'members', 'data'] as const;
const tab = computed(() => tabs.find((item) => item === route.query.tab) ?? 'general');

const showProvider = ref(false);
const editingId = ref<string | null>(null);
const testing = ref(false);
const testResult = ref<string | null>(null);
const checks = ref<Awaited<ReturnType<typeof testModelCapabilities>>>([]);
const savedCapabilities = ref<AiProvider['capabilities']>();
const fetchingModels = ref(false);
const availableModels = ref<string[]>([]);
const modelsError = ref<string | null>(null);

const form = ref({
  name: '',
  kind: 'openai' as AiProvider['kind'],
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  apiKey: '',
  isDefault: true
});
const localRoute = computed(() => localProxyRoute(form.value));
const proxyReady = ref(false);
const localProxy = computed(() => !!localRoute.value && proxyReady.value);
watch(localRoute, async (route) => {
  proxyReady.value = route ? await localProxyAvailable() : false;
}, { immediate: true });
watch(() => [form.value.kind, form.value.baseUrl, form.value.apiKey, form.value.model], () => { checks.value = []; savedCapabilities.value = undefined; testResult.value = null; }, { flush: 'sync' });

const PROVIDER_PRESETS: Array<{ label: string; kind: AiProvider['kind']; baseUrl: string; model: string }> = [
  { label: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { label: 'Anthropic', kind: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-5' },
  { label: 'DeepSeek', kind: 'openai-compatible', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { label: '通义千问', kind: 'openai-compatible', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { label: '智谱 GLM', kind: 'openai-compatible', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-plus' },
  { label: '本机网关 · 7863', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:7863/v1', model: '' },
  { label: '本地 Ollama', kind: 'openai-compatible', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:14b' }
];

/** members 只存 userId，展示时关联 users 表 */
const members = computed(() =>
  state.members
    .filter((m) => m.workspaceId === state.activeWorkspaceId)
    .map((m) => {
      const user = state.users.find((u) => u.id === m.userId);
      return { id: m.id, name: user?.name ?? '未知成员', email: user?.email ?? '—', role: m.role };
    })
);

onMounted(async () => {
  await providers.load();
});

function openCreate() {
  editingId.value = null;
  form.value = { name: '', kind: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', apiKey: '', isDefault: true };
  testResult.value = null;
  showProvider.value = true;
}

function openEdit(p: AiProvider) {
  editingId.value = p.id;
  form.value = { name: p.name, kind: p.kind, baseUrl: p.baseUrl, model: p.model, apiKey: p.apiKey, isDefault: p.isDefault };
  savedCapabilities.value = p.capabilities;
  testResult.value = null;
  showProvider.value = true;
}

function applyPreset(preset: (typeof PROVIDER_PRESETS)[number]) {
  form.value.name = preset.label;
  form.value.kind = preset.kind;
  form.value.baseUrl = preset.baseUrl;
  form.value.model = preset.model;
  availableModels.value = [];
  modelsError.value = null;
}

async function fetchModels() {
  if (!canConnect(form.value)) {
    toast('error', '请先填写 Base URL 和服务要求的 API Key');
    return;
  }
  fetchingModels.value = true;
  modelsError.value = null;
  availableModels.value = [];
  try {
    const list = await listModels(form.value, AbortSignal.timeout(15_000));
    availableModels.value = list;
    if (!list.length) modelsError.value = '该 Provider 未返回任何模型';
  } catch (err) {
    modelsError.value = err instanceof Error ? err.message : '获取失败';
  } finally {
    fetchingModels.value = false;
  }
}

function pickModel(m: string) {
  form.value.model = m;
}

async function save() {
  if (!form.value.name.trim() || !canConnect(form.value, true)) {
    toast('error', '请填写名称、接口地址和模型 ID，并按服务要求填写 API Key');
    return;
  }
  if (editingId.value) {
    await providers.update(editingId.value, { ...form.value, capabilities: savedCapabilities.value });
  } else {
    await providers.create({ ...form.value, capabilities: savedCapabilities.value });
  }
  showProvider.value = false;
  toast('success', '模型已保存');
}

async function runTest() {
  if (!canConnect(form.value, true)) {
    toast('error', '请先填写接口地址、模型 ID 和服务要求的 API Key');
    return;
  }
  testing.value = true;
  testResult.value = null;
  const tested = { ...form.value };
  try {
    const results = await testModelCapabilities({
      id: 'test',
      workspaceId: state.activeWorkspaceId ?? '',
      name: form.value.name,
      kind: form.value.kind,
      baseUrl: form.value.baseUrl,
      model: form.value.model,
      apiKey: form.value.apiKey,
      isDefault: true,
      createdAt: new Date().toISOString()
    });
    if (tested.kind !== form.value.kind || tested.baseUrl !== form.value.baseUrl || tested.model !== form.value.model || tested.apiKey !== form.value.apiKey) return;
    checks.value = results;
    if (results[1].status === 'ok') {
      savedCapabilities.value = { streaming: results[2].status === 'ok', tools: results[3].status === 'ok' };
    }
  } catch (err) {
    testResult.value = err instanceof Error ? err.message : '测试失败';
  } finally {
    testing.value = false;
  }
}

async function destroyProvider(id: string) {
  if (!window.confirm('删除该模型配置？')) return;
  await providers.destroy(id);
  toast('success', '已删除');
}

const accents: Array<{ id: WorkspaceAccent; title: string }> = [
  { id: 'blue', title: '科技蓝' },
  { id: 'cyan', title: '湖水青' },
  { id: 'fern', title: '翡翠绿' },
  { id: 'orange', title: '活力橙' },
  { id: 'red', title: '朱砂红' },
  { id: 'plum', title: '丁香紫' },
  { id: 'ink', title: '商务蓝灰' },
  { id: 'rose', title: '胭脂粉' }
];

async function changeAccent(accent: WorkspaceAccent) {
  try { await saveSettings({ accent }); }
  catch { toast('error', '配色保存失败，请重试'); }
}

async function theme(next: 'light' | 'dark') {
  await saveSettings({ theme: next });
}

async function doExport() {
  const backup = await exportBackup();
  downloadBackup(backup);
  toast('success', '备份已下载');
}

const importInput = ref<HTMLInputElement | null>(null);

async function doImport(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  try {
    await importBackup(file);
    toast('success', '导入完成，正在刷新');
    setTimeout(() => window.location.reload(), 600);
  } catch (err) {
    toast('error', err instanceof Error ? err.message : '导入失败');
  }
}

const clearing = ref(false);

async function doReset() {
  if (!window.confirm('清空所有业务数据？\n\n将删除：项目、页面、版本、发布、注释、记忆、时间线、模型配置、插件、Webhook 与 AI 对话。\n保留：账号、工作空间、外观设置。\n\n此操作不可撤销，建议先导出备份。')) return;
  clearing.value = true;
  try {
    await resetAll();
    toast('success', '数据已清空');
  } finally {
    clearing.value = false;
  }
}

async function doWipeDatabase() {
  if (!window.confirm('彻底删除整个本地数据库？\n\n包括账号、工作空间与全部设置。页面将重新初始化。')) return;
  await deleteDatabase();
  window.location.reload();
}
</script>

<template>
  <div class="st ps-view">
    <header class="ps-view-header">
      <h1 class="ps-view-title">设置</h1>
      <p class="ps-view-description">外观、AI 模型、成员与数据管理</p>
    </header>

    <div class="st__grid">
      <nav class="st__nav" aria-label="设置分类">
        <button v-for="t in tabs" :key="t" class="st__nav-item" :class="{ 'st__nav-item--active': tab === t }" :aria-pressed="tab === t" @click="router.replace({ query: { tab: t === 'general' ? undefined : t } })">
          <Icon :name="{ general: 'settings', ai: 'sparkles', members: 'users', data: 'download' }[t]" :size="14" />
          {{ { general: '通用', ai: 'AI 模型', members: '成员', data: '数据与备份' }[t] }}
        </button>
      </nav>

      <div class="st__main">
        <template v-if="tab === 'general'">
          <section class="ps-card sec">
            <h2 class="ps-panel-title">外观</h2>
            <div class="radio-row">
              <button class="radio-card" :class="{ 'radio-card--active': state.settings.theme === 'light' }" :aria-pressed="state.settings.theme === 'light'" @click="theme('light')">
                <Icon name="sun" :size="16" />
                <span>浅色</span>
              </button>
              <button class="radio-card" :class="{ 'radio-card--active': state.settings.theme === 'dark' }" :aria-pressed="state.settings.theme === 'dark'" @click="theme('dark')">
                <Icon name="moon" :size="16" />
                <span>深色</span>
              </button>
            </div>
            <p class="ps-label accent-label">主题配色</p>
            <div class="accent-options" role="group" aria-label="主题配色">
              <button v-for="accent in accents" :key="accent.id" type="button" class="accent-option"
                :data-accent="accent.id" :data-theme="state.settings.theme"
                :aria-label="accent.title" :aria-pressed="(state.settings.accent ?? 'blue') === accent.id"
                @click="changeAccent(accent.id)">
                <span class="accent-preview" aria-hidden="true">
                  <span class="accent-preview__rail"><i /><i /><i /></span>
                  <span class="accent-preview__main"><i /><span><i /><i /></span><b /></span>
                </span>
                <span class="accent-option__label"><span class="accent-option__dot" />{{ accent.title }}<Icon v-if="(state.settings.accent ?? 'blue') === accent.id" name="check" :size="15" /></span>
              </button>
            </div>
          </section>

          <section class="ps-card sec">
            <h2 class="ps-panel-title">当前账号</h2>
            <div class="kv">
              <span class="kv__k">姓名</span><span class="kv__v">{{ state.currentUser?.name }}</span>
              <span class="kv__k">邮箱</span><span class="kv__v">{{ state.currentUser?.email }}</span>
              <span class="kv__k">工作空间</span><span class="kv__v">{{ state.workspaces.find((w) => w.id === state.activeWorkspaceId)?.name }}</span>
            </div>
          </section>
        </template>

        <template v-else-if="tab === 'ai'">
          <section class="ps-card sec">
            <div class="ps-row" style="justify-content: space-between; margin-bottom: 10px">
              <h2 class="ps-panel-title">模型 Provider</h2>
              <button class="ps-btn ps-btn--primary ps-btn--sm" @click="openCreate">
                <Icon name="plus" :size="12" />添加模型
              </button>
            </div>
            <div v-if="!state.providers.length" class="ps-empty" style="padding: 28px 0">
              <Icon name="sparkles" :size="22" style="opacity: 0.4" />
              <div>还没有配置模型</div>
              <div style="font-size: 12px">API Key 仅保存在浏览器 IndexedDB 中</div>
            </div>
            <div v-else class="providers">
              <article v-for="p in state.providers" :key="p.id" class="provider">
                <div class="ps-row ps-gap-8" style="justify-content: space-between">
                  <div class="ps-row ps-gap-8" style="min-width: 0">
                    <span class="provider__name ps-truncate">{{ p.name }}</span>
                    <span v-if="p.isDefault" class="ps-tag ps-tag--success">默认</span>
                  </div>
                  <div class="ps-row ps-gap-4">
                    <button class="ps-btn ps-btn--ghost ps-btn--sm" @click="providers.update(p.id, { isDefault: true })">设为默认</button>
                    <button class="ps-btn ps-btn--ghost ps-btn--sm" @click="openEdit(p)">编辑</button>
                    <button class="ps-btn ps-btn--ghost ps-btn--sm" @click="destroyProvider(p.id)">
                      <Icon name="trash" :size="12" />
                    </button>
                  </div>
                </div>
                <div class="provider__meta ps-mono">
                  {{ p.kind }} · {{ p.model }} · {{ providers.maskKey(p.apiKey) }}
                </div>
                <div class="provider__meta ps-dim">{{ p.baseUrl }}</div>
              </article>
            </div>
          </section>
        </template>

        <template v-else-if="tab === 'members'">
          <section class="ps-card sec">
            <h2 class="ps-panel-title">工作空间成员</h2>
            <table class="table">
              <thead><tr><th>成员</th><th>邮箱</th><th style="width: 88px">角色</th></tr></thead>
              <tbody>
                <tr v-for="m in members" :key="m.id">
                  <td>
                    <div class="ps-row ps-gap-7">
                      <div class="avatar">{{ m.name.slice(0, 1) }}</div>
                      <span>{{ m.name }}</span>
                    </div>
                  </td>
                  <td class="ps-muted">{{ m.email }}</td>
                  <td><span class="ps-tag ps-tag--neutral">{{ m.role }}</span></td>
                </tr>
              </tbody>
            </table>
          </section>
        </template>

        <template v-else>
          <section class="ps-card sec">
            <h2 class="ps-panel-title">数据备份</h2>
            <p class="ps-muted" style="font-size: 12px; line-height: 1.6; margin: 5px 0 12px">
              所有数据存储在浏览器 IndexedDB 中。导出为 JSON 备份可迁移到其他设备。
            </p>
            <div class="ps-row ps-gap-8">
              <button class="ps-btn ps-btn--sm" @click="doExport"><Icon name="download" :size="12" />导出备份</button>
              <button class="ps-btn ps-btn--sm" @click="importInput?.click()"><Icon name="upload" :size="12" />导入备份</button>
              <input ref="importInput" type="file" accept="application/json" style="display: none" @change="doImport" />
            </div>
          </section>

          <section class="ps-card sec">
            <h2 class="ps-panel-title">存储用量</h2>
            <div class="kv">
              <span class="kv__k">项目</span><span class="kv__v">{{ state.projects.length }}</span>
              <span class="kv__k">页面</span><span class="kv__v">{{ state.pages.length }}</span>
              <span class="kv__k">版本</span><span class="kv__v">{{ state.revisions.length }}</span>
              <span class="kv__k">注释</span><span class="kv__v">{{ state.annotations.length }}</span>
              <span class="kv__k">记忆</span><span class="kv__v">{{ state.memories.length }}</span>
            </div>
          </section>

          <section class="ps-card sec sec--danger">
            <h2 class="ps-panel-title">危险操作</h2>
            <p class="ps-muted" style="font-size: 12px; line-height: 1.6; margin: 5px 0 12px">
              清空后无法撤销。账号与工作空间会保留，项目相关内容全部移除。
            </p>
            <div class="ps-row ps-gap-8" style="flex-wrap: wrap">
              <button class="ps-btn ps-btn--danger ps-btn--sm" :disabled="clearing" @click="doReset">
                <Icon name="trash" :size="12" />{{ clearing ? '清空中…' : '清空所有数据' }}
              </button>
              <button class="ps-btn ps-btn--sm" @click="doWipeDatabase">
                <Icon name="zap" :size="12" />删除整个数据库
              </button>
            </div>
          </section>
        </template>
      </div>
    </div>

    <Modal v-if="showProvider" :title="editingId ? '编辑模型' : '添加模型'" subtitle="支持 OpenAI 协议与 Anthropic 协议" @close="showProvider = false">
      <div class="presets">
        <button v-for="preset in PROVIDER_PRESETS" :key="preset.label" class="preset" @click="applyPreset(preset)">{{ preset.label }}</button>
      </div>
      <div class="ps-field">
        <label class="ps-label">名称</label>
        <input v-model="form.name" class="ps-input" placeholder="例如：生产环境 GPT" />
      </div>
      <div class="ps-field">
        <label class="ps-label">协议</label>
        <select v-model="form.kind" class="ps-select">
          <option value="openai">OpenAI</option>
          <option value="openai-compatible">OpenAI 兼容</option>
          <option value="anthropic">Anthropic</option>
        </select>
      </div>
      <div class="ps-field">
        <label class="ps-label">Base URL</label>
        <input v-model.trim="form.baseUrl" class="ps-input ps-mono" />
        <span v-if="localProxy" class="ps-dim">通过本机 ProductSpace 服务连接</span>
        <span v-else-if="localRoute" class="ps-dim">请使用本机开发或预览服务连接网关</span>
      </div>
      <div class="ps-field">
        <label class="ps-label">模型</label>
        <div class="ps-row ps-gap-6">
          <input v-model="form.model" class="ps-input ps-mono" list="available-model-list" style="flex: 1" placeholder="手动输入或从列表选择" />
          <button class="ps-btn ps-btn--ghost ps-btn--sm" :disabled="fetchingModels" @click="fetchModels">
            <Icon name="refresh" :size="12" />{{ fetchingModels ? '获取中…' : '获取可用模型' }}
          </button>
        </div>
        <datalist id="available-model-list">
          <option v-for="m in availableModels" :key="m" :value="m">{{ m }}</option>
        </datalist>
        <div v-if="availableModels.length" class="model-list">
          <button v-for="m in availableModels.slice(0, 40)" :key="m" class="model-list__item" :class="{ 'model-list__item--active': m === form.model }" @click="pickModel(m)">{{ m }}</button>
        </div>
        <p v-if="modelsError" class="ps-muted" style="font-size: 11px; color: var(--ps-danger); margin-top: 6px">{{ modelsError }}</p>
      </div>
      <div class="ps-field">
        <label class="ps-label">API Key <span v-if="localProxy" class="ps-dim">本机网关可按需留空</span></label>
        <input v-model="form.apiKey" type="password" autocomplete="new-password" class="ps-input ps-mono" :placeholder="localProxy ? '服务需要鉴权时再填写' : 'sk-...'" />
        <span class="ps-dim">密钥保存在当前浏览器的本地数据中。</span>
      </div>
      <div v-if="testResult" class="test-result" :class="{ 'test-result--ok': testResult.startsWith('连通正常') }">
        {{ testResult }}
      </div>
      <dl v-if="checks.length" class="st__checks" aria-live="polite">
        <template v-for="check in checks" :key="check.label">
          <dt>{{ check.label }}</dt>
          <dd :data-status="check.status">{{ check.detail }}</dd>
        </template>
      </dl>
      <template #footer>
        <button class="ps-btn" :disabled="testing" @click="runTest">{{ testing ? '测试中…' : '测试连接' }}</button>
        <button class="ps-btn ps-btn--primary" @click="save">保存</button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.accent-label { margin-top: 22px; margin-bottom: 10px; }
.accent-options { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(144px, 100%), 1fr)); gap: 12px; }
.accent-option { min-width: 0; padding: 5px; border: 1px solid var(--ps-border); border-radius: 10px; background: var(--ps-surface); color: var(--ps-text-2); text-align: left; transition: border-color .15s, box-shadow .15s; }
.accent-option:hover { border-color: var(--ps-brand); }
.accent-option[aria-pressed='true'] { border-color: var(--ps-brand); box-shadow: 0 0 0 1px var(--ps-brand); }
.accent-preview { display: flex; height: 74px; border: 1px solid var(--ps-border); border-radius: 6px; background: var(--ps-bg); overflow: hidden; }
.accent-preview__rail { display: flex; flex-direction: column; gap: 7px; width: 31%; padding: 12px 6px; background: var(--ps-rail); border-right: 1px solid var(--ps-border); }
.accent-preview__rail i { display: block; height: 5px; border-radius: 2px; background: var(--ps-surface-3); }
.accent-preview__rail i:first-child { background: var(--ps-brand); }
.accent-preview__main { display: flex; flex: 1; min-width: 0; flex-direction: column; gap: 8px; padding: 10px; }
.accent-preview__main > i { width: 55%; height: 5px; background: var(--ps-text-3); border-radius: 2px; }
.accent-preview__main > span { display: flex; gap: 5px; flex: 1; }
.accent-preview__main > span i { flex: 1; border: 1px solid var(--ps-border); background: var(--ps-surface); border-radius: 3px; }
.accent-preview__main b { width: 33%; height: 8px; margin-left: auto; background: var(--ps-brand); border-radius: 2px; }
.accent-option__label { display: flex; align-items: center; gap: 7px; padding: 9px 5px 5px; font-size: 12px; }
.accent-option__label > svg { margin-left: auto; color: var(--ps-brand); }
.accent-option__dot { width: 10px; height: 10px; flex: none; border-radius: 50%; background: var(--ps-brand); }

.st__checks { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 6px 14px; font-size: 12px; }
.st__checks dd { margin: 0; overflow-wrap: anywhere; }
.st__checks dd[data-status="error"] { color: var(--ps-danger); }
.st__checks dd[data-status="ok"] { color: var(--ps-success); }

.st__grid { display: grid; grid-template-columns: 168px 1fr; gap: 16px; align-items: start; }
.st__nav { display: flex; flex-direction: column; gap: 1px; position: sticky; top: 8px; }
.st__nav-item {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 9px;
  border: 0;
  border-radius: var(--ps-radius-sm);
  background: transparent;
  font-size: 12.5px;
  color: var(--ps-text-2);
  text-align: left;
}
.st__nav-item:hover { background: var(--ps-surface-3); color: var(--ps-text); }
.st__nav-item--active { background: var(--ps-brand-soft); color: var(--ps-brand); font-weight: 550; }

.st__main { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.sec { padding: 14px 16px 16px; }

.radio-row { display: flex; gap: 8px; margin-top: 10px; }
.radio-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  width: 88px;
  padding: 12px 0;
  border: 1px solid var(--ps-border);
  border-radius: var(--ps-radius);
  background: var(--ps-surface);
  font-size: 12px;
  color: var(--ps-text-2);
}
.radio-card--active { border-color: var(--ps-brand); color: var(--ps-brand); background: var(--ps-brand-soft); }

.kv { display: grid; grid-template-columns: 90px 1fr; gap: 7px 12px; margin-top: 10px; font-size: 12.5px; }
.kv__k { color: var(--ps-text-3); }
.kv__v { color: var(--ps-text); }

.providers { display: flex; flex-direction: column; gap: 7px; }
.provider { padding: 10px 12px; border: 1px solid var(--ps-border); border-radius: var(--ps-radius); background: var(--ps-surface-2); }
.provider__name { font-size: 12.5px; font-weight: 550; }
.provider__meta { font-size: 10.5px; color: var(--ps-text-3); margin-top: 3px; }

.table { width: 100%; border-collapse: collapse; font-size: 12.5px; margin-top: 8px; }
.table th { text-align: left; font-size: 11px; font-weight: 500; color: var(--ps-text-3); padding: 6px 8px; border-bottom: 1px solid var(--ps-border); }
.table td { padding: 8px; border-bottom: 1px solid var(--ps-surface-3); }
.avatar { width: 22px; height: 22px; border-radius: 50%; background: var(--ps-brand-soft); color: var(--ps-brand); display: grid; place-items: center; font-size: 11px; font-weight: 600; }
.ps-gap-7 { gap: 7px; }

.presets { display: flex; flex-wrap: wrap; gap: 5px; }
.preset { height: 26px; padding: 0 10px; border: 1px solid var(--ps-border); border-radius: 5px; background: var(--ps-surface-2); font-size: 11.5px; color: var(--ps-text-2); }
.preset:hover { border-color: var(--ps-brand); color: var(--ps-brand); }
.model-list { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 8px; max-height: 132px; overflow-y: auto; padding: 2px; }
.model-list__item {
  height: 22px;
  padding: 0 8px;
  border: 1px solid var(--ps-border);
  border-radius: 5px;
  background: var(--ps-surface-2);
  font-size: 10.5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: var(--ps-text-2);
  white-space: nowrap;
}
.model-list__item:hover { border-color: var(--ps-brand); color: var(--ps-brand); }
.model-list__item--active { border-color: var(--ps-brand); color: var(--ps-brand); background: var(--ps-brand-soft); font-weight: 550; }
.test-result { padding: 8px 10px; border-radius: var(--ps-radius-sm); background: var(--ps-danger-soft); color: var(--ps-danger); font-size: 11.5px; line-height: 1.5; word-break: break-all; }
.test-result--ok { background: var(--ps-success-soft); color: var(--ps-success); }
@media (max-width: 740px) {
  .st__grid { grid-template-columns: minmax(0, 1fr); }
  .st__nav { position: static; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px; }
  .st__main .ps-row { flex-wrap: wrap; }
  .kv__v { overflow-wrap: anywhere; }
}
</style>

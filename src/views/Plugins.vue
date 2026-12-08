<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import Icon from '@/components/ui/Icon.vue';
import { state, toast } from '@/store/state';
import { plugins, BUILTIN_PLUGINS, webhooks } from '@/store/plugin';
import { HOOK_FORMATS, type HookFormat } from '@/lib/webhookFormat';

const tab = ref<'market' | 'installed' | 'webhooks'>('market');
const installingId = ref<string | null>(null);
const hookUrl = ref('');
const hookEvents = ref<string[]>(['release.published']);
const hookFormat = ref<HookFormat>('dingtalk');
const hookKeyword = ref('ProductSpace');

const EVENT_OPTIONS = [
  { value: 'release.published', label: '版本发布' },
  { value: 'annotation.created', label: '新增注释' },
  { value: 'memory.confirmed', label: '记忆确认' },
  { value: '*', label: '全部事件' }
];

const installed = computed(() => state.plugins);

onMounted(async () => {
  await plugins.load();
  await webhooks.load();
});

async function install(id: string) {
  const manifest = BUILTIN_PLUGINS.find((p) => p.id === id);
  if (!manifest) return;
  installingId.value = id;
  try {
    await plugins.install(manifest);
    toast('success', manifest.name + ' 已安装');
  } finally {
    installingId.value = null;
  }
}

async function toggle(id: string, enabled: boolean) {
  await plugins.setEnabled(id, !enabled);
}

async function uninstall(id: string) {
  if (!window.confirm('卸载该插件？')) return;
  await plugins.uninstall(id);
  toast('success', '已卸载');
}

async function addHook() {
  if (!hookUrl.value.trim()) return toast('error', '请填写回调 URL');
  await webhooks.create({ url: hookUrl.value.trim(), events: hookEvents.value, format: hookFormat.value, keyword: hookKeyword.value.trim() });
  hookUrl.value = '';
  toast('success', 'Webhook 已添加');
}

async function removeHook(id: string) {
  await webhooks.destroy(id);
}

const PERMISSION_LABEL: Record<string, string> = {
  'project.read': '读取项目',
  'release.read': '读取版本',
  'release.write': '写入版本',
  'notification.send': '发送通知',
  'asset.read': '读取资源',
  'asset.write': '写入资源',
  'ai.invoke': '调用模型'
};
</script>

<template>
  <div class="plg ps-view">
    <header class="ps-view-header">
      <div>
        <h1 class="ps-view-title">插件与集成</h1>
        <p class="ps-view-description">用 Webhook 和插件把 ProductSpace 接入你的工作流</p>
      </div>
    </header>

    <nav class="tabs">
      <button class="tab" :class="{ 'tab--active': tab === 'market' }" @click="tab = 'market'">插件市场</button>
      <button class="tab" :class="{ 'tab--active': tab === 'installed' }" @click="tab = 'installed'">已安装 ({{ installed.length }})</button>
      <button class="tab" :class="{ 'tab--active': tab === 'webhooks' }" @click="tab = 'webhooks'">Webhook ({{ state.webhooks.length }})</button>
    </nav>

    <div class="notice">
      <Icon name="info" :size="13" />
      <div>
        <strong>这里是本地插件注册表，不是应用商店。</strong>
        安装 = 在你的工作空间里登记并启用这个插件；除「Webhook 通知」外，内置插件不会自动连到外部系统（钉钉/企微/S3 都需要你自己的后端或凭据）。
        真正已经生效的集成只有一个：<strong>Webhook</strong> —— 发布版本时会 POST 到你配置的地址。
      </div>
    </div>

    <template v-if="tab === 'market'">
      <div class="grid">
        <article v-for="p in BUILTIN_PLUGINS" :key="p.id" class="pcard">
          <div class="pcard__head">
            <div class="pcard__icon"><Icon name="puzzle" :size="16" /></div>
            <div class="ps-col ps-grow" style="min-width: 0">
              <span class="pcard__name ps-truncate">{{ p.name }}</span>
              <span class="ps-dim ps-mono" style="font-size: 10.5px">v{{ p.version }}</span>
              <span class="ps-tag" :class="p.live ? 'ps-tag--success' : 'ps-tag--neutral'" style="font-size: 9.5px">
                {{ p.live ? "已接通" : "占位" }}
              </span>
            </div>
            <button
              v-if="!plugins.isInstalled(p.id)"
              class="ps-btn ps-btn--primary ps-btn--sm"
              :disabled="installingId === p.id"
              @click="install(p.id)"
            >
              {{ installingId === p.id ? '安装中…' : '安装' }}
            </button>
            <span v-else class="ps-tag ps-tag--success">已安装</span>
          </div>
          <p class="pcard__desc">{{ p.description }}</p>
          <div class="pcard__perms">
            <span v-for="perm in p.permissions" :key="perm" class="perm">{{ PERMISSION_LABEL[perm] ?? perm }}</span>
          </div>
        </article>
      </div>
    </template>

    <template v-else-if="tab === 'installed'">
      <div v-if="!installed.length" class="ps-empty">
        <Icon name="puzzle" :size="26" style="opacity: 0.4" />
        <div>还没有安装插件</div>
      </div>
      <div v-else class="grid">
        <article v-for="p in installed" :key="p.id" class="pcard">
          <div class="pcard__head">
            <div class="pcard__icon"><Icon name="plug" :size="16" /></div>
            <div class="ps-col ps-grow" style="min-width: 0">
              <span class="pcard__name ps-truncate">{{ p.name }}</span>
              <span class="ps-dim ps-mono" style="font-size: 10.5px">v{{ p.version }}</span>
            </div>
            <label class="switch">
              <input type="checkbox" :checked="p.enabled" @change="toggle(p.id, p.enabled)" />
              <span />
            </label>
          </div>
          <p class="pcard__desc">{{ p.description }}</p>
          <div class="pcard__actions">
            <button class="ps-btn ps-btn--ghost ps-btn--sm" @click="uninstall(p.id)">
              <Icon name="trash" :size="12" />卸载
            </button>
          </div>
        </article>
      </div>
    </template>

    <template v-else>
      <section class="ps-card hook-form">
        <h2 class="ps-panel-title">添加 Webhook</h2>
        <p class="ps-muted" style="font-size: 12px; margin: 4px 0 10px">
          发布/回滚时向这个地址 POST 消息。选「钉钉机器人」直接粘群机器人的 Webhook 地址即可，不用自己写中转服务。
        </p>
        <div class="ps-row ps-gap-6" style="margin-bottom: 8px; flex-wrap: wrap">
          <select v-model="hookFormat" class="ps-select" style="width: 168px">
            <option v-for="f in HOOK_FORMATS" :key="f.value" :value="f.value">{{ f.label }}</option>
          </select>
          <span class="ps-dim" style="font-size: 11px">{{ HOOK_FORMATS.find((x) => x.value === hookFormat)?.hint }}</span>
        </div>
        <div v-if="hookFormat === 'dingtalk'" class="ps-row ps-gap-6" style="margin-bottom: 8px">
          <input v-model="hookKeyword" class="ps-input" placeholder="钉钉安全设置里的自定义关键词，如 ProductSpace" style="max-width: 320px" />
          <span class="ps-dim" style="font-size: 11px">关键词会拼到消息开头，用于通过钉钉校验</span>
        </div>
        <div class="ps-row ps-gap-6">
          <input v-model="hookUrl" class="ps-input ps-mono" placeholder="https://example.com/hooks/productspace" />
          <button class="ps-btn ps-btn--primary ps-btn--sm" @click="addHook">添加</button>
        </div>
        <div class="ps-row ps-gap-10" style="margin-top: 10px; flex-wrap: wrap">
          <label v-for="opt in EVENT_OPTIONS" :key="opt.value" class="check">
            <input v-model="hookEvents" type="checkbox" :value="opt.value" />
            {{ opt.label }}
          </label>
        </div>
      </section>

      <div v-if="!state.webhooks.length" class="ps-empty">
        <Icon name="webhook" :size="26" style="opacity: 0.4" />
        <div>还没有 Webhook</div>
      </div>

      <div v-else class="hooks">
        <article v-for="h in state.webhooks" :key="h.id" class="hook">
          <div class="ps-row ps-gap-8" style="justify-content: space-between">
            <span class="ps-mono ps-truncate" style="font-size: 12px">{{ h.url }}</span>
            <button class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" @click="removeHook(h.id)">
              <Icon name="trash" :size="12" />
            </button>
          </div>
          <div class="hook__meta">
            <span class="ps-tag ps-tag--neutral">{{ h.enabled ? '启用' : '停用' }}</span>
            <span class="ps-dim" style="font-size: 10.5px">事件：{{ h.events.join(', ') || '全部' }}</span>
          </div>
        </article>
      </div>
    </template>
  </div>
</template>

<style scoped>

.tabs { display: flex; gap: 2px; border-bottom: 1px solid var(--ps-border); margin-bottom: 14px; }
.tab { height: 32px; padding: 0 12px; border: 0; border-bottom: 2px solid transparent; background: transparent; font-size: 13px; color: var(--ps-text-2); margin-bottom: -1px; }
.tab:hover { color: var(--ps-text); }
.tab--active { color: var(--ps-brand); border-bottom-color: var(--ps-brand); font-weight: 550; }

.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr)); gap: 10px; }
.pcard { padding: 12px 14px; border: 1px solid var(--ps-border); border-radius: var(--ps-radius-lg); background: var(--ps-surface); display: flex; flex-direction: column; gap: 7px; }
.pcard__head { display: flex; align-items: center; gap: 9px; }
.pcard__icon { width: 30px; height: 30px; flex: none; border-radius: 8px; background: var(--ps-brand-soft); color: var(--ps-brand); display: grid; place-items: center; }
.pcard__name { font-size: 13px; font-weight: 550; }
.pcard__desc { font-size: 12px; line-height: 1.6; color: var(--ps-text-2); flex: 1; }
.pcard__perms { display: flex; flex-wrap: wrap; gap: 4px; }
.perm { font-size: 10px; padding: 1px 6px; border-radius: 4px; background: var(--ps-surface-3); color: var(--ps-text-2); }
.pcard__actions { display: flex; gap: 4px; }

.switch { position: relative; width: 30px; height: 17px; flex: none; }
.switch input { position: absolute; opacity: 0; }
.switch span { position: absolute; inset: 0; border-radius: 999px; background: var(--ps-border-strong); transition: background 0.15s ease; }
.switch span::after { content: ''; position: absolute; left: 2px; top: 2px; width: 13px; height: 13px; border-radius: 50%; background: #fff; transition: transform 0.15s ease; }
.switch input:checked + span { background: var(--ps-success); }
.switch input:checked + span::after { transform: translateX(13px); }

.hook-form { padding: 14px 16px; margin-bottom: 12px; }
.check { display: flex; align-items: center; gap: 5px; font-size: 12px; color: var(--ps-text-2); }

.hooks { display: flex; flex-direction: column; gap: 8px; }
.hook { padding: 10px 12px; border: 1px solid var(--ps-border); border-radius: var(--ps-radius); background: var(--ps-surface); }
.hook__meta { display: flex; align-items: center; gap: 8px; margin-top: 5px; }
.ps-gap-10 { gap: 10px; }
.notice { display: flex; gap: 8px; align-items: flex-start; padding: 10px 12px; margin-bottom: 12px; border: 1px solid var(--ps-border); border-radius: 9px; background: var(--ps-surface-2, #f8f9fb); font-size: 12px; color: var(--ps-text-2); line-height: 1.65; }
.pcard__how { font-size: 11px; color: var(--ps-text-3); margin-top: 4px; }
</style>

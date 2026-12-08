import { all, nowISO, put, remove, uid } from '@/db';
import type { PluginRecord, WebhookEndpoint } from '@/types';
import { state } from './state';
import { buildHookBody } from '@/lib/webhookFormat';

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  platformVersion: string;
  permissions: string[];
  entry?: { backend?: string; frontend?: string };
  /** 是否真的接通了运行时：false = 仅注册表占位（安装只登记启用状态） */
  live?: boolean;
  /** 生效方式说明，显示在卡片上 */
  how?: string;
}

export const BUILTIN_PLUGINS: PluginManifest[] = [
  {
    id: 'dingtalk-integration',
    name: 'DingTalk Integration',
    version: '1.0.0',
    description: '钉钉消息与工作流集成：版本发布通知、评审提醒、待办同步。',
    platformVersion: '>=1.0.0',
    permissions: ['project.read', 'release.read', 'notification.send'],
    entry: { backend: 'backend/index.js' },
    live: false,
    how: '需要自建后端转发（保留占位）'
  },
  {
    id: 'wecom-integration',
    name: 'WeCom Integration',
    version: '1.0.0',
    description: '企业微信群机器人与应用消息通知。',
    platformVersion: '>=1.0.0',
    permissions: ['project.read', 'notification.send'],
    live: false,
    how: '需要自建后端转发（保留占位）'
  },
  {
    id: 'storage-s3',
    name: 'S3 Storage',
    version: '1.0.0',
    description: '将 HTML 快照与资源文件同步到 S3 兼容对象存储。',
    platformVersion: '>=1.0.0',
    permissions: ['asset.read', 'asset.write'],
    live: false,
    how: '需要对象存储凭据（保留占位）'
  },
  {
    id: 'ai-deepseek',
    name: 'DeepSeek Provider',
    version: '1.0.0',
    description: '接入 DeepSeek 模型用于页面生成与差异分析。',
    platformVersion: '>=1.0.0',
    permissions: ['ai.invoke'],
    live: true,
    how: '已由「设置 → AI 模型」直接支持，无需插件'
  },
  {
    id: 'export-html',
    name: 'HTML Export',
    version: '1.0.0',
    description: '导出页面 HTML（附带评论与功能说明附录），可离线打开。',
    platformVersion: '>=1.0.0',
    permissions: ['project.read', 'asset.read'],
    live: true,
    how: '已内置：版本页「导出 HTML」+ 功能说明 Markdown'
  }
];

export const plugins = {
  async load(): Promise<void> {
    const list = await all<PluginRecord>('plugins');
    state.plugins = list.filter((p) => p.workspaceId === state.activeWorkspaceId);
  },

  isInstalled(pluginId: string): boolean {
    return state.plugins.some((p) => p.pluginId === pluginId);
  },

  async install(manifest: PluginManifest): Promise<PluginRecord> {
    const existing = state.plugins.find((p) => p.pluginId === manifest.id);
    if (existing) return existing;
    const record: PluginRecord = {
      id: uid('plg'),
      workspaceId: state.activeWorkspaceId!,
      pluginId: manifest.id,
      name: manifest.name,
      version: manifest.version,
      description: manifest.description,
      manifest: JSON.stringify(manifest),
      enabled: true,
      config: {},
      installedAt: nowISO()
    };
    await put('plugins', record);
    state.plugins.push(record);
    return record;
  },

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    const plugin = state.plugins.find((p) => p.id === id);
    if (!plugin) return;
    plugin.enabled = enabled;
    await put('plugins', plugin);
  },

  async updateConfig(id: string, config: Record<string, unknown>): Promise<void> {
    const plugin = state.plugins.find((p) => p.id === id);
    if (!plugin) return;
    plugin.config = { ...plugin.config, ...config };
    await put('plugins', plugin);
  },

  async uninstall(id: string): Promise<void> {
    await remove('plugins', id);
    state.plugins = state.plugins.filter((p) => p.id !== id);
  },

  manifest(plugin: PluginRecord): PluginManifest {
    try {
      return JSON.parse(plugin.manifest) as PluginManifest;
    } catch {
      return {
        id: plugin.pluginId,
        name: plugin.name,
        version: plugin.version,
        description: plugin.description,
        platformVersion: '>=1.0.0',
        permissions: []
      };
    }
  }
};

/**
 * 真正往外发：把事件 POST 到所有启用且订阅了该事件的 Webhook。
 * 这是当前唯一「装完就能生效」的插件机制（其余内置插件是注册表占位）。
 */
export async function dispatchWebhooks(event: string, payload: Record<string, unknown>): Promise<number> {
  const targets = state.webhooks.filter((w) => w.enabled && (w.events.includes(event) || w.events.includes('*')));
  let okCount = 0;
  await Promise.all(
    targets.map(async (ep) => {
      try {
        await fetch(ep.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-ps-event': event, 'x-ps-secret': ep.secret },
          body: JSON.stringify(buildHookBody(ep.format ?? 'json', event, payload, ep.keyword))
        });
        okCount++;
      } catch (err) {
        console.warn('[webhook] 发送失败', ep.url, err);
      }
    })
  );
  return okCount;
}

export const webhooks = {
  async load(): Promise<void> {
    const list = await all<WebhookEndpoint>('webhooks');
    state.webhooks = list.filter((w) => w.workspaceId === state.activeWorkspaceId);
  },

  async create(input: { url: string; events: string[]; format?: WebhookEndpoint['format']; keyword?: string }): Promise<WebhookEndpoint> {
    const endpoint: WebhookEndpoint = {
      id: uid('whk'),
      workspaceId: state.activeWorkspaceId!,
      url: input.url,
      events: input.events,
      format: input.format ?? 'json',
      keyword: input.keyword ?? '',
      secret: 'whsec_' + Math.random().toString(36).slice(2, 18),
      enabled: true,
      createdAt: nowISO()
    };
    await put('webhooks', endpoint);
    state.webhooks.push(endpoint);
    return endpoint;
  },

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    const ep = state.webhooks.find((w) => w.id === id);
    if (!ep) return;
    ep.enabled = enabled;
    await put('webhooks', ep);
  },

  async destroy(id: string): Promise<void> {
    await remove('webhooks', id);
    state.webhooks = state.webhooks.filter((w) => w.id !== id);
  },

  /** 浏览器端投递：no-cors 下无法读取响应，仅记录尝试 */
  async dispatch(workspaceId: string, event: string, payload: Record<string, unknown>): Promise<void> {
    const targets = state.webhooks.filter(
      (w) => w.workspaceId === workspaceId && w.enabled && (w.events.length === 0 || w.events.includes(event) || w.events.includes('*'))
    );
    for (const ep of targets) {
      try {
        await fetch(ep.url, {
          method: 'POST',
          mode: 'no-cors',
          headers: { 'content-type': 'application/json', 'x-ps-event': event },
          body: JSON.stringify({ event, payload, timestamp: nowISO() })
        });
      } catch {
        /* 跨域或网络失败时静默，浏览器端不重试 */
      }
    }
  }
};

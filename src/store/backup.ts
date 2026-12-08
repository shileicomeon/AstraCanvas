import type { StoreName } from '@/db';
import { all, clearAll, clearDataStores, getDB, put, putMany } from '@/db';
import { state } from './state';

const STORES: StoreName[] = [
  'users',
  'workspaces',
  'members',
  'projects',
  'modules',
  'pages',
  'pageDocs',
  'revisions',
  'releases',
  'releasePages',
  'annotations',
  'comments',
  'memories',
  'timeline',
  'providers',
  'conversations',
  'messages',
  'plugins',
  'webhooks',
  'settings'
];

export interface BackupFile {
  format: 'productspace-backup';
  version: 1;
  exportedAt: string;
  data: Record<string, unknown[]>;
}

export async function exportBackup(): Promise<BackupFile> {
  const data: Record<string, unknown[]> = {};
  for (const store of STORES) {
    data[store] = await all(store);
  }
  return {
    format: 'productspace-backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    data
  };
}

export function downloadBackup(backup: BackupFile): void {
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `productspace-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

export async function importBackup(file: File): Promise<void> {
  const text = await file.text();
  const parsed = JSON.parse(text) as BackupFile;
  if (parsed.format !== 'productspace-backup') throw new Error('备份文件格式不正确');
  await clearAll();
  for (const [store, rows] of Object.entries(parsed.data)) {
    if (!STORES.includes(store as StoreName)) continue;
    if (Array.isArray(rows) && rows.length) {
      await putMany(store as StoreName, rows);
    }
  }
}

/**
 * 清空全部业务数据（项目、页面、版本、发布、注释、记忆、时间线、模型、插件、Webhook、会话）。
 * 保留账号、工作空间与外观设置，避免清空后应用不可用。
 * 同时把内存中的响应式状态一并归零，调用方无需手动清理。
 */
export async function resetAll(): Promise<void> {
  await clearDataStores();

  state.projects = [];
  state.modules = [];
  state.pages = [];
  state.pageDocs = [];
  state.revisions = [];
  state.releases = [];
  state.releasePages = [];
  state.annotations = [];
  state.comments = [];
  state.memories = [];
  state.timeline = [];
  state.providers = [];
  state.conversations = [];
  state.messages = [];
  state.plugins = [];
  state.webhooks = [];

  state.settings = { ...state.settings, lastProjectId: null };
  await put('settings', state.settings);

  const db = await getDB();
  void db;
}


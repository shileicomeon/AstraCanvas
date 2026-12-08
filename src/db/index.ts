import { openDB, type IDBPDatabase } from 'idb';
import type {
  AiConversation,
  AiMessage,
  AiProvider,
  Annotation,
  AnnotationComment,
  AppSettings,
  Member,
  FeatureSpec,
  PagePatch,
  KnowledgeDoc,
  Memory,
  Module,
  Page,
  PageDocument,
  PluginRecord,
  Project,
  Release,
  ReleasePage,
  Revision,
  TimelineEvent,
  User,
  WebhookEndpoint,
  Workspace
} from '@/types';

export const DB_NAME = 'productspace';
export const DB_VERSION = 5;

export interface Schema {
  users: User;
  workspaces: Workspace;
  members: Member;
  projects: Project;
  modules: Module;
  pages: Page;
  pageDocs: PageDocument;
  revisions: Revision;
  releases: Release;
  releasePages: ReleasePage;
  annotations: Annotation;
  comments: AnnotationComment;
  memories: Memory;
  knowledge: KnowledgeDoc;
  specs: FeatureSpec;
  patches: PagePatch;
  timeline: TimelineEvent;
  providers: AiProvider;
  conversations: AiConversation;
  messages: AiMessage;
  plugins: PluginRecord;
  webhooks: WebhookEndpoint;
  settings: AppSettings;
}

export type StoreName = keyof Schema;

let dbPromise: Promise<IDBPDatabase> | null = null;

export function getDB(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        const stores: Array<[StoreName, string[]]> = [
          ['users', ['email']],
          ['workspaces', ['slug']],
          ['members', ['workspaceId', 'userId']],
          ['projects', ['workspaceId', 'updatedAt']],
          ['modules', ['projectId']],
          ['pages', ['projectId', 'updatedAt']],
          ['pageDocs', ['projectId', 'pageId']],
          ['revisions', ['pageId', 'version']],
          ['releases', ['projectId', 'createdAt']],
          ['releasePages', ['releaseId', 'pageId']],
          ['annotations', ['pageId', 'projectId', 'status']],
          ['comments', ['annotationId']],
          ['memories', ['projectId', 'status', 'layer']],
          ['knowledge', ['projectId', 'updatedAt']],
          ['specs', ['pageId', 'elementId', 'projectId']],
  ['patches', ['pageId', 'sig', 'projectId']],
          ['timeline', ['projectId', 'createdAt']],
          ['providers', ['workspaceId']],
          ['conversations', ['projectId']],
          ['messages', ['conversationId', 'createdAt']],
          ['plugins', ['workspaceId', 'pluginId']],
          ['webhooks', ['workspaceId']],
          ['settings', []]
        ];
        for (const [name, indexes] of stores) {
          if (db.objectStoreNames.contains(name)) continue;
          const store = db.createObjectStore(name, { keyPath: 'id' });
          for (const idx of indexes) store.createIndex(idx, idx, { unique: false });
        }
      }
    });
  }
  return dbPromise;
}

/* ---------------- 通用 CRUD ---------------- */

export async function all<T>(store: StoreName): Promise<T[]> {
  const db = await getDB();
  return (await db.getAll(store)) as T[];
}

export async function get<T>(store: StoreName, id: string): Promise<T | undefined> {
  const db = await getDB();
  return (await db.get(store, id)) as T | undefined;
}

/**
 * Vue 的 reactive 对象是 Proxy，直接写入 IndexedDB 会抛 DataCloneError。
 * 写入前递归解包为普通对象；同时保证返回值仍是原始响应式引用，供调用方继续使用。
 */
function unwrap<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return new Date(value.getTime()) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => unwrap(v)) as unknown as T;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>)) {
    out[key] = unwrap((value as Record<string, unknown>)[key]);
  }
  return out as T;
}

export async function put<T>(store: StoreName, value: T): Promise<T> {
  const db = await getDB();
  await db.put(store, unwrap(value) as any);
  return value;
}

export async function remove(store: StoreName, id: string): Promise<void> {
  const db = await getDB();
  await db.delete(store, id);
}

export async function byIndex<T>(store: StoreName, index: string, value: IDBValidKey): Promise<T[]> {
  const db = await getDB();
  return (await db.getAllFromIndex(store, index, value)) as T[];
}

export async function oneByIndex<T>(store: StoreName, index: string, value: IDBValidKey): Promise<T | undefined> {
  const db = await getDB();
  return (await db.getFromIndex(store, index, value)) as T | undefined;
}

export async function clearAll(): Promise<void> {
  const db = await getDB();
  const names = Array.from(db.objectStoreNames);
  const tx = db.transaction(names, 'readwrite');
  await Promise.all(names.map((n) => tx.objectStore(n).clear()));
  await tx.done;
}

/** 业务数据 store（清空时保留 users / workspaces / members / settings，避免会话直接失效） */
export const DATA_STORES: StoreName[] = [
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
  'knowledge',
  'timeline',
  'providers',
  'conversations',
  'messages',
  'plugins',
  'webhooks'
];

/** 清空全部业务数据，保留账号与工作空间 */
export async function clearDataStores(): Promise<void> {
  const db = await getDB();
  const tx = db.transaction(DATA_STORES as unknown as string[], 'readwrite');
  await Promise.all(DATA_STORES.map((name) => tx.objectStore(name).clear()));
  await tx.done;
}

/** 彻底删除整个数据库（含账号、设置）。下次打开会重新初始化。 */
export async function deleteDatabase(): Promise<void> {
  if (dbPromise) {
    const db = await dbPromise;
    db.close();
    dbPromise = null;
  }
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    // 其他标签页仍占用时不会被阻塞，直接放行
    req.onblocked = () => resolve();
  });
}

/* ---------------- 批量事务 ---------------- */

export async function putMany<T>(store: StoreName, values: T[]): Promise<void> {
  const db = await getDB();
  const tx = db.transaction(store, 'readwrite');
  await Promise.all(values.map((v) => tx.store.put(unwrap(v) as any)));
  await tx.done;
}

export async function removeMany(store: StoreName, ids: string[]): Promise<void> {
  const db = await getDB();
  const tx = db.transaction(store, 'readwrite');
  await Promise.all(ids.map((id) => tx.store.delete(id)));
  await tx.done;
}

export function uid(prefix = ''): string {
  const rnd =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '')
      : Math.random().toString(36).slice(2) + Date.now().toString(36);
  return prefix ? `${prefix}_${rnd.slice(0, 20)}` : rnd;
}

export function nowISO(): string {
  return new Date().toISOString();
}

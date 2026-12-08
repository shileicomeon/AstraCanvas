import { all, get, getDB, nowISO, put, remove, uid } from '@/db';
import type { Page, PageDocument, Project, ProjectStatus, ProjectType, Release, ReleasePage, Revision, TimelineEvent } from '@/types';
import { extractTitle, ensureElementIds } from '@/lib/html';
import { nextVersionLabel } from '@/lib/format';
import { createReview, savedLatestReview, updateLatestReview } from '@/lib/reviews';
import { state, toast } from './state';
import { dispatchWebhooks } from './plugin';
import { pageDocuments } from './pageDocument';
import { businessSignature } from '@/lib/documentSections';
import type { ImportedPage } from '@/lib/zipImport';

function createTimelineEvent(
  projectId: string,
  type: string,
  title: string,
  pageId: string | null,
  payload: Record<string, unknown>,
  actorType: 'user' | 'ai' | 'system' = 'user',
  createdAt = nowISO()
): TimelineEvent {
  return {
    id: uid('evt'),
    workspaceId: state.activeWorkspaceId ?? '',
    projectId,
    pageId,
    type,
    title,
    payload,
    actorId: actorType === 'ai' ? null : state.currentUser?.id ?? null,
    actorName: actorType === 'ai' ? 'ProductSpace AI' : state.currentUser?.name ?? '系统',
    actorType,
    createdAt
  };
}

/* ==================== Projects ==================== */

export const projects = {
  async importPrototype(name: string, source: string, imported: ImportedPage[]): Promise<string> {
    const project = await projects.create({ name, description: '由原型包导入（' + source + '，' + imported.length + ' 页）', type: 'Simple' });
    try {
      await pages.load(project.id);
      for (const page of imported) {
        const created = await pages.create({ projectId: project.id, name: page.name, path: '/' + page.path, html: page.html });
        if (page.documentation !== undefined) await pageDocuments.save({
          pageId: created.id, fileName: page.documentPath?.split('/').pop() ?? page.name + '.md',
          markdown: page.documentation, bindings: page.documentBindings ?? []
        });
      }
      return project.id;
    } catch (error) {
      await projects.destroy(project.id);
      throw error;
    }
  },

  async load(): Promise<void> {
    const list = await all<Project>('projects');
    state.projects = list
      .filter((p) => p.workspaceId === state.activeWorkspaceId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },

  async create(input: { name: string; description?: string; type?: ProjectType }): Promise<Project> {
    const now = nowISO();
    const project: Project = {
      id: uid('proj'),
      workspaceId: state.activeWorkspaceId!,
      name: input.name,
      description: input.description ?? '',
      cover: '#28624b',
      type: input.type ?? 'Complex',
      status: 'Draft',
      createdBy: state.currentUser!.id,
      createdAt: now,
      updatedAt: now
    };
    await put('projects', project);
    state.projects.unshift(project);
    await timeline.record(project.id, 'project.created', `创建项目「${project.name}」`);
    return project;
  },

  async update(id: string, patch: Partial<Pick<Project, 'name' | 'description' | 'type' | 'status' | 'cover'>>): Promise<void> {
    const db = await getDB();
    const tx = db.transaction('projects', 'readwrite');
    const project: Project | undefined = await tx.store.get(id);
    if (!project) {
      await tx.done;
      throw new Error('项目已不存在，请返回项目列表');
    }
    const updated = { ...patch, updatedAt: nowISO() };
    await Promise.all([tx.store.put({ ...project, ...updated }), tx.done]);
    const active = state.projects.find((p) => p.id === id);
    if (active) Object.assign(active, updated);
  },

  async archive(id: string): Promise<void> {
    await projects.update(id, { status: 'Archived' });
  },

  async destroy(id: string): Promise<void> {
    const db = await getDB();
    const projectStores = ['pages', 'pageDocs', 'annotations', 'memories', 'releases', 'timeline', 'modules', 'knowledge', 'specs', 'patches', 'conversations'] as const;
    const tx = db.transaction([...projectStores, 'revisions', 'releasePages', 'comments', 'messages', 'projects'], 'readwrite');
    async function deleteByIndex(storeName: string, index: string, key: IDBValidKey) {
      const store = tx.objectStore(storeName);
      const keys = await store.index(index).getAllKeys(key);
      await Promise.all(keys.map((recordId) => store.delete(recordId)));
      return keys;
    }
    const [pageIds, , annotationIds, , releaseIds, , , , , , conversationIds] = await Promise.all(
      projectStores.map((store) => deleteByIndex(store, 'projectId', id))
    );
    await Promise.all([
      ...pageIds.map((pageId) => deleteByIndex('revisions', 'pageId', pageId)),
      ...releaseIds.map((releaseId) => deleteByIndex('releasePages', 'releaseId', releaseId)),
      ...annotationIds.map((annotationId) => deleteByIndex('comments', 'annotationId', annotationId)),
      ...conversationIds.map((conversationId) => deleteByIndex('messages', 'conversationId', conversationId)),
      tx.objectStore('projects').delete(id)
    ]);
    await tx.done;
    state.projects = state.projects.filter((p) => p.id !== id);
    state.pages = state.pages.filter((p) => p.projectId !== id);
    state.pageDocs = state.pageDocs.filter((doc) => doc.projectId !== id);
    state.revisions = state.revisions.filter((r) => r.projectId !== id);
    state.annotations = state.annotations.filter((a) => a.projectId !== id);
    state.memories = state.memories.filter((m) => m.projectId !== id);
    state.releases = state.releases.filter((r) => r.projectId !== id);
    state.releasePages = state.releasePages.filter((page) => !releaseIds.includes(page.releaseId));
    state.comments = state.comments.filter((comment) => !annotationIds.includes(comment.annotationId));
    state.conversations = state.conversations.filter((conversation) => conversation.projectId !== id);
    state.messages = state.messages.filter((message) => !conversationIds.includes(message.conversationId));
    state.modules = state.modules.filter((module) => module.projectId !== id);
    state.knowledge = state.knowledge.filter((doc) => doc.projectId !== id);
    state.specs = state.specs.filter((spec) => spec.projectId !== id);
    state.patches = state.patches.filter((patch) => patch.projectId !== id);
    state.timeline = state.timeline.filter((t) => t.projectId !== id);
  }
};

/* ==================== Pages ==================== */

export interface DraftChange {
  pageId: string;
  before: string;
  after: string;
  documentation?: { before: import('@/types').PageDocument | null; after: import('@/types').PageDocument | null };
}

export const pages = {
  async load(projectId: string): Promise<void> {
    const [list, revs, anns, rels, relPages, mems, events, convs] = await Promise.all([
      all<Page>('pages'),
      all<Revision>('revisions'),
      all<any>('annotations'),
      all<Release>('releases'),
      all<ReleasePage>('releasePages'),
      all<any>('memories'),
      all<TimelineEvent>('timeline'),
      all<any>('conversations')
    ]);
    state.pages = list.filter((p) => p.projectId === projectId).sort((a, b) => a.sortOrder - b.sortOrder);
    state.revisions = revs.filter((r) => r.projectId === projectId);
    state.annotations = anns.filter((a: any) => a.projectId === projectId);
    state.releases = rels.filter((r) => r.projectId === projectId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const relIds = new Set(state.releases.map((r) => r.id));
    state.releasePages = relPages.filter((rp) => relIds.has(rp.releaseId));
    state.memories = mems.filter((m: any) => m.projectId === projectId);
    state.timeline = events
      .filter((e) => e.projectId === projectId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    state.conversations = convs.filter((c: any) => c.projectId === projectId);
    await pageDocuments.load(projectId);
  },

  async create(input: { projectId: string; name: string; html?: string; moduleId?: string | null; path?: string }): Promise<Page> {
    const now = nowISO();
    const html = ensureElementIds(input.html ?? '');
    const page: Page = {
      id: uid('page'),
      projectId: input.projectId,
      moduleId: input.moduleId ?? null,
      name: input.name,
      path: input.path ?? '/' + (input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || uid('p')),
      draftHtml: html,
      draftUpdatedAt: now,
      sortOrder: state.pages.length,
      currentRevisionId: null,
      createdAt: now,
      updatedAt: now
    };
    await put('pages', page);
    state.pages.push(page);
    if (html) {
      await revisions.create(page.id, { html, message: '初始版本', source: 'import' });
    }
    await timeline.record(input.projectId, 'page.created', `创建页面「${page.name}」`, page.id);
    return page;
  },

  async saveDraft(pageId: string, html: string): Promise<void> {
    const db = await getDB();
    const tx = db.transaction('pages', 'readwrite');
    const page: Page | undefined = await tx.store.get(pageId);
    if (!page || page.draftHtml === html) {
      await tx.done;
      return;
    }
    const now = nowISO();
    const draft = { draftHtml: html, draftUpdatedAt: now, updatedAt: now };
    await Promise.all([tx.store.put({ ...page, ...draft }), tx.done]);
    const active = state.pages.find((p) => p.id === pageId);
    if (active) Object.assign(active, draft);
  },

  async applyDraftChanges(projectId: string, changes: DraftChange[]): Promise<void> {
    if (!changes.length) return;
    const db = await getDB();
    const tx = db.transaction(['pages', 'pageDocs'], 'readwrite');
    const pageStore = tx.objectStore('pages');
    const documentStore = tx.objectStore('pageDocs');
    const originals = await Promise.all(changes.map((change) => pageStore.get(change.pageId) as Promise<Page | undefined>));
    if (originals.some((page, index) => page?.projectId !== projectId || page.draftHtml !== changes[index].before)) {
      await tx.done;
      throw new Error('有页面的草稿已更新，请重新预览变更。');
    }
    const documents = await Promise.all(changes.map(change => documentStore.index('pageId').get(change.pageId)));
    if (changes.some((change, index) => change.documentation &&
        JSON.stringify(documents[index] ?? null) !== JSON.stringify(change.documentation.before))) {
      await tx.done;
      throw new Error('说明文档已更新，请重新执行同步。');
    }
    const now = nowISO();
    const updated = originals.map((page, index) => ({
      ...page!, draftHtml: changes[index].after, draftUpdatedAt: now, updatedAt: now
    }));
    await Promise.all([...updated.map((page) => pageStore.put(page)), ...changes.flatMap<Promise<unknown>>(change => {
      if (!change.documentation) return [];
      const after = change.documentation.after;
      return after ? [documentStore.put(JSON.parse(JSON.stringify(after)))]
        : change.documentation.before ? [documentStore.delete(change.documentation.before.id)] : [];
    }), tx.done]);
    for (const page of updated) {
      const active = state.pages.find((item) => item.id === page.id);
      if (active) Object.assign(active, page);
    }
    for (const change of changes) {
      if (!change.documentation) continue;
      state.pageDocs = state.pageDocs.filter(doc => doc.pageId !== change.pageId);
      if (change.documentation.after) state.pageDocs.push(JSON.parse(JSON.stringify(change.documentation.after)));
    }
  },

  async rename(pageId: string, name: string): Promise<void> {
    const page = state.pages.find((p) => p.id === pageId);
    if (!page) return;
    page.name = name;
    page.updatedAt = nowISO();
    await put('pages', page);
  },

  async destroy(pageId: string): Promise<void> {
    const page = state.pages.find((p) => p.id === pageId);
    if (!page) return;
    const revs = state.revisions.filter((r) => r.pageId === pageId);
    for (const r of revs) await remove('revisions', r.id);
    for (const a of state.annotations.filter((x) => x.pageId === pageId)) await remove('annotations', a.id);
    for (const doc of state.pageDocs.filter((item) => item.pageId === pageId)) await remove('pageDocs', doc.id);
    await remove('pages', pageId);
    state.pages = state.pages.filter((p) => p.id !== pageId);
    state.revisions = state.revisions.filter((r) => r.pageId !== pageId);
    state.annotations = state.annotations.filter((a) => a.pageId !== pageId);
    state.pageDocs = state.pageDocs.filter((doc) => doc.pageId !== pageId);
    await timeline.record(page.projectId, 'page.deleted', `删除页面「${page.name}」`, null);
  },

  async moveBefore(pageId: string, targetId: string): Promise<void> {
    const page = state.pages.find(page => page.id === pageId);
    const target = state.pages.find(page => page.id === targetId);
    if (!page || !target || page.projectId !== target.projectId || pageId === targetId) return;
    const ordered = state.pages.filter(item => item.projectId === page.projectId).sort((a,b) => a.sortOrder - b.sortOrder);
    ordered.splice(ordered.findIndex(item => item.id === pageId), 1);
    ordered.splice(ordered.findIndex(item => item.id === targetId), 0, page);
    const db = await getDB();
    const tx = db.transaction('pages', 'readwrite');
    const saved = await Promise.all(ordered.map(item => tx.store.get(item.id)));
    if (saved.some(item => !item || item.projectId !== page.projectId)) { await tx.done; throw new Error('页面列表已变化，请重试'); }
    const updated = saved.map((item,index) => ({...item!,sortOrder:index}));
    await Promise.all([...updated.map(item => tx.store.put(item)), tx.done]);
    for (const item of updated) Object.assign(state.pages.find(page => page.id === item.id)!, item);
    state.pages.sort((a,b) => a.sortOrder - b.sortOrder);
  },

  async reorder(pageId: string, direction: -1 | 1): Promise<void> {
    const page = state.pages.find(item => item.id === pageId);
    if (!page) return;
    const ordered = state.pages.filter(item => item.projectId === page.projectId).sort((a,b) => a.sortOrder - b.sortOrder);
    const index = ordered.findIndex(item => item.id === pageId);
    const target = ordered[index + direction];
    if (!target) return;
    await pages.moveBefore(direction === -1 ? pageId : target.id, direction === -1 ? target.id : pageId);
  },

  currentHtml(pageId: string): string {
    return state.pages.find((p) => p.id === pageId)?.draftHtml ?? '';
  },

  currentRevision(pageId: string): Revision | null {
    const page = state.pages.find((p) => p.id === pageId);
    if (!page?.currentRevisionId) return null;
    return state.revisions.find((r) => r.id === page.currentRevisionId) ?? null;
  },

  pageRevisions(pageId: string): Revision[] {
    return state.revisions.filter((r) => r.pageId === pageId).sort((a, b) => b.version - a.version);
  },

  hasDraft(pageId: string): boolean {
    const page = state.pages.find((p) => p.id === pageId);
    if (!page) return false;
    const rev = pages.currentRevision(pageId);
    return rev ? rev.html !== page.draftHtml || JSON.stringify(rev.documentation ?? null) !== JSON.stringify(pageDocuments.forPage(pageId))
      : !!page.draftHtml.trim() || !!pageDocuments.forPage(pageId);
  }
};

/* ==================== Revisions ==================== */

export const revisions = {
  async rename(id: string, message: string): Promise<void> {
    if (!message.trim()) throw new Error('请填写版本名称');
    const db = await getDB();
    const tx = db.transaction('revisions', 'readwrite');
    const revision = await tx.store.get(id);
    if (!revision) { await tx.done; throw new Error('版本不存在'); }
    await Promise.all([tx.store.put({...revision, message: message.trim()}), tx.done]);
    const local = state.revisions.find(item => item.id === id);
    if (local) local.message = message.trim();
  },
  async create(
    pageId: string,
    input: { html: string; message: string; source?: Revision['source']; documentation?: PageDocument | null }
  ): Promise<Revision> {
    const db = await getDB();
    const tx = db.transaction(['pages', 'pageDocs', 'revisions', 'timeline'], 'readwrite');
    const pageStore = tx.objectStore('pages');
    const revisionStore = tx.objectStore('revisions');
    const page = await pageStore.get(pageId);
    if (!page) {
      await tx.done;
      throw new Error('页面不存在');
    }
    const existing = await revisionStore.index('pageId').getAll(pageId);
    const documentStore = tx.objectStore('pageDocs');
    const currentDocument = await documentStore.index('pageId').get(pageId);
    const documentation: PageDocument | null = input.documentation === undefined
      ? currentDocument ?? null : input.documentation ? JSON.parse(JSON.stringify(input.documentation)) : null;
    const previous = existing.sort((a, b) => b.version - a.version)[0];
    const version = (previous?.version ?? 0) + 1;
    const createdAt = nowISO();
    const rev: Revision = {
      id: uid('rev'),
      pageId,
      projectId: page.projectId,
      version,
      versionLabel: nextVersionLabel(previous?.versionLabel),
      message: input.message,
      source: input.source ?? 'manual',
      authorId: state.currentUser?.id ?? null,
      authorName: state.currentUser?.name ?? '未知',
      html: input.html,
      documentation,
      createdAt
    };
    const updatedPage: Page = {
      ...page,
      currentRevisionId: rev.id,
      draftHtml: input.html,
      draftUpdatedAt: createdAt,
      updatedAt: createdAt
    };
    const event = createTimelineEvent(
      page.projectId,
      'revision.created',
      `页面「${page.name}」创建版本 ${rev.versionLabel}`,
      pageId,
      { revisionId: rev.id, message: rev.message },
      input.source === 'ai' ? 'ai' : 'user',
      createdAt
    );
    await Promise.all([
      revisionStore.put(rev),
      pageStore.put(updatedPage),
      ...(input.documentation !== undefined
        ? documentation ? [documentStore.put(documentation)] : currentDocument ? [documentStore.delete(currentDocument.id)] : []
        : []),
      tx.objectStore('timeline').put(event)
    ]);
    await tx.done;

    const activePage = state.pages.find((item) => item.id === pageId);
    if (activePage) Object.assign(activePage, updatedPage);
    if (input.documentation !== undefined) {
      state.pageDocs = state.pageDocs.filter(doc => doc.pageId !== pageId);
      if (documentation) state.pageDocs.push(JSON.parse(JSON.stringify(documentation)));
    }
    state.revisions.push(rev);
    state.timeline.unshift(event);
    return rev;
  },

  async restore(pageId: string, revisionId: string): Promise<Revision> {
    const rev = await get<Revision>('revisions', revisionId);
    if (!rev || rev.pageId !== pageId) throw new Error('该页面的版本不存在');
    return revisions.create(pageId, {
      html: rev.html,
      documentation: rev.documentation,
      message: `恢复到 ${rev.versionLabel}`,
      source: 'restore'
    });
  }
};

/* ==================== Releases ==================== */

export const releases = {
  async publish(input: {
    projectId: string;
    version: string;
    name: string;
    description?: string;
    pageIds?: string[];
    includeDrafts?: boolean;
    source?: 'manual' | 'ai';
  }): Promise<Release> {
    const source = input.source ?? 'manual';
    const includeDrafts = input.includeDrafts ?? true;
    const db = await getDB();
    const tx = db.transaction(['pages', 'pageDocs', 'revisions', 'releases', 'releasePages', 'projects', 'timeline'], 'readwrite');
    const pageStore = tx.objectStore('pages');
    const pageDocStore = tx.objectStore('pageDocs');
    const revisionStore = tx.objectStore('revisions');
    const releaseStore = tx.objectStore('releases');
    const releasePageStore = tx.objectStore('releasePages');
    const projectStore = tx.objectStore('projects');
    const timelineStore = tx.objectStore('timeline');

    const [project, existingReleases] = await Promise.all([
      projectStore.get(input.projectId),
      releaseStore.index('projectId').getAll(input.projectId)
    ]);
    if (!project) {
      await tx.done;
      throw new Error('项目不存在');
    }
    if (existingReleases.some((release) => release.version.trim().toLocaleLowerCase() === input.version.trim().toLocaleLowerCase())) {
      await tx.done;
      throw new Error('该项目已存在相同版本号');
    }

    const requestedPageIds = input.pageIds
      ? [...new Set(input.pageIds)]
      : state.pages.filter((page) => page.projectId === input.projectId).map((page) => page.id);
    if (!requestedPageIds.length) {
      await tx.done;
      throw new Error('至少选择一个页面');
    }
    const selectedPages = await Promise.all(requestedPageIds.map((id) => pageStore.get(id)));
    if (selectedPages.some((page) => !page || page.projectId !== input.projectId)) {
      await tx.done;
      throw new Error('所选页面已不存在或不属于当前项目');
    }
    const validPages = selectedPages as Page[];
    const revisionsByPage = await Promise.all(validPages.map((page) => revisionStore.index('pageId').getAll(page.id)));
    const docsByPage = await Promise.all(validPages.map((page) => pageDocStore.index('pageId').get(page.id)));
    const pagesWithoutSnapshot = validPages.filter((page, index) => {
      const existing = revisionsByPage[index].sort((a, b) => b.version - a.version);
      const current = existing.find((item) => item.id === page.currentRevisionId) ?? existing[0];
      const willSaveDraft = includeDrafts && page.draftHtml !== (current?.html ?? '');
      return !current && !willSaveDraft;
    });
    if (pagesWithoutSnapshot.length) {
      await tx.done;
      throw new Error(`页面「${pagesWithoutSnapshot[0].name}」没有可发布的内容`);
    }
    const now = nowISO();
    const user = state.currentUser;
    const release: Release = {
      id: uid('rel'),
      projectId: input.projectId,
      version: input.version.trim(),
      name: input.name,
      description: input.description ?? '',
      status: 'Published',
      createdBy: user?.id ?? 'system',
      createdByName: user?.name ?? '系统',
      createdAt: now
    };
    const newRevisions: Revision[] = [];
    const updatedPages: Page[] = [];
    const snapshots: ReleasePage[] = [];

    validPages.forEach((page, index) => {
      const existing = revisionsByPage[index].sort((a, b) => b.version - a.version);
      let revision = existing.find((item) => item.id === page.currentRevisionId) ?? existing[0];
      if (includeDrafts && (page.draftHtml !== (revision?.html ?? '') ||
          JSON.stringify(docsByPage[index] ?? null) !== JSON.stringify(revision?.documentation ?? null))) {
        const version = (existing[0]?.version ?? 0) + 1;
        const created: Revision = {
          id: uid('rev'),
          pageId: page.id,
          projectId: page.projectId,
          version,
          versionLabel: nextVersionLabel(existing[0]?.versionLabel),
          message: source === 'ai' ? 'AI 发布前存档' : '发布前存档',
          source,
          authorId: user?.id ?? null,
          authorName: user?.name ?? '未知',
          html: page.draftHtml,
          documentation: docsByPage[index] ?? null,
          createdAt: now
        };
        newRevisions.push(created);
        const updatedPage = { ...page, currentRevisionId: created.id, draftUpdatedAt: now, updatedAt: now };
        updatedPages.push(updatedPage);
        revision = created;
      }
      if (!revision) throw new Error(`页面「${page.name}」没有可发布的已保存版本`);
      const document = includeDrafts ? docsByPage[index] : revision.documentation === undefined
        ? docsByPage[index]?.htmlSignature && docsByPage[index].htmlSignature !== businessSignature(revision.html) ? null : docsByPage[index]
        : revision.documentation;
      snapshots.push({
        id: uid('relp'),
        releaseId: release.id,
        pageId: page.id,
        revisionId: revision.id,
        pageName: page.name,
        versionLabel: revision.versionLabel,
        html: revision.html,
        documentation: document?.markdown,
        documentBindings: document?.bindings
      });
    });

    const updatedProject = { ...project, status: 'Released' as ProjectStatus, updatedAt: now };
    const event = createTimelineEvent(input.projectId, 'release.published', `发布项目版本 ${release.version}`, null, {
      releaseId: release.id,
      version: release.version,
      pageCount: snapshots.length,
      pageIds: snapshots.map((snapshot) => snapshot.pageId)
    }, source === 'ai' ? 'ai' : 'user', now);
    await Promise.all([
      releaseStore.put(release),
      ...snapshots.map((snapshot) => releasePageStore.put(snapshot)),
      ...newRevisions.map((revision) => revisionStore.put(revision)),
      ...updatedPages.map((page) => pageStore.put(page)),
      projectStore.put(updatedProject),
      timelineStore.put(event)
    ]);
    await tx.done;

    state.releases.unshift(release);
    state.releasePages.push(...snapshots);
    state.revisions.push(...newRevisions);
    for (const page of updatedPages) {
      const active = state.pages.find((item) => item.id === page.id);
      if (active) Object.assign(active, page);
    }
    const activeProject = state.projects.find((item) => item.id === input.projectId);
    if (activeProject) Object.assign(activeProject, updatedProject);
    state.timeline.unshift(event);
    void dispatchWebhooks('release.published', {
      projectId: input.projectId,
      releaseId: release.id,
      version: release.version,
      name: release.name
    });
    if (savedLatestReview(input.projectId)?.ready) {
      try {
        const review = await createReview({
          format: 'productspace-share-v1',
          projectName: project.name,
          release: {id:release.id,name:release.name,version:release.version,createdAt:release.createdAt},
          pages: snapshots
        });
        await updateLatestReview(input.projectId, review);
      } catch {
        toast('error', '版本已发布，最新链接尚未更新。请在分享窗口点击“更新为最新发布”重试。');
      }
    }
    return release;
  },

  async restoreRelease(projectId: string, releaseId: string): Promise<void> {
    const db = await getDB();
    const tx = db.transaction(['pages', 'pageDocs', 'revisions', 'releases', 'releasePages', 'timeline'], 'readwrite');
    const release = await tx.objectStore('releases').get(releaseId);
    if (!release || release.projectId !== projectId) {
      await tx.done;
      throw new Error('发布版本不存在');
    }
    const snapshots = await tx.objectStore('releasePages').index('releaseId').getAll(releaseId);
    if (!snapshots.length) {
      await tx.done;
      throw new Error('该发布版本没有页面快照');
    }
    const pageStore = tx.objectStore('pages');
    const revisionStore = tx.objectStore('revisions');
    const pagesToRestore = await Promise.all(snapshots.map((snapshot) => pageStore.get(snapshot.pageId)));
    if (pagesToRestore.some((page) => !page || page.projectId !== projectId)) {
      await tx.done;
      throw new Error('发布快照中的页面已不存在');
    }
    const validPages = pagesToRestore as Page[];
    const revisionsByPage = await Promise.all(validPages.map((page) => revisionStore.index('pageId').getAll(page.id)));
    const documentStore = tx.objectStore('pageDocs');
    const currentDocuments = await Promise.all(validPages.map(page => documentStore.index('pageId').get(page.id)));
    const restoredDocuments = snapshots.map(snapshot => pageDocuments.fromSnapshot(snapshot, projectId));
    const now = nowISO();
    const newRevisions: Revision[] = [];
    const updatedPages: Page[] = [];
    const revisionEvents: TimelineEvent[] = [];

    snapshots.forEach((snapshot, index) => {
      const page = validPages[index];
      const existing = revisionsByPage[index].sort((a, b) => b.version - a.version);
      const created: Revision = {
        id: uid('rev'),
        pageId: page.id,
        projectId,
        version: (existing[0]?.version ?? 0) + 1,
        versionLabel: nextVersionLabel(existing[0]?.versionLabel),
        message: `恢复到发布版本 ${release.version}`,
        source: 'restore',
        authorId: state.currentUser?.id ?? null,
        authorName: state.currentUser?.name ?? '未知',
        html: snapshot.html,
        documentation: restoredDocuments[index],
        createdAt: now
      };
      newRevisions.push(created);
      updatedPages.push({ ...page, currentRevisionId: created.id, draftHtml: snapshot.html, draftUpdatedAt: now, updatedAt: now });
      revisionEvents.push(createTimelineEvent(
        projectId,
        'revision.created',
        `页面「${page.name}」创建版本 ${created.versionLabel}`,
        page.id,
        { revisionId: created.id, message: created.message },
        'user',
        now
      ));
    });
    const restoredEvent = createTimelineEvent(
      projectId,
      'release.restored',
      `回滚到发布版本 ${release.version}`,
      null,
      { releaseId, pageCount: snapshots.length },
      'user',
      now
    );
    await Promise.all([
      ...newRevisions.map((revision) => revisionStore.put(revision)),
      ...updatedPages.map((page) => pageStore.put(page)),
      ...restoredDocuments.flatMap<Promise<unknown>>((document, index) => document ? [documentStore.put(document)]
        : currentDocuments[index] ? [documentStore.delete(currentDocuments[index].id)] : []),
      ...[...revisionEvents, restoredEvent].map((event) => tx.objectStore('timeline').put(event))
    ]);
    await tx.done;

    state.revisions.push(...newRevisions);
    for (const page of updatedPages) {
      const active = state.pages.find((item) => item.id === page.id);
      if (active) Object.assign(active, page);
    }
    const restoredIds = new Set(validPages.map(page => page.id));
    state.pageDocs = state.pageDocs.filter(document => !restoredIds.has(document.pageId));
    state.pageDocs.push(...restoredDocuments.filter((document): document is PageDocument => !!document));
    state.timeline.unshift(restoredEvent, ...revisionEvents);
  }
};

/* ==================== Timeline ==================== */

export const timeline = {
  async record(
    projectId: string,
    type: string,
    title: string,
    pageId: string | null = null,
    payload: Record<string, unknown> = {},
    actorType: 'user' | 'ai' | 'system' = 'user'
  ): Promise<void> {
    const evt = createTimelineEvent(projectId, type, title, pageId, payload, actorType);
    await put('timeline', evt);
    state.timeline.unshift(evt);
  }
};

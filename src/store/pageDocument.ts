import { all, nowISO, put } from '@/db';
import type { DocumentBinding, PageDocument, ReleasePage } from '@/types';
import { state } from './state';
import { businessSignature, prepareDocument } from '@/lib/documentSections';

export const pageDocuments = {
  async load(projectId: string): Promise<void> {
    const rows = await all<PageDocument>('pageDocs');
    state.pageDocs = rows.filter(row => row.projectId === projectId);
  },

  forPage(pageId: string): PageDocument | null {
    return state.pageDocs.find(row => row.pageId === pageId) ?? null;
  },

  fromSnapshot(snapshot: ReleasePage, projectId: string): PageDocument | null {
    if (snapshot.documentation === undefined) return null;
    const current = pageDocuments.forPage(snapshot.pageId);
    const now = nowISO();
    return { id: current?.id ?? 'pagedoc_' + snapshot.pageId, pageId: snapshot.pageId, projectId,
      fileName: current?.fileName ?? snapshot.pageName + '.md',
      ...prepareDocument(snapshot.documentation, snapshot.documentBindings ?? []),
      htmlSignature: businessSignature(snapshot.html), createdAt: current?.createdAt ?? now, updatedAt: now };
  },

  async save(input: { pageId: string; fileName: string; markdown: string; bindings?: DocumentBinding[]; resetBindings?: boolean }): Promise<PageDocument> {
    const page = state.pages.find(item => item.id === input.pageId);
    if (!page) throw new Error('绑定的页面不存在');
    const existing = pageDocuments.forPage(page.id);
    const now = nowISO();
    const content = prepareDocument(input.markdown, input.resetBindings ? [] : input.bindings ?? existing?.bindings,
      input.resetBindings ? undefined : existing?.markdown);
    if (existing && input.fileName === existing.fileName && content.markdown === existing.markdown &&
        JSON.stringify(content.bindings) === JSON.stringify(existing.bindings ?? [])) return existing;
    const row: PageDocument = existing
      ? { ...existing, ...content, fileName: input.fileName,
          htmlSignature: content.markdown === existing.markdown ? existing.htmlSignature : businessSignature(page.draftHtml), updatedAt: now }
      : {
          id: 'pagedoc_' + page.id,
          projectId: page.projectId,
          pageId: page.id,
          fileName: input.fileName,
          ...content,
          htmlSignature: businessSignature(page.draftHtml),
          createdAt: now,
          updatedAt: now
        };
    await put('pageDocs', row);
    if (existing) Object.assign(existing, row);
    else state.pageDocs.push(row);
    return row;
  }
};

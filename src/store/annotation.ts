import { nowISO, put, remove, uid } from '@/db';
import type { Annotation, AnnotationComment, AnnotationStatus, AnnotationType } from '@/types';
import { timeline } from './project';
import { state } from './state';

export const annotations = {
  forPage(pageId: string): Annotation[] {
    return state.annotations
      .filter((a) => a.pageId === pageId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },

  openForPage(pageId: string): Annotation[] {
    return annotations.forPage(pageId).filter((a) => a.status === 'Open');
  },

  commentsFor(annotationId: string): AnnotationComment[] {
    return state.comments
      .filter((c) => c.annotationId === annotationId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },

  async create(input: {
    pageId: string;
    type: AnnotationType;
    target: 'element' | 'point';
    content: string;
    elementId?: string | null;
    elementSelector?: string | null;
    x?: number | null;
    y?: number | null;
    anchorRelX?: number | null;
    anchorRelY?: number | null;
    scope?: string | null;
    viewPath?: string[];
  }): Promise<Annotation> {
    const page = state.pages.find((p) => p.id === input.pageId);
    if (!page) throw new Error('页面不存在');
    const now = nowISO();
    const ann: Annotation = {
      id: uid('ann'),
      projectId: page.projectId,
      pageId: input.pageId,
      type: input.type,
      target: input.target,
      elementId: input.elementId ?? null,
      elementSelector: input.elementSelector ?? null,
      x: input.x ?? null,
      y: input.y ?? null,
      anchorRelX: input.anchorRelX ?? null,
      anchorRelY: input.anchorRelY ?? null,
      scope: input.scope ?? null,
      viewPath: input.viewPath ?? [],
      content: input.content,
      status: 'Open',
      authorId: state.currentUser!.id,
      authorName: state.currentUser!.name,
      revisionId: page.currentRevisionId,
      createdAt: now,
      updatedAt: now
    };
    await put('annotations', ann);
    state.annotations.push(ann);
    await timeline.record(page.projectId, 'annotation.created', `添加${ann.target === 'element' ? '元素' : '位置'}批注`, page.id, {
      annotationId: ann.id,
      type: ann.type
    });
    return ann;
  },

  async update(id: string, patch: Partial<Pick<Annotation, 'content' | 'type' | 'status'>>): Promise<void> {
    const ann = state.annotations.find((a) => a.id === id);
    if (!ann) return;
    const statusChanged = patch.status && patch.status !== ann.status;
    Object.assign(ann, patch, { updatedAt: nowISO() });
    await put('annotations', ann);
    if (statusChanged) {
      await timeline.record(
        ann.projectId,
        ann.status === 'Resolved' ? 'annotation.resolved' : 'annotation.reopened',
        `${ann.status === 'Resolved' ? '解决' : '重新打开'}批注`,
        ann.pageId,
        { annotationId: ann.id }
      );
    }
  },

  async resolve(id: string): Promise<void> {
    await annotations.update(id, { status: 'Resolved' });
  },

  async reopen(id: string): Promise<void> {
    await annotations.update(id, { status: 'Open' });
  },

  async destroy(id: string): Promise<void> {
    const ann = state.annotations.find((a) => a.id === id);
    if (!ann) return;
    for (const c of state.comments.filter((x) => x.annotationId === id)) await remove('comments', c.id);
    state.comments = state.comments.filter((c) => c.annotationId !== id);
    await remove('annotations', id);
    state.annotations = state.annotations.filter((a) => a.id !== id);
  },

  async addComment(annotationId: string, content: string): Promise<AnnotationComment> {
    const comment: AnnotationComment = {
      id: uid('cmt'),
      annotationId,
      authorId: state.currentUser!.id,
      authorName: state.currentUser!.name,
      content,
      createdAt: nowISO()
    };
    await put('comments', comment);
    state.comments.push(comment);
    return comment;
  },

  stats(projectId: string) {
    const list = state.annotations.filter((a) => a.projectId === projectId);
    return {
      total: list.length,
      open: list.filter((a) => a.status === 'Open').length,
      resolved: list.filter((a) => a.status === 'Resolved').length
    };
  },

  byType(projectId: string, type: AnnotationType): Annotation[] {
    return state.annotations.filter((a) => a.projectId === projectId && a.type === type);
  }
};

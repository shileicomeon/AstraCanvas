import { all, nowISO, put, remove, uid } from '@/db';
import type { FeatureSpec } from '@/types';
import { state } from './state';

/** 功能说明：按「页面 + 元素」唯一，一个元素只有一条说明 */
export const specs = {
  async load(): Promise<void> {
    const list = await all<FeatureSpec>('specs');
    state.specs = list.filter((s) => state.projects.some((p) => p.id === s.projectId));
  },

  forPage(pageId: string): FeatureSpec[] {
    return state.specs.filter((s) => s.pageId === pageId).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  },

  byElement(pageId: string, elementId: string): FeatureSpec | null {
    return state.specs.find((s) => s.pageId === pageId && s.elementId === elementId) ?? null;
  },

  forProject(projectId: string): FeatureSpec[] {
    return state.specs.filter((s) => s.projectId === projectId);
  },

  async upsert(input: {
    pageId: string;
    elementId: string;
    title: string;
    content: string;
  }): Promise<FeatureSpec> {
    const page = state.pages.find((p) => p.id === input.pageId);
    if (!page) throw new Error('页面不存在');
    const now = nowISO();
    const existing = specs.byElement(input.pageId, input.elementId);
    if (existing) {
      existing.title = input.title;
      existing.content = input.content;
      existing.updatedAt = now;
      await put('specs', existing);
      return existing;
    }
    const row: FeatureSpec = {
      id: uid('spec'),
      projectId: page.projectId,
      pageId: input.pageId,
      elementId: input.elementId,
      title: input.title,
      content: input.content,
      createdAt: now,
      updatedAt: now
    };
    await put('specs', row);
    state.specs.push(row);
    return row;
  },

  async destroy(id: string): Promise<void> {
    await remove('specs', id);
    state.specs = state.specs.filter((s) => s.id !== id);
  }
};

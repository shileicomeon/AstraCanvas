import { all, nowISO, put, remove, uid } from '@/db';
import type { PagePatch } from '@/types';
import { state } from './state';

export const patches = {
  async load(): Promise<void> {
    state.patches = await all<PagePatch>('patches');
  },

  forPage(pageId: string): PagePatch[] {
    return state.patches.filter((p) => p.pageId === pageId);
  },

  /** 同一个元素只保留一条：指纹相同就原地更新 */
  async upsert(input: { projectId: string; pageId: string; sig: string; style: string }): Promise<PagePatch> {
    const existing = state.patches.find((p) => p.pageId === input.pageId && p.sig === input.sig);
    if (existing) {
      existing.style = input.style;
      existing.updatedAt = nowISO();
      await put('patches', existing);
      return existing;
    }
    const row: PagePatch = {
      id: uid('ptc'),
      projectId: input.projectId,
      pageId: input.pageId,
      sig: input.sig,
      style: input.style,
      createdAt: nowISO(),
      updatedAt: nowISO()
    };
    await put('patches', row);
    state.patches.push(row);
    return row;
  },

  async destroy(id: string): Promise<void> {
    await remove('patches', id);
    state.patches = state.patches.filter((p) => p.id !== id);
  }
};

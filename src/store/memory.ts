import { nowISO, put, remove, uid } from '@/db';
import type { Memory, MemoryLayer, MemoryStatus } from '@/types';
import { timeline } from './project';
import { state } from './state';

const memorySegmenter = new Intl.Segmenter('zh', { granularity: 'word' });

export const memories = {
  forProject(projectId: string): Memory[] {
    return state.memories
      .filter((m) => m.projectId === projectId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },

  confirmed(projectId: string, layer?: MemoryLayer): Memory[] {
    return memories
      .forProject(projectId)
      .filter((m) => m.status === 'Confirmed' && (!layer || m.layer === layer));
  },

  candidates(projectId: string): Memory[] {
    return memories.forProject(projectId).filter((m) => m.status === 'Candidate');
  },

  async create(input: {
    projectId: string;
    pageId?: string | null;
    layer: MemoryLayer;
    type: string;
    content: string;
    status?: MemoryStatus;
    source?: string;
  }): Promise<Memory> {
    const now = nowISO();
    const mem: Memory = {
      id: uid('mem'),
      workspaceId: state.activeWorkspaceId ?? '',
      projectId: input.projectId,
      pageId: input.pageId ?? null,
      layer: input.layer,
      type: input.type,
      content: input.content,
      status: input.status ?? 'Candidate',
      source: input.source ?? 'manual',
      createdBy: state.currentUser?.id ?? '',
      confirmedBy: input.status === 'Confirmed' ? state.currentUser?.id ?? '' : null,
      supersededBy: null,
      createdAt: now,
      updatedAt: now
    };
    await put('memories', mem);
    state.memories.push(mem);
    return mem;
  },

  async confirm(id: string): Promise<void> {
    const mem = state.memories.find((m) => m.id === id);
    if (!mem) return;
    mem.status = 'Confirmed';
    mem.confirmedBy = state.currentUser?.id ?? '';
    mem.updatedAt = nowISO();
    await put('memories', mem);
    await timeline.record(mem.projectId, 'memory.confirmed', `确认记忆：${mem.content.slice(0, 30)}`, mem.pageId, {
      memoryId: mem.id
    });
  },

  async supersede(id: string, byMemoryId: string): Promise<void> {
    const mem = state.memories.find((m) => m.id === id);
    if (!mem) return;
    mem.status = 'Superseded';
    mem.supersededBy = byMemoryId;
    mem.updatedAt = nowISO();
    await put('memories', mem);
  },

  async archive(id: string): Promise<void> {
    const mem = state.memories.find((m) => m.id === id);
    if (!mem) return;
    mem.status = 'Archived';
    mem.updatedAt = nowISO();
    await put('memories', mem);
  },

  async update(id: string, content: string, pageId?: string): Promise<void> {
    const mem = state.memories.find((m) => m.id === id);
    if (!mem) return;
    mem.content = content;
    if (pageId !== undefined) mem.pageId = pageId;
    mem.updatedAt = nowISO();
    await put('memories', mem);
  },

  async destroy(id: string): Promise<void> {
    await remove('memories', id);
    state.memories = state.memories.filter((m) => m.id !== id);
  },

  applicable(projectId: string, pageId?: string | null): Memory[] {
    return memories.confirmed(projectId).filter(memory =>
      memory.pageId ? memory.pageId === pageId : memory.layer !== 'Page');
  },

  search(projectId: string, query: string, limit = 8, pageId?: string | null): Memory[] {
    const normalized = query.trim().toLowerCase();
    const terms = [...new Set(Array.from(memorySegmenter.segment(normalized))
      .filter(term => term.isWordLike && term.segment.length > 1)
      .map(term => term.segment))];
    const pool = memories.applicable(projectId, pageId);
    if (!normalized) return pool.slice(0, limit);
    const scored = pool.map(memory => {
      const text = (memory.content + ' ' + memory.type).toLowerCase();
      const exact = text.includes(normalized) ? 4 : 0;
      const score = terms.reduce((total, term) => total + (text.includes(term) ? 1 : 0), exact);
      return { memory, score };
    });
    return scored.filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(item => item.memory);
  },

  contextRules(projectId: string, pageId: string | null | undefined, query: string): Memory[] {
    const pool = memories.applicable(projectId, pageId);
    const pageRules = pageId ? pool.filter(memory => memory.pageId === pageId) : [];
    const projectRules = pool.filter(memory => !memory.pageId && memory.layer === 'Project');
    const relevant = query.trim() ? memories.search(projectId, query, 6, pageId) : [];
    return [...new Map([
      ...pageRules.slice(0, 2),
      ...projectRules.slice(0, 2),
      ...relevant
    ].map(memory => [memory.id, memory])).values()].slice(0, 6);
  }
};

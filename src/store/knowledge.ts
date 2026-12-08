import { all, nowISO, put, remove, uid } from '@/db';
import type { KnowledgeDoc } from '@/types';
import { state } from './state';

/**
 * 外部知识库：把 PRD / 接口文档 / 竞品分析等长文本切片存放，
 * AI 用关键词检索命中片段（不整篇塞进 prompt，省 token）。
 */
const CHUNK = 1200;
const OVERLAP = 150;

export interface KnowledgeHit {
  docId: string;
  title: string;
  source: KnowledgeDoc['source'];
  score: number;
  chunk: string;
}

function chunkText(text: string): string[] {
  const clean = text.replace(/\r\n/g, '\n').trim();
  if (clean.length <= CHUNK) return clean ? [clean] : [];
  const out: string[] = [];
  let i = 0;
  while (i < clean.length) {
    out.push(clean.slice(i, i + CHUNK));
    if (i + CHUNK >= clean.length) break;
    i += CHUNK - OVERLAP;
  }
  return out;
}

export const knowledge = {
  async load(): Promise<void> {
    try {
      state.knowledge = await all<KnowledgeDoc>('knowledge');
    } catch {
      state.knowledge = [];
    }
  },

  all(projectId?: string | null): KnowledgeDoc[] {
    return state.knowledge
      .filter((d) => !projectId || d.projectId === null || d.projectId === projectId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },

  async create(input: {
    projectId?: string | null;
    title: string;
    content: string;
    source?: KnowledgeDoc['source'];
    url?: string | null;
    tags?: string[];
  }): Promise<KnowledgeDoc> {
    const now = nowISO();
    const doc: KnowledgeDoc = {
      id: uid('kb'),
      projectId: input.projectId ?? null,
      title: input.title.trim() || '未命名文档',
      source: input.source ?? 'paste',
      url: input.url ?? null,
      content: input.content,
      chars: input.content.length,
      tags: input.tags ?? [],
      createdAt: now,
      updatedAt: now
    };
    await put('knowledge', doc);
    state.knowledge.push(doc);
    return doc;
  },

  async update(id: string, patch: Partial<Pick<KnowledgeDoc, 'title' | 'content' | 'tags'>>): Promise<void> {
    const doc = state.knowledge.find((d) => d.id === id);
    if (!doc) return;
    if (patch.title !== undefined) doc.title = patch.title;
    if (patch.content !== undefined) {
      doc.content = patch.content;
      doc.chars = patch.content.length;
    }
    if (patch.tags) doc.tags = patch.tags;
    doc.updatedAt = nowISO();
    await put('knowledge', doc);
  },

  async destroy(id: string): Promise<void> {
    await remove('knowledge', id);
    state.knowledge = state.knowledge.filter((d) => d.id !== id);
  },

  /** 关键词检索：命中片段级打分，同一文档只返回最高分片段 */
  search(query: string, projectId?: string | null, limit = 6): KnowledgeHit[] {
    const docs = knowledge.all(projectId);
    const raw = String(query ?? '').toLowerCase();
    const words = raw.split(/[\s，。,.、;；:：()（）\[\]【】、·\-—"'“”‘’《》<>!?！？]+/).filter((t) => t.length > 1);
    // 中文没有空格：整句切不开时用二元组（bigram）兜底，否则永远命中不了
    const cjk = raw.replace(/[^\u4e00-\u9fa5]/g, '');
    const bigrams: string[] = [];
    for (let i = 0; i + 1 < cjk.length; i++) bigrams.push(cjk.slice(i, i + 2));
    const terms = [...new Set([...words, ...bigrams])].slice(0, 40);
    if (!terms.length) {
      return docs.slice(0, limit).map((d) => ({ docId: d.id, title: d.title, source: d.source, score: 0, chunk: d.content.slice(0, CHUNK) }));
    }
    const hits: KnowledgeHit[] = [];
    for (const doc of docs) {
      let best: { score: number; chunk: string } | null = null;
      for (const chunk of chunkText(doc.content)) {
        const lower = chunk.toLowerCase();
        const titleHit = terms.reduce((acc, t) => acc + (doc.title.toLowerCase().includes(t) ? 3 : 0), 0);
        const bodyHit = terms.reduce((acc, t) => acc + (lower.split(t).length - 1), 0);
        const score = titleHit + bodyHit;
        if (score > 0 && (!best || score > best.score)) best = { score, chunk };
      }
      if (best) hits.push({ docId: doc.id, title: doc.title, source: doc.source, score: best.score, chunk: best.chunk });
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
  }
};

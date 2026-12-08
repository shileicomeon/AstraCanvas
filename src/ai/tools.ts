import type { Annotation, Memory, Page, Project, Revision } from '@/types';
import { annotations } from '@/store/annotation';
import { memories } from '@/store/memory';
import { pages, releases, revisions, timeline } from '@/store/project';
import { knowledge as knowledgeStore } from '@/store/knowledge';
import { getCanvas } from '@/editor/canvasBus';
import type { CanvasMark, CanvasMatch, CanvasOperation } from '@/editor/canvasBus';
import { sanitizeForPreview } from '@/editor/sanitize';
import { state } from '@/store/state';
import { editTarget, removeButton, serializePage } from './pageEdit';
import { uid } from '@/db';
import { pageDocuments } from '@/store/pageDocument';
import { documentSections, prepareDocument } from '@/lib/documentSections';

/**
 * AI 工具系统 —— 与产品文档 5.3 一一对应。
 * 所有写操作都先落到草稿，不直接覆盖已发布版本。
 */

export interface ToolResult {
  ok: boolean;
  data?: unknown;
  error?: string;
  canvasOperation?: CanvasOperation;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  run: (args: Record<string, any>, draft?: DraftProposal, picked?: CanvasMatch) => Promise<ToolResult>;
}

export interface DraftProposal {
  pageId: string;
  before: string;
  after: string;
  marks?: CanvasMark[];
  fallback?: boolean;
  documentation?: { before: import('@/types').PageDocument | null; after: import('@/types').PageDocument | null };
}

const str = (description: string) => ({ type: 'string', description });
const num = (description: string) => ({ type: 'number', description });

function ok(data: unknown): ToolResult {
  return { ok: true, data };
}

function fail(error: string): ToolResult {
  return { ok: false, error };
}

/* ---------- 项目 / 页面 ---------- */

const projectGet: ToolDefinition = {
  name: 'project.get',
  description: '读取当前项目的基础信息、页面清单与统计。',
  parameters: { type: 'object', properties: {}, required: [] },
  async run() {
    const project = state.projects.find((p) => p.id === state.settings.lastProjectId);
    if (!project) return fail('当前没有打开的项目');
    return ok({
      project,
      pages: state.pages.map((p) => ({ id: p.id, name: p.name, path: p.path })),
      stats: {
        pageCount: state.pages.length,
        revisionCount: state.revisions.length,
        annotationOpen: annotations.stats(project.id).open,
        memoryConfirmed: memories.confirmed(project.id).length
      }
    });
  }
};

const pageList: ToolDefinition = {
  name: 'page.list',
  description: '列出项目所有页面及其当前版本。',
  parameters: { type: 'object', properties: {}, required: [] },
  async run() {
    return ok(
      state.pages.map((p) => ({
        id: p.id,
        name: p.name,
        path: p.path,
        version: pages.currentRevision(p.id)?.versionLabel ?? '-',
        hasDraft: pages.hasDraft(p.id)
      }))
    );
  }
};

const pageGet: ToolDefinition = {
  name: 'page.get',
  description:
    '读取页面 HTML。默认只返回前 12000 字符（省 token）；用 offset/limit 分段读取，或用 page.outline 先看结构。',
  parameters: {
    type: 'object',
    properties: {
      pageId: str('页面 ID'),
      offset: num('起始字符位置，默认 0'),
      limit: num('读取长度，默认 12000，最大 40000')
    },
    required: ['pageId']
  },
  async run(args, draft) {
    const page = state.pages.find((p) => p.id === args.pageId);
    if (!page) return fail('页面不存在');
    const html = draft?.pageId === page.id ? draft.after : page.draftHtml;
    const total = html.length;
    const offset = Math.max(0, Number(args.offset) || 0);
    const limit = Math.min(40000, Math.max(500, Number(args.limit) || 12000));
    const slice = html.slice(offset, offset + limit);
    return ok({
      id: page.id,
      name: page.name,
      revision: pages.currentRevision(page.id)?.versionLabel ?? '草稿',
      total,
      offset,
      truncated: offset + limit < total,
      nextOffset: offset + limit < total ? offset + limit : null,
      html: slice
    });
  }
};

/** 把 HTML 压成「id | tag.class | 文本」的结构清单，用来替代整页 HTML */
export function buildOutline(html: string, maxNodes = 120): Array<{ id: string; node: string; text: string }> {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const all = Array.from(doc.querySelectorAll('[data-ps-id]'));
  const out: Array<{ id: string; node: string; text: string }> = [];
  for (const el of all.slice(0, maxNodes)) {
    const cls = typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean).slice(0, 2).join('.') : '';
    out.push({
      id: el.getAttribute('data-ps-id') || '',
      node: el.tagName.toLowerCase() + (cls ? '.' + cls : ''),
      text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 48)
    });
  }
  return out;
}

const pageOutline: ToolDefinition = {
  name: 'page.outline',
  description: '返回页面的元素结构清单（data-ps-id + 标签 + 文本摘要），用于在超大页面上定位元素而不必读取整页 HTML。',
  parameters: {
    type: 'object',
    properties: { pageId: str('页面 ID'), maxNodes: num('最多返回多少个节点，默认 120') },
    required: ['pageId']
  },
  async run(args, draft) {
    const page = state.pages.find((p) => p.id === args.pageId);
    if (!page) return fail('页面不存在');
    const html = draft?.pageId === page.id ? draft.after : page.draftHtml;
    const nodes = buildOutline(html, Math.min(300, Number(args.maxNodes) || 120));
    return ok({ pageId: page.id, totalIds: (html.match(/data-ps-id=/g) || []).length, nodes });
  }
};

const pageCreate: ToolDefinition = {
  name: 'page.create',
  description: '新建一个页面。可以带初始 HTML；不带则为空白页。页面创建后是一份草稿。',
  parameters: {
    type: 'object',
    properties: {
      name: str('页面名称'),
      html: str('初始 HTML（可选）'),
      moduleId: str('所属模块 ID（可选）')
    },
    required: ['name']
  },
  async run(args) {
    const projectId = state.settings.lastProjectId;
    if (!projectId) return fail('当前没有打开的项目');
    const name = String(args.name || '').trim();
    if (!name) return fail('页面名称不能为空');
    const page = await pages.create({ projectId, name, html: args.html ? String(args.html) : '', moduleId: args.moduleId ?? null });
    return ok({ pageId: page.id, name: page.name, path: page.path });
  }
};

const pageRename: ToolDefinition = {
  name: 'page.rename',
  description: '重命名页面。',
  parameters: { type: 'object', properties: { pageId: str('页面 ID'), name: str('新名称') }, required: ['pageId', 'name'] },
  async run(args) {
    const page = state.pages.find((p) => p.id === args.pageId);
    if (!page) return fail('页面不存在');
    await pages.rename(page.id, String(args.name || '').trim() || page.name);
    return ok({ pageId: page.id, name: page.name });
  }
};

const pageDelete: ToolDefinition = {
  name: 'page.delete',
  description: '删除页面及其版本。删除前请先向用户确认。',
  parameters: { type: 'object', properties: { pageId: str('页面 ID') }, required: ['pageId'] },
  async run(args) {
    const page = state.pages.find((p) => p.id === args.pageId);
    if (!page) return fail('页面不存在');
    const name = page.name;
    await pages.destroy(page.id);
    return ok({ deleted: name });
  }
};

const knowledgeSearch: ToolDefinition = {
  name: 'knowledge.search',
  description: '检索外部知识库（PRD、接口文档、竞品分析等），返回命中的文档片段。',
  parameters: {
    type: 'object',
    properties: { query: str('检索关键词'), limit: num('返回片段数，默认 5') },
    required: ['query']
  },
  async run(args) {
    const projectId = state.settings.lastProjectId ?? null;
    const hits = knowledgeStore.search(String(args.query ?? ''), projectId, Math.min(10, Number(args.limit) || 5));
    if (!hits.length) return ok({ hits: [], note: '知识库没有命中，可提示用户先上传文档' });
    return ok({ hits });
  }
};

const previewFind: ToolDefinition = {
  name: 'preview.find',
  description: '按当前画布上可见的完整文案查找元素，包括脚本渲染的节点。可指定 CSS 选择器，如 button。返回匹配数、元素 ID 和选择器。',
  parameters: {
    type: 'object',
    properties: { text: str('完整可见文案'), selector: str('可选的 CSS 选择器，如 button') },
    required: ['text']
  },
  async run(args, draft) {
    const canvas = getCanvas(String(args.pageId ?? ''), draft && draft.after !== draft.before ? draft.after : undefined, draft?.before);
    if (!canvas) return fail('目标页面的画布已关闭、切换或预览已失效');
    const text = String(args.text ?? '').trim();
    if (!text) return fail('请输入要查找的文案');
    const res = await canvas.find(text, typeof args.selector === 'string' ? args.selector : undefined);
    return res.ok ? ok(res.data) : fail(res.error ?? '查找失败');
  }
};

const previewInspect: ToolDefinition = {
  name: 'preview.inspect',
  description:
    '在画布里查询元素并返回真实渲染结果（文本、尺寸、可见性、样式、命中数量）。用于修改后自检，不要靠猜。',
  parameters: { type: 'object', properties: { selector: str('CSS 选择器或 [data-ps-id="..."]') }, required: ['selector'] },
  async run(args, draft) {
    const canvas = getCanvas(String(args.pageId ?? ''), draft && draft.after !== draft.before ? draft.after : undefined, draft?.before);
    if (!canvas) return fail('目标页面的画布已关闭、切换或预览已失效');
    const res = await canvas.inspect(String(args.selector || ''));
    if (!res.ok) return fail(res.error || '查询失败');
    return ok(res.data);
  }
};

const previewClick: ToolDefinition = {
  name: 'preview.click',
  description:
    '在画布里真实点击一个元素（触发页面自己的 onclick / 监听器），返回点击后的 hash、class 变化与可见文本，用于验证交互是否真的生效。',
  parameters: { type: 'object', properties: { selector: str('CSS 选择器或 [data-ps-id="..."]') }, required: ['selector'] },
  async run(args, draft) {
    const canvas = getCanvas(String(args.pageId ?? ''), draft && draft.after !== draft.before ? draft.after : undefined, draft?.before);
    if (!canvas) return fail('目标页面的画布已关闭、切换或预览已失效');
    const res = await canvas.click(String(args.selector || ''));
    if (!res.ok) return fail(res.error || '点击失败');
    return ok(res.data);
  }
};

const releasePublish: ToolDefinition = {
  name: 'release.publish',
  description: '发布项目：将指定页面（未指定时为所有有内容的页面）的当前草稿存成版本，再生成一个发布快照。',
  parameters: {
    type: 'object',
    properties: { version: str('版本号，如 v1.2'), name: str('发布名称'), description: str('发布说明') },
    required: ['version', 'name']
  },
  async run(args) {
    const projectId = state.settings.lastProjectId;
    if (!projectId) return fail('当前没有打开的项目');
    const publishPages = state.pages.filter((page) =>
      page.projectId === projectId && (page.draftHtml.trim() || pages.currentRevision(page.id))
    );
    const revisedPageIds = publishPages
      .filter((page) => pages.hasDraft(page.id) || !pages.currentRevision(page.id))
      .map((page) => page.id);
    const release = await releases.publish({
      projectId,
      version: String(args.version),
      name: String(args.name),
      description: args.description ? String(args.description) : '',
      pageIds: publishPages.map((page) => page.id),
      includeDrafts: true,
      source: 'ai'
    });
    const archived = revisedPageIds.map((pageId) => {
      const page = state.pages.find((item) => item.id === pageId);
      const revision = pages.currentRevision(pageId);
      return `${page?.name ?? pageId}@${revision?.versionLabel ?? '已归档'}`;
    });
    return ok({ releaseId: release.id, version: release.version, archived });
  }
};

const pageSearch: ToolDefinition = {
  name: 'page.search',
  description: '在页面 HTML 中搜索关键词，返回命中的页面与行。',
  parameters: {
    type: 'object',
    properties: { query: str('搜索关键词'), pageId: str('限定页面 ID（可选）') },
    required: ['query']
  },
  async run(args, draft) {
    const query = String(args.query ?? '').trim().toLowerCase();
    if (!query) return fail('请输入要查找的内容');
    const pageId = args.pageId ?? draft?.pageId;
    const pool = pageId ? state.pages.filter((p) => p.id === pageId) : state.pages;
    const hits: Array<{ pageId: string; pageName: string; line: number; offset: number; content: string }> = [];
    for (const page of pool) {
      const html = draft?.pageId === page.id ? draft.after : page.draftHtml;
      let lineOffset = 0;
      for (const [i, line] of html.split('\n').entries()) {
        const lower = line.toLowerCase();
        for (let at = lower.indexOf(query); at >= 0 && hits.length < 12; at = lower.indexOf(query, at + query.length)) {
          const start = Math.max(0, at - 120);
          hits.push({ pageId: page.id, pageName: page.name, line: i + 1, offset: lineOffset + start, content: line.slice(start, at + query.length + 160) });
        }
        lineOffset += line.length + 1;
        if (hits.length >= 12) break;
      }
    }
    return ok(hits);
  }
};

const pageEdit: ToolDefinition = {
  name: 'page.edit',
  description:
    '修改当前页面并实时更新画布。支持 replace、replaceAll、remove（按 data-ps-id 删除）、setText、insertHtml、setStyle。任务成功后自动保存草稿。',
  parameters: {
    type: 'object',
    properties: {
      pageId: str('页面 ID。编辑器中可省略，默认使用发起任务的页面'),
      requirementId: str('点选要求的序号（如 "1"）。由编辑器解析该条要求的准确目标，使用时可省略 elementId'),
      mode: { type: 'string', enum: ['replace', 'replaceAll', 'remove', 'setText', 'insertHtml', 'setStyle'] },
      find: str('replace 模式的原文'),
      replace: str('replace 模式的替换文'),
      elementId: str('remove / setText / insertHtml / setStyle 的唯一目标 data-ps-id。insertHtml 可省略以追加到页面末尾'),
      text: str('setText 的新文字'),
      html: str('insertHtml 插入的 HTML'),
      style: str('setStyle 的 CSS 声明，例如 color:#16A36A'),
      position: { type: 'string', enum: ['after', 'before', 'append', 'prepend'] }
    },
    required: ['mode']
  },
  async run(args, draft, picked) {
    const page = state.pages.find((p) => p.id === args.pageId);
    if (!page) return fail('页面不存在');
    let html = draft?.after ?? page.draftHtml;
    let canvasOperation: CanvasOperation | undefined;

    if (args.mode === 'replace' || args.mode === 'replaceAll') {
      if (!args.find) return fail('缺少 find 参数');
      if (!html.includes(args.find)) return fail('未找到要替换的内容');
      if (args.mode === 'replace' && html.indexOf(args.find) !== html.lastIndexOf(args.find)) return fail('待替换的片段出现多次，请用更具体的源码定位');
      html = args.mode === 'replace' ? html.replace(args.find, () => String(args.replace ?? '')) : html.split(args.find).join(args.replace ?? '');
    } else {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const insertAtEnd = args.mode === 'insertHtml' && !args.elementId;
      const element = insertAtEnd ? doc.body : editTarget(doc, args.elementId);
      if (!element && draft && args.mode === 'remove' && picked?.runtimeRemoval) {
        const result = removeButton(html, picked.runtimeRemoval.label, picked);
        if ('error' in result) return fail(result.error);
        draft.after = result.html;
        return { ...ok({ pageId: page.id, removed: picked.elementId }), canvasOperation: result.operation };
      }
      if (!element) return fail('源 HTML 中没有唯一匹配的元素。若由脚本生成，请查找并修改渲染模板。');
      switch (args.mode) {
        case 'remove':
          canvasOperation = { kind: 'remove', elementId: args.elementId };
          element.remove();
          break;
        case 'setText':
          canvasOperation = { kind: 'text', elementId: args.elementId, text: String(args.text ?? '') };
          element.textContent = canvasOperation.text;
          break;
        case 'insertHtml': {
          const markup = String(args.html ?? '').trim();
          if (!markup) return fail('请输入要新增的 HTML');
          const existing = new Set(doc.body.querySelectorAll('*'));
          const ids = new Set(Array.from(existing, (node) => node.getAttribute('data-ps-id')));
          const positions = new Map<string, InsertPosition>([
            ['before', 'beforebegin'], ['append', 'beforeend'], ['prepend', 'afterbegin']
          ]);
          const position = insertAtEnd ? 'beforeend' : positions.get(args.position) ?? 'afterend';
          const container = position === 'beforebegin' || position === 'afterend' ? element.parentElement : element;
          const siblings = new Set(container?.childNodes);
          element.insertAdjacentHTML(position, markup);
          for (const node of doc.body.querySelectorAll(':not(script, style)')) {
            if (existing.has(node)) continue;
            const id = node.getAttribute('data-ps-id');
            if (!id || ids.has(id)) node.setAttribute('data-ps-id', uid('el'));
            ids.add(node.getAttribute('data-ps-id'));
          }
          const added = Array.from(container?.childNodes ?? []).filter((node) => !siblings.has(node));
          const roots = added.filter((node): node is Element => node.nodeType === Node.ELEMENT_NODE);
          const unsafe = 'script, style, link, meta, base, template, iframe, object, embed';
          const serialized = doc.createElement('template');
          serialized.content.append(...added.map((node) => node.cloneNode(true)));
          if (added.length && !roots.some((node) => node.matches(unsafe) || node.querySelector(unsafe)) &&
              sanitizeForPreview(serialized.innerHTML) === serialized.innerHTML) {
            canvasOperation = {
              kind: 'insert', position, elementId: insertAtEnd ? undefined : args.elementId,
              html: serialized.innerHTML, newIds: roots.map((node) => node.getAttribute('data-ps-id')!)
            };
          }
          break;
        }
        case 'setStyle': {
          if (!(element instanceof HTMLElement || element instanceof SVGElement)) return fail('元素不支持样式编辑');
          const declaration = doc.createElement('span').style;
          declaration.cssText = String(args.style ?? '');
          if (!declaration.length) return fail('没有有效的 CSS 声明');
          for (const property of Array.from(declaration)) {
            element.style.setProperty(property, declaration.getPropertyValue(property), declaration.getPropertyPriority(property));
          }
          canvasOperation = { kind: 'style', elementIds: [args.elementId], css: declaration.cssText };
          break;
        }
        default:
          return fail('不支持的 mode');
      }
      html = serializePage(doc);
    }

    if (draft) draft.after = html;
    else await pages.saveDraft(page.id, html);
    return { ...ok({ pageId: page.id, length: html.length, preview: html.slice(0, 400) }), canvasOperation };
  }
};

const pageStyleMany: ToolDefinition = {
  name: 'page.styleMany',
  description:
    '批量给多个源 HTML 元素设置同一组 CSS 声明。全部目标唯一匹配才修改，返回实际修改的 ID。改纯色背景使用 background，避免原渐变背景遮挡。',
  parameters: {
    type: 'object',
    properties: {
      pageId: str('页面 ID（可选，缺省用当前页面）'),
      elementIds: { type: 'array', items: { type: 'string' }, description: '要一起改的 data-ps-id 列表' },
      css: str('CSS 声明串，例如 border-radius:10px;background:#4F6EF7;padding:12px 16px')
    },
    required: ['elementIds', 'css']
  },
  async run(args, draft) {
    const ids = Array.isArray(args.elementIds) ? [...new Set(args.elementIds)] : [];
    if (ids.some(id => typeof id !== 'string' || !id.trim())) return fail('elementIds 必须是非空的 data-ps-id 字符串列表');
    const css = String(args.css ?? '').trim();
    if (!ids.length) return fail('没有选中任何元素');
    if (!css) return fail('缺少 css 参数');
    const page = state.pages.find((p) => p.id === (args.pageId ?? draft?.pageId));
    if (!page) return fail('页面不存在');

    const document = new DOMParser().parseFromString(draft?.after ?? page.draftHtml, 'text/html');
    const declaration = document.createElement('span').style;
    declaration.cssText = css;
    if (!declaration.length) return fail('没有有效的 CSS 声明');
    const elements = ids.map(id => editTarget(document, id));
    const missing = ids.filter((_, index) => !(elements[index] instanceof HTMLElement || elements[index] instanceof SVGElement));
    if (missing.length) return fail('以下 data-ps-id 在源 HTML 中没有唯一匹配，本次未修改任何元素：' + missing.join('、') + '。请用 page_outline 核对源 ID；脚本生成的节点请用 page_search 定位渲染模板，再用 page_edit replace 修改模板。');
    for (const element of elements as (HTMLElement | SVGElement)[]) {
      for (const property of Array.from(declaration)) {
        element.style.setProperty(property, declaration.getPropertyValue(property), declaration.getPropertyPriority(property));
      }
    }
    const before = draft?.after ?? page.draftHtml;
    const html = serializePage(document);
    if (draft) draft.after = html;
    else await pages.saveDraft(page.id, html);
    return { ...ok({
      pageId: page.id,
      changed: html !== before,
      appliedIds: ids,
      count: ids.length,
      css: declaration.cssText,
      note: draft ? '已写入本轮草稿，任务结束时保存。请用 preview_inspect 检查实际渲染样式。' : '已保存页面草稿。'
    }), canvasOperation: { kind: 'style', elementIds: ids, css: declaration.cssText } };
  }
};

/* ---------- 注释 ---------- */

const annotationList: ToolDefinition = {
  name: 'annotation.list',
  description: '读取页面的注释（业务说明、交互规则、修改需求、开发说明）。',
  parameters: {
    type: 'object',
    properties: { pageId: str('页面 ID（可选，缺省为当前页面）'), status: str('Open / Resolved') },
    required: []
  },
  async run(args) {
    // 未指定 pageId 时，回退到当前项目的全部注释（previous 版本误把 projectId 当 pageId 用）
    const pageId = args.pageId ?? null;
    let list: Annotation[] = pageId ? annotations.forPage(pageId) : state.annotations;
    if (args.status) list = list.filter((a) => a.status === args.status);
    return ok(list.map((a) => ({ id: a.id, type: a.type, target: a.target, elementId: a.elementId, content: a.content, status: a.status })));
  }
};

const annotationCreate: ToolDefinition = {
  name: 'annotation.create',
  description: '为页面元素或位置添加注释。',
  parameters: {
    type: 'object',
    properties: {
      pageId: str('页面 ID'),
      type: { type: 'string', enum: ['Business', 'Interaction', 'Requirement', 'Development'] },
      target: { type: 'string', enum: ['element', 'point'] },
      content: str('注释内容'),
      elementId: str('元素 data-ps-id（element 模式）')
    },
    required: ['pageId', 'content']
  },
  async run(args) {
    const ann = await annotations.create({
      pageId: args.pageId,
      type: args.type ?? 'Business',
      target: args.target ?? (args.elementId ? 'element' : 'point'),
      content: args.content,
      elementId: args.elementId ?? null,
      elementSelector: args.elementId ? `[data-ps-id="${args.elementId}"]` : null,
      x: 0.5,
      y: 0.5
    });
    return ok({ id: ann.id });
  }
};

/* ---------- 记忆 ---------- */

const memorySearch: ToolDefinition = {
  name: 'memory.search',
  description: '检索适用于当前项目或当前页面的已确认规则。',
  parameters: {
    type: 'object',
    properties: { query: str('检索关键词'), limit: num('返回条数，默认 8') },
    required: ['query']
  },
  async run(args) {
    const projectId = String(args.projectId ?? state.settings.lastProjectId ?? '');
    const list: Memory[] = memories.search(projectId, String(args.query ?? ''),
      Math.max(1, Math.min(20, Number(args.limit) || 8)), args.contextPageId);
    return ok(list.map((m) => ({ id: m.id, layer: m.layer, type: m.type, content: m.content })));
  }
};

const memoryPropose: ToolDefinition = {
  name: 'memory.propose',
  description: '用户明确要求记住时，提交长期规则供用户确认。',
  parameters: {
    type: 'object',
    properties: {
      layer: { type: 'string', enum: ['Project', 'Module', 'Page', 'Version', 'Decision'] },
      type: str('记忆类型，如 业务规则 / 交互约定 / 决策'),
      content: str('记忆内容'),
      pageId: str('关联页面 ID（可选）')
    },
    required: ['layer', 'content']
  },
  async run(args) {
    const projectId = String(args.projectId ?? state.settings.lastProjectId ?? '');
    const pageId = args.pageId || (args.layer === 'Page' ? args.contextPageId : null);
    const content = typeof args.content === 'string' ? args.content.trim() : '';
    if (!projectId || !content || content.length > 1200) return fail('请输入 1 到 1200 字的项目规则');
    if ((args.layer === 'Page' && !pageId) || (pageId && !state.pages.some(page =>
      page.projectId === projectId && page.id === pageId && (!args.contextPageId || page.id === args.contextPageId)))) {
      return fail('请选择当前项目中对应的页面');
    }
    const existing = memories.forProject(projectId).find(memory => memory.pageId === (pageId ?? null) &&
      memory.content.trim() === content && ['Candidate', 'Confirmed'].includes(memory.status));
    const mem = existing ?? await memories.create({
      projectId,
      pageId,
      layer: args.layer,
      type: args.type ?? '规则',
      content,
      status: 'Candidate',
      source: 'ai'
    });
    return ok({ id: mem.id, status: mem.status });
  }
};

/* ---------- 版本 ---------- */

const revisionCreate: ToolDefinition = {
  name: 'revision.create',
  description: '把页面当前草稿保存为一个新版本。',
  parameters: {
    type: 'object',
    properties: { pageId: str('页面 ID'), message: str('版本说明') },
    required: ['pageId', 'message']
  },
  async run(args) {
    const page = state.pages.find((p) => p.id === args.pageId);
    if (!page) return fail('页面不存在');
    const rev: Revision = await revisions.create(page.id, { html: page.draftHtml, message: args.message, source: 'ai' });
    return ok({ id: rev.id, versionLabel: rev.versionLabel });
  }
};

const revisionDiff: ToolDefinition = {
  name: 'revision.diff',
  description: '对比两个页面版本，返回增删行统计。',
  parameters: {
    type: 'object',
    properties: { pageId: str('页面 ID'), fromRevisionId: str('起始版本'), toRevisionId: str('目标版本（缺省为当前草稿）') },
    required: ['pageId', 'fromRevisionId']
  },
  async run(args) {
    const { diffLines, diffStats } = await import('@/lib/diff');
    const from = state.revisions.find((r) => r.id === args.fromRevisionId);
    if (!from) return fail('起始版本不存在');
    const page = state.pages.find((p) => p.id === args.pageId);
    if (!page) return fail('页面不存在');
    const to = args.toRevisionId ? state.revisions.find((r) => r.id === args.toRevisionId)?.html ?? '' : page.draftHtml;
    return ok(diffStats(diffLines(from.html, to)));
  }
};

/* ---------- 时间线 ---------- */

const timelineGet: ToolDefinition = {
  name: 'get_timeline',
  description: '读取项目最近的变更事件。',
  parameters: { type: 'object', properties: { limit: num('条数，默认 20') }, required: [] },
  async run(args) {
    return ok(
      state.timeline.slice(0, Number(args.limit) || 20).map((e) => ({
        type: e.type,
        title: e.title,
        actor: e.actorName,
        at: e.createdAt
      }))
    );
  }
};

const projectUpdate: ToolDefinition = {
  name: 'project.update',
  description: '更新项目名称、描述或状态。',
  parameters: {
    type: 'object',
    properties: { name: str('新名称'), description: str('新描述'), status: str('Draft/InProgress/Review/Released/Archived') },
    required: []
  },
  async run(args) {
    const { projects } = await import('@/store/project');
    const projectId = state.settings.lastProjectId;
    if (!projectId) return fail('当前没有打开的项目');
    await projects.update(projectId, args as any);
    return ok({ updated: true });
  }
};

const documentGet: ToolDefinition = {
  name: 'document.get',
  description: '读取当前页的 Markdown 段落和模块关联。功能或交互变更必须用 document.edit 同步对应段落。颜色等纯视觉修改跳过说明同步。',
  parameters: { type: 'object', properties: { pageId: str('页面 ID'), sectionId: str('指定段落 ID，长文档先读取目录再指定段落'), offset: num('段落内起始字符，默认 0'), limit: num('段落内读取长度，默认 3000，最大 4000') }, required: ['pageId'] },
  async run(args, draft) {
    const doc = draft?.documentation ? draft.documentation.after : pageDocuments.forPage(args.pageId);
    if (!doc) return ok({ sections: [], bindings: [], note: '尚未创建说明，可用 document.edit 新建。' });
    const sections = documentSections(doc.markdown);
    if (args.sectionId) {
      const section = sections.find(row => row.id === args.sectionId);
      if (!section) return fail('段落不存在，请先读取说明目录');
      const offset = Math.max(0, Number(args.offset) || 0);
      const limit = Math.min(4000, Math.max(500, Number(args.limit) || 3000));
      return ok({ id: section.id, title: section.title, total: section.markdown.length, offset,
        markdown: section.markdown.slice(offset, offset + limit), nextOffset: offset + limit < section.markdown.length ? offset + limit : null });
    }
    return ok({ fileName: doc.fileName,
      sections: doc.markdown.length <= 4000 ? sections : sections.map(section => ({ id: section.id, title: section.title })),
      bindings: doc.bindings ?? [], note: '用 sectionId 按段读取全文，更新时保留对应段落的完整内容。' });
  }
};

const documentEdit: ToolDefinition = {
  name: 'document.edit',
  description: '更新 Markdown 中一个对应段落，保留其他段落和关联。传入 document.get 返回的 sectionId 和该段完整 Markdown。没有说明时省略 sectionId 新建整份说明。与页面草稿在任务成功后一起保存。',
  parameters: { type: 'object', properties: { pageId: str('页面 ID'), sectionId: str('已有段落 ID，创建说明或追加段落时省略'), markdown: str('更新后该段完整 Markdown，保留原有标题层级'), fileName: str('新建说明的文件名，可选'), elementId: str('新建段落对应的源码 data-ps-id，可选') }, required: ['pageId', 'markdown'] },
  async run(args, draft) {
    if (!draft || draft.pageId !== args.pageId) return fail('请从对应页面的 AI 助手修改说明');
    const markdown = String(args.markdown ?? '').trim();
    if (!markdown) return fail('说明段落不能为空，请写出更新后的功能和交互');
    const page = state.pages.find(row => row.id === draft.pageId);
    if (!page) return fail('页面不存在');
    const current = draft.documentation ? draft.documentation.after : pageDocuments.forPage(page.id);
    const section = args.sectionId ? current && documentSections(current.markdown).find(row => row.id === args.sectionId) : null;
    if (args.sectionId && !section) return fail('说明段落不存在，请先用 document.get 读取最新段落 ID');
    const sections = documentSections(markdown);
    if (section && sections.length > 1) return fail('一次只更新一个段落，请保持该段标题，并分别更新其他段落');
    const replacement = section && section.id !== 'overview' ? '<!-- ps-section:' + section.id + ' -->\n' + markdown + '\n\n' : markdown + '\n\n';
    const source = section && current ? current.markdown.slice(0, section.start) + replacement + current.markdown.slice(section.end)
      : current?.markdown.trim() ? current.markdown.trimEnd() + '\n\n' + markdown + '\n' : markdown + '\n';
    const content = prepareDocument(source, current?.bindings ?? []);
    if (args.elementId) {
      const doc = new DOMParser().parseFromString(draft.after, 'text/html');
      const target = doc.querySelector('[data-ps-id="' + CSS.escape(String(args.elementId)) + '"]');
      if (!target) return fail('关联模块必须存在于页面源码中，请用 page.outline 核对元素 ID');
      const sectionId = section ? content.bindings.find(row => row.sectionId === section.id)?.sectionId ?? section.id : documentSections(content.markdown).at(-1)!.id;
      content.bindings = content.bindings.filter(row => row.sectionId !== sectionId);
      content.bindings.push({ sectionId, elementId: String(args.elementId), selector: target.id ? '#' + CSS.escape(target.id) : '[data-ps-id="' + CSS.escape(String(args.elementId)) + '"]', label: (target.textContent ?? target.tagName).trim().slice(0, 60) });
    }
    if (current?.markdown === content.markdown && JSON.stringify(current.bindings ?? []) === JSON.stringify(content.bindings)) return ok({ changed: false, note: '说明与现有内容一致' });
    if (!draft.documentation) draft.documentation = { before: current ? JSON.parse(JSON.stringify(current)) : null, after: null };
    const now = new Date().toISOString();
    draft.documentation.after = { id: current?.id ?? 'pagedoc_' + page.id, projectId: page.projectId, pageId: page.id,
      fileName: current?.fileName ?? String(args.fileName || page.name + '.md'), ...content,
      createdAt: current?.createdAt ?? now, updatedAt: now };
    return ok({ changed: true, sections: documentSections(content.markdown).map(row => ({ id: row.id, title: row.title })), note: '说明已写入本轮草稿，将与 HTML 一起保存' });
  }
};

export const TOOLS: ToolDefinition[] = [
  projectGet,
  projectUpdate,
  pageList,
  pageGet,
  pageOutline,
  pageSearch,
  pageEdit,
  pageStyleMany,
  documentGet,
  documentEdit,
  pageCreate,
  pageRename,
  pageDelete,
  releasePublish,
  knowledgeSearch,
  previewInspect,
  previewFind,
  previewClick,
  annotationList,
  annotationCreate,
  memorySearch,
  memoryPropose,
  revisionCreate,
  revisionDiff,
  timelineGet
];

export function getTool(name: string): ToolDefinition | undefined {
  return TOOLS.find((t) => t.name === name || t.name.replaceAll('.', '_') === name);
}

const MANAGEMENT_WRITES = new Set(['project.update', 'page.create', 'page.rename', 'page.delete', 'revision.create', 'release.publish']);

export function isEditorTool(name: string): boolean {
  return !MANAGEMENT_WRITES.has(name);
}

export function toolSchemas(inEditor = false) {
  return TOOLS.filter((tool) => !inEditor || isEditorTool(tool.name)).map((t) => ({
    type: 'function' as const,
    function: { name: t.name.replaceAll('.', '_'), description: t.description, parameters: t.parameters }
  }));
}


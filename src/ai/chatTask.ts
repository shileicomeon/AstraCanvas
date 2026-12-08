import { nextTick, reactive } from 'vue';
import { byIndex, get, nowISO, put, remove, uid } from '@/db';
import { canConnect, chat } from './client';
import { runAgent, type AgentStepEvent } from './agent';
import { state } from '@/store/state';
import { providers } from '@/store/provider';
import type { AiConversation, AiEditReceipt, AiMessage, AiToolCall, ElementInfo, Page } from '@/types';
import { changeSummary } from '@/lib/changeSummary';
import { canvasMarks, BUTTON, buttonDeletionRequest, removeButton } from './pageEdit';
import type { DraftProposal } from './tools';
import { pages } from '@/store/project';
import { recordPageEdit } from '@/editor/pageHistory';
import { getCanvas } from '@/editor/canvasBus';
import type { CanvasOperation, PendingCanvasRequirement, ResolvedCanvasRequirement } from '@/editor/canvasBus';
import { requirementMessage, resolveRequirements } from './requirements';
import { pageDocuments } from '@/store/pageDocument';

interface ChatInput {
  projectId: string;
  pageId: string | null;
  element: ElementInfo | null;
  selection?: { psId: string; tag: string; text: string }[];
  requirements?: ResolvedCanvasRequirement[];
  pendingRequirements?: PendingCanvasRequirement[];
  text: string;
}

export interface ChatTool {
  name: string;
  label: string;
  status: 'running' | 'success' | 'error';
}

export interface ChatItem {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  content: string;
  tool?: ChatTool;
  editReceipt?: AiEditReceipt;
}

export interface ChatState {
  composerText: string;
  requirements: PendingCanvasRequirement[];
  liveDraft?: DraftProposal;
  appliedDraft?: DraftProposal;
  savingDraft?: boolean;
  canvasDocumentId?: string;
  canvasStatus?: string;
  restoreCanvas?: number;
  key: string;
  projectId: string;
  pageId: string | null;
  conversationId: string | null;
  items: ChatItem[];
  running: boolean;
  loaded: boolean;
  startedAt: number;
  /** 排队中的请求（当前任务跑完后依次执行） */
  queue: { input: ChatInput; itemId: string }[];
  aborted: boolean;
  text: string;
  /** 滚动摘要：老对话压缩后只带这一段，避免把全部历史塞进 prompt */
  summary: string;
}

/**
 * 模块级任务表：AI 执行不绑定组件生命周期。
 * 组件卸载后 runAgent 继续跑，事件继续写入这里；重新进入页面时按 key 取回同一份状态。
 */
const states = reactive<Record<string, ChatState>>({});
/** 正在跑的请求控制器，用于「停止」 */
const runningControllers = new Map<string, AbortController>();
const historyLoads = new Map<string, Promise<ChatState>>();

export function chatKey(projectId: string, pageId: string | null): string {
  return projectId + '::' + (pageId ?? 'none');
}

export function chatState(projectId: string, pageId: string | null): ChatState {
  const key = chatKey(projectId, pageId);
  if (!states[key]) {
    states[key] = {
      key,
      projectId,
      pageId,
      conversationId: null,
      items: [],
      composerText: '',
      requirements: [],
      running: false,
      loaded: false,
      startedAt: 0,
      queue: [],
      aborted: false,
      text: '',
      summary: ''
    };
  }
  return states[key];
}

export function pendingRequirementChats(projectId: string): ChatState[] {
  return Object.values(states).filter((chat) => chat.projectId === projectId && chat.requirements.length);
}

/** 是否有后台任务在跑（用于顶栏/侧栏提示） */
/** 停止当前任务：中止请求，并把剩下的排队清空 */
export function stopChat(projectId: string, pageId: string | null): void {
  const st = chatState(projectId, pageId);
  if (st.savingDraft) return;
  const ctrl = runningControllers.get(st.key);
  st.aborted = true;
  for (const { input } of [...st.queue].reverse()) restoreInput(st, input);
  st.queue = [];
  st.items = st.items.filter((i) => i.tool?.name !== 'queue');
  if (ctrl) ctrl.abort();
  if (!st.running) {
    st.items.push({ id: uid('msg'), role: 'tool', content: '', tool: { name: 'stop', label: '已清空排队', status: 'error' } });
  } else {
    st.items.push({ id: uid('msg'), role: 'tool', content: '', tool: { name: 'stop', label: st.liveDraft ? '已停止，已保存的草稿将恢复' : '已停止', status: 'error' } });
  }
}

export function runningTasks(projectId?: string): ChatState[] {
  return Object.values(states).filter((s) => s.running && (!projectId || s.projectId === projectId));
}

export function hasRunningTask(projectId: string): boolean {
  return runningTasks(projectId).length > 0;
}

async function ensureConversation(st: ChatState): Promise<string | null> {
  if (st.conversationId) return st.conversationId;
  try {
    const convs = await byIndex<AiConversation>('conversations', 'projectId', st.projectId);
    const found = convs.find((c) => (c.pageId ?? null) === (st.pageId ?? null));
    if (found) {
      st.conversationId = found.id;
      st.summary = found.summary ?? '';
      return found.id;
    }
    const conv: AiConversation = {
      id: uid('conv'),
      projectId: st.projectId,
      pageId: st.pageId,
      title: '画布对话',
      createdBy: 'local',
      createdAt: nowISO()
    };
    await put('conversations', conv);
    st.conversationId = conv.id;
    return conv.id;
  } catch {
    return null;
  }
}

async function persistItem(st: ChatState, item: ChatItem): Promise<void> {
  if (!st.conversationId) return;
  const toolCalls: AiToolCall[] | undefined = item.tool
    ? [
        {
          id: item.id + '_t',
          name: item.tool.label,
          args: {},
          result: item.content,
          status: item.tool.status === 'running' ? 'pending' : item.tool.status
        }
      ]
    : undefined;
  const msg: AiMessage = {
    id: item.id,
    conversationId: st.conversationId,
    role: item.role,
    content: item.content,
    toolCalls,
    editReceipt: item.editReceipt ? JSON.parse(JSON.stringify(item.editReceipt)) : undefined,
    createdAt: nowISO()
  };
  try {
    await put('messages', msg);
  } catch {
    /* 持久化失败不影响执行 */
  }
}

/**
 * 对话超过 20 条就把前段压成 200 字摘要，写回 conversation。
 * 这样历史不会越滚越长，每轮只带「摘要 + 最近 8 条」。
 */
async function summarizeIfNeeded(st: ChatState, provider: NonNullable<ReturnType<typeof providers.default>>): Promise<void> {
  const conv = state.conversations.find((c) => c.id === st.conversationId);
  if (!conv) return;
  const msgs = st.items.filter((i) => i.role === 'user' || i.role === 'assistant');
  if (msgs.length <= 20) return;
  const older = msgs.slice(0, msgs.length - 8);
  if (!older.length) return;
  const text = older.map((m) => (m.role === 'user' ? '用户：' : 'AI：') + m.content.slice(0, 400)).join('\n');
  try {
    const res = await chat({
      provider,
      messages: [
        { role: 'system', content: '把下面这段产品设计对话压缩成 200 字以内要点：保留结论、已改动内容、未决问题。只要中文正文。' },
        { role: 'user', content: (conv.summary ? '已有摘要：' + conv.summary + '\n\n新增对话：\n' : '') + text.slice(-6000) }
      ],
      temperature: 0.1
    });
    const summary = (res.message.content ?? '').trim().slice(0, 600);
    if (!summary) return;
    conv.summary = summary;
    conv.summarizedAt = nowISO();
    await put('conversations', conv);
    st.summary = summary;
  } catch {
    /* 摘要失败不影响主流程 */
  }
}

export function loadHistory(projectId: string, pageId: string | null): Promise<ChatState> {
  const st = chatState(projectId, pageId);
  if (st.loaded) return Promise.resolve(st);
  const existing = historyLoads.get(st.key);
  if (existing) return existing;
  const loading = readHistory(st).finally(() => historyLoads.delete(st.key));
  historyLoads.set(st.key, loading);
  return loading;
}

async function readHistory(st: ChatState): Promise<ChatState> {
  const convId = await ensureConversation(st);
  if (!convId) return st;
  try {
    const msgs = await byIndex<AiMessage>('messages', 'conversationId', convId);
    msgs.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const liveIds = new Set(st.items.map((item) => item.id));
    const saved = msgs.filter((m) => !liveIds.has(m.id)).map((m): ChatItem => ({
      id: m.id,
      role: m.role === 'system' ? 'tool' : (m.role as ChatItem['role']),
      content: m.content,
      editReceipt: m.editReceipt,
      tool: m.toolCalls?.[0]
        ? {
            name: m.toolCalls[0].name,
            label: m.toolCalls[0].name,
            status: m.toolCalls[0].status === 'error' ? 'error' : 'success'
          }
        : undefined
    }));
    st.items = [...saved, ...st.items];
    st.loaded = true;
  } catch {
    /* 读取失败就用空列表 */
  }
  return st;
}

export async function clearChat(projectId: string, pageId: string | null): Promise<void> {
  const st = chatState(projectId, pageId);
  const convId = st.conversationId ?? (await ensureConversation(st));
  if (convId) {
    try {
      const msgs = await byIndex<AiMessage>('messages', 'conversationId', convId);
      await Promise.all(msgs.map((m) => remove('messages', m.id)));
    } catch {
      /* 忽略 */
    }
  }
  st.items = [];
}

/**
 * 发送一条消息并在后台执行。
 * 不 await、不绑定组件：调用方即使用户立刻离开页面，任务仍跑完并落库。
 */
export function sendChat(input: ChatInput): void {
  const st = chatState(input.projectId, input.pageId);
  if (st.running) {
    const itemId = uid('msg');
    st.queue.push({ input, itemId });
    st.items.push({
      id: itemId,
      role: 'tool',
      content: requirementMessage(input.text, input.pendingRequirements ?? []),
      tool: { name: 'queue', label: '已收到，等待自动执行', status: 'running' }
    });
    return;
  }
  st.aborted = false;
  st.running = true;
  st.startedAt = Date.now();
  st.canvasDocumentId = undefined;
  st.canvasStatus = '正在定位目标';
  void prepareChat(st, input);
}

function restoreInput(st: ChatState, input: ChatInput, issue?: string) {
  const existing = new Set(st.requirements.map(row => row.id));
  for (const row of input.pendingRequirements ?? []) {
    if (!existing.has(row.id)) {
      st.requirements.push({ ...row, issue });
      existing.add(row.id);
    }
  }
  if (input.text) st.composerText = [input.text, st.composerText].filter(Boolean).join('\n');
}

async function prepareChat(st: ChatState, input: ChatInput) {
  const request = input;
  let prepared = false;
  try {
    await loadHistory(input.projectId, input.pageId);
    if (st.aborted) {
      restoreInput(st, input);
      return;
    }
    const page = state.pages.find(page => page.id === input.pageId && page.projectId === input.projectId);
    if (input.pageId && !page) throw new Error('原页面已关闭或删除，要求已保留在原页面。');
    if (page && input.pendingRequirements?.length) {
      let resolved = await resolveRequirements(page, input.pendingRequirements);
      if (resolved.html !== page.draftHtml) resolved = await resolveRequirements(page, input.pendingRequirements);
      if (st.aborted) {
        restoreInput(st, input);
        return;
      }
      if (resolved.html !== page.draftHtml) throw new Error('草稿正在变化，要求已保留，请稍后发送。');
      const requirements: ResolvedCanvasRequirement[] = [];
      for (const result of resolved.results) {
        if (result.resolved) requirements.push(result.resolved);
        else restoreInput(st, { ...input, text: '', pendingRequirements: [result.row] }, result.error);
      }
      if (!requirements.length) {
        if (input.text) restoreInput(st, { ...input, pendingRequirements: [] });
        st.items.push({ id: uid('msg'), role: 'tool', content: resolved.results.map(result =>
          `「${result.row.target.label || result.row.target.tag}」${result.error || ''}`).join('\n'),
          tool: { name: 'target', label: '目标需要重新定位，要求已保留', status: 'error' } });
        return;
      }
      input = { ...input, requirements, text: requirementMessage(input.text, requirements) };
    }
    const provider = providers.default();
    const directDeletion = page && !pageDocuments.forPage(page.id)?.markdown.trim() && !input.requirements?.length && !input.selection?.length && buttonDeletionRequest(input.text, input.element);
    if ((!provider || !canConnect(provider, true)) && !directDeletion) throw new Error('模型连接信息不完整，请先配置模型');
    if (input.requirements?.length && provider?.capabilities?.tools === false) throw new Error('当前模型不支持工具调用，请切换模型');
    executeChat(input);
    prepared = true;
  } catch (error) {
    restoreInput(st, request);
    st.items.push({ id: uid('msg'), role: 'tool', content: error instanceof Error ? error.message : String(error),
      tool: { name: 'error', label: '未能开始执行，内容已保留', status: 'error' } });
  } finally {
    if (!prepared) finishTask(st, false);
  }
}

function executeChat(input: ChatInput): void {
  const st = chatState(input.projectId, input.pageId);

  const provider = providers.default();
  const page = state.pages.find((item) => item.id === input.pageId && item.projectId === input.projectId);
  const originCanvas = page ? getCanvas(page.id, undefined, page.draftHtml) : null;
  st.canvasDocumentId = originCanvas?.documentId;
  st.canvasStatus = '正在定位目标';
  let committed = false;
  const deletion = page && !pageDocuments.forPage(page.id)?.markdown.trim() && !input.requirements?.length && !input.selection?.length && buttonDeletionRequest(input.text, input.element);
  if (page && deletion) {
    const conversationReady = ensureConversation(st);
    const add = (role: ChatItem['role'], content: string) => {
      const item = { id: uid('msg'), role, content };
      st.items.push(item);
      void conversationReady.then(() => persistItem(st, item));
    };
    add('user', input.text);
    st.running = true;
    st.startedAt = Date.now();
    const before = page.draftHtml;
    const canvas = originCanvas;
    void (async () => {
      if (!canvas) throw new Error('当前画布已切换或草稿仍在保存，请回到发起页重试。');
      const selected = deletion.id ? '[data-ps-id="' + CSS.escape(deletion.id) + '"]' : '';
      const found = await canvas.find(deletion.label, selected ? ':is(' + BUTTON + ')' + selected : BUTTON, true);
      if (st.aborted) return;
      if (!found.ok || !found.data) throw new Error(found.error || '无法读取当前画布。');
      if (found.data.matches > 1) {
        throw new Error(`当前画布上有 ${found.data.matches} 个可见的「${deletion.label}」按钮，请在手动模式中选中目标后再试。`);
      }
      const target = found.data.elements[0];
      if (!target) throw new Error(`当前画布上没有可见的「${deletion.label}」按钮。`);
      const selector = '[data-ps-id="' + CSS.escape(target.elementId) + '"]';
      st.canvasStatus = `已定位「${deletion.label}」`;
      void canvas.mark([{ selector, kind: 'target', label: deletion.label }]);
      const result = removeButton(before, deletion.label, target);
      if ('error' in result) throw new Error(result.error);
      const edit: DraftProposal = { pageId: page.id, before, after: result.html, marks: [{ selector, kind: 'remove' }] };
      await presentCanvasEdit(st, edit, result.operation);
      if (st.aborted) return;
      await saveCanvasEdit(st, edit);
      committed = true;
      add('assistant', `已移除「${deletion.label}」按钮。`);
    })()
      .catch((error: unknown) => {
        if (!st.aborted) add('assistant', error instanceof Error ? error.message : '画布保存失败');
      })
      .finally(() => finishTask(st, committed));
    return;
  }
  if (!provider || !canConnect(provider, true)) {
    throw new Error('模型连接信息不完整，请先配置模型');
  }

  st.running = true;
  st.startedAt = Date.now();
  const controller = new AbortController();
  runningControllers.set(st.key, controller);
  st.text = input.text;

  let streaming = '';
  let streamId = '';

  const push = (item: ChatItem): ChatItem => {
    st.items.push(item);
    void conversationReady.then(() => persistItem(st, item));
    return item;
  };

  const conversationReady = ensureConversation(st);
  const userItem: ChatItem = { id: uid('msg'), role: 'user', content: input.text };
  push(userItem);
  if (originCanvas && input.requirements?.length) {
    const requirements = input.requirements;
    st.canvasStatus = requirements.length === 1
      ? `已定位「${requirements[0].target.label || requirements[0].target.tag}」`
      : `已定位 ${requirements.length} 条要求`;
    void originCanvas.mark(requirements.map(({ match, target }) => ({
      kind: 'target', selector: '[data-ps-id="' + CSS.escape(match.elementId) + '"]', label: target.label
    })));
  }

  const onEvent = (e: AgentStepEvent): void | Promise<void> => {
    if (controller.signal.aborted) return;
    if (e.type === 'draft' && e.draft) return presentCanvasEdit(st, e.draft, e.operation);
    if (e.type === 'focus' && e.elementId && page) {
      const draft = st.liveDraft;
      const canvas = getCanvas(page.id, draft?.after, draft?.before ?? page.draftHtml);
      if (canvas && (draft?.fallback || canvas.documentId === st.canvasDocumentId)) {
        st.canvasStatus = e.label ? `已定位「${e.label.slice(0, 28)}」` : '已定位目标';
        const selector = '[data-ps-id="' + CSS.escape(e.elementId) + '"]';
        return canvas.mark([{ selector, kind: 'target', label: e.label }]).then(() => {});
      }
      return;
    }
    if (e.type === 'thinking') {
      const last = st.items[st.items.length - 1];
      if (last?.role === 'tool' && last.tool?.status === 'running') return;
      push({
        id: uid('msg'),
        role: 'tool',
        content: '',
        tool: { name: 'thinking', label: e.label ?? '思考中…', status: 'running' }
      });
      return;
    }
    if (e.type === 'tool') {
      const open = [...st.items].reverse().find((i) => i.role === 'tool' &&
        i.tool?.status === 'running' && (i.tool.name === 'thinking' || i.tool.name === e.tool));
      if (open && e.result) {
        open.tool!.status = e.result === '成功' ? 'success' : 'error';
        open.tool!.label = e.label ?? open.tool!.label;
        open.content = e.result;
        void conversationReady.then(() => persistItem(st, open));
        return;
      }
      if (open && !e.result) {
        open.tool!.name = e.tool ?? 'tool';
        open.tool!.label = e.label ?? open.tool!.label;
        return;
      }
      push({
        id: uid('msg'),
        role: 'tool',
        content: e.result ?? '',
        tool: {
          name: e.tool ?? 'tool',
          label: e.label ?? e.tool ?? '工具',
          status: e.result === '成功' ? 'success' : e.result ? 'error' : 'running'
        }
      });
      return;
    }
    if (e.type === 'message' && e.content) {
      if (st.liveDraft) return;
      // 流式已经显示过正文：只更新那条气泡，别再推一条
      if (streamId) {
        const item = st.items.find((x) => x.id === streamId);
        if (item) item.content = e.content;
        const completed = { id: streamId, role: 'assistant' as const, content: e.content };
        void conversationReady.then(() => persistItem(st, completed));
        streamId = '';
        streaming = '';
        return;
      }
      push({ id: uid('msg'), role: 'assistant', content: e.content });
      return;
    }
    if (e.type === 'delta') {
      if (st.liveDraft) return;
      streaming += e.content ?? '';
      if (!streamId) {
        streamId = uid('msg');
        st.items.push({ id: streamId, role: 'assistant', content: '' });
      }
      const item = st.items.find((x) => x.id === streamId);
      if (item) item.content = streaming;
      return;
    }

    if (e.type === 'error') {
      if (st.aborted || /abort|已停止/i.test(String(e.content ?? ''))) return;
      push({
        id: uid('msg'),
        role: 'tool',
        content: e.content ?? '调用失败',
        tool: { name: 'error', label: '调用失败', status: 'error' }
      });
    }
  };

  const history = st.items
    .filter((i) => i.id !== userItem.id && (i.role === 'user' || i.role === 'assistant'))
    .slice(-8)
    .map((i) => ({
      id: i.id,
      conversationId: st.conversationId ?? 'local',
      role: i.role as 'user' | 'assistant',
      content: i.content,
      createdAt: nowISO()
    }));

  // 关键：不 await —— 任务在模块级跑完，组件卸载也不影响
  void runAgent(
    {
      projectId: input.projectId,
      pageId: input.pageId,
      element: input.element,
      selection: input.selection ?? [],
      requirements: input.requirements,
      backgroundPage: !!input.requirements?.length && !originCanvas,
      userInput: input.text,
      summary: st.summary
    },
    history,
    onEvent,
    provider,
    controller.signal
  )
    .then(async ({ proposal, text }) => {
      if (st.aborted) return;
      if (proposal) {
        await saveCanvasEdit(st, proposal);
        committed = true;
      } else if (page) {
        push({
          id: uid('msg'), role: 'tool', content: '页面和关联说明没有新增变化。',
          editReceipt: {pageId:page.id,before:page.draftHtml,after:page.draftHtml,changedElements:0,verifiedElements:0,status:'unchanged',summary:'页面和关联说明没有新增变化。'}
        });
      }
      if (input.pageId && text) push({ id: uid('msg'), role: 'assistant', content: text });
      void summarizeIfNeeded(st, provider);
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      // 用户主动停止时不要留错误气泡
      if (st.aborted || /abort|已停止/i.test(msg)) return;
      if (input.pendingRequirements?.length) restoreInput(st, input, msg);
      push({
        id: uid('msg'),
        role: 'tool',
        content: msg,
        tool: { name: 'error', label: '执行失败', status: 'error' }
      });
    })
    .finally(() => {
      for (const i of st.items) {
        if (i.role === 'tool' && i.tool?.name !== 'queue' && i.tool?.status === 'running') i.tool.status = st.aborted ? 'error' : 'success';
      }
      runningControllers.delete(st.key);
      st.text = '';
      finishTask(st, committed);
    });
}

async function presentCanvasEdit(st: ChatState, edit: DraftProposal, operation?: CanvasOperation) {
  if (st.aborted || st.pageId !== edit.pageId) return;
  const previous = st.liveDraft;
  const canvas = getCanvas(edit.pageId, previous?.after, edit.before);
  const attached = canvas;
  st.canvasStatus = 'AI 正在更新画布';
  const inPlace = operation && attached ? await attached.applyEdit(edit.after, operation) : false;
  if (!inPlace && !st.aborted) {
    const removals = edit.marks?.filter(({ kind }) => kind === 'remove');
    if (removals?.length && attached) await attached.mark(removals);
  }
  st.liveDraft = { ...edit, fallback: !inPlace || previous?.fallback };
  if (!inPlace && !st.aborted) {
    st.canvasStatus = '正在渲染更新后的页面';
    await nextTick();
    const preview = getCanvas(edit.pageId, edit.after, edit.before);
    await preview?.waitUntilReady();
  }
  if (!st.aborted) st.canvasStatus = '画布已更新';
}

async function saveCanvasEdit(st: ChatState, edit: DraftProposal) {
  if (edit.pageId !== st.pageId) throw new Error('此任务仅能修改发起时的页面');
  st.savingDraft = true;
  try {
    await pages.applyDraftChanges(st.projectId, [edit]);
  } catch (error) {
    const saved = await get<Page>('pages', edit.pageId).catch(() => undefined);
    const local = state.pages.find((page) => page.id === edit.pageId && page.projectId === st.projectId);
    if (local && saved?.projectId === st.projectId) Object.assign(local, saved);
    throw new Error('未能保存这轮修改，画布已恢复已保存的草稿。', { cause: error });
  }
  recordPageEdit(edit);
  st.appliedDraft = edit;
  const marks = canvasMarks(edit.before, edit.after);
  const canvas = getCanvas(edit.pageId, edit.after);
  const canvasReady = await canvas?.waitUntilReady().catch(() => false);
  const expectedDocument = new DOMParser().parseFromString(edit.after, 'text/html');
  const previousDocument = new DOMParser().parseFromString(edit.before, 'text/html');
  let verifiedElements = 0;
  if (canvas && canvasReady) {
    // Limit inspection work for large rewrites. Unchecked changes keep the result pending.
    for (const mark of marks.slice(0, 24)) {
      if (mark.kind === 'remove') {
        const found = await canvas.find('', mark.selector).catch(() => null);
        if (found?.ok && found.data?.matches === 0) verifiedElements++;
        continue;
      }
      const inspected = await canvas.inspect(mark.selector).catch(() => null);
      const actual = inspected?.data;
      const expected = expectedDocument.querySelector(mark.selector) as HTMLElement | null;
      if (!inspected?.ok || !actual || actual.matches !== 1 || !expected) continue;
      const textMatches = (expected.textContent ?? '').trim().slice(0, 400) === actual.text;
      const previous = previousDocument.querySelector(mark.selector);
      const attributes = new Set([...expected.getAttributeNames(), ...(previous?.getAttributeNames() ?? [])]);
      attributes.delete('style');
      const rendered = new DOMParser().parseFromString(actual.html, 'text/html').body.firstElementChild;
      const attributesMatch = rendered?.tagName === expected.tagName &&
        [...attributes].every(name => expected.getAttribute(name) === rendered.getAttribute(name));
      const styleProperties: Record<string, string> = {color:'color', 'background-color':'backgroundColor', 'background-image':'backgroundImage', 'font-size':'fontSize', 'font-weight':'fontWeight', display:'display', position:'position'};
      const styleMatches = Array.from(expected.style).every(name => {
        const property = styleProperties[name];
        const value = expected.style.getPropertyValue(name);
        if (!property || /var\(|inherit|initial|unset|%|rem|em\b/.test(value)) return false;
        return actual.styles[property] === value;
      });
      // Class-driven changes require computed-style checks from the editing tools.
      const classMatches = !previous || previous.getAttribute('class') === expected.getAttribute('class');
      if (textMatches && attributesMatch && styleMatches && classMatches && actual.visible) verifiedElements++;
    }
  }
  const receipt: AiEditReceipt = {
    pageId: edit.pageId, before: edit.before, after: edit.after,
    beforeDocument: edit.documentation?.before, afterDocument: edit.documentation?.after,
    changedElements: marks.length, verifiedElements,
    status: canvasReady && marks.length > 0 && verifiedElements === marks.length ? 'verified' : 'unverified',
    summary: changeSummary(edit.before, edit.after, edit.documentation?.before, edit.documentation?.after)
  };
  const item: ChatItem = { id: uid('msg'), role: 'tool', content: receipt.summary, editReceipt: receipt };
  st.items.push(item);
  await ensureConversation(st);
  await persistItem(st, item);
}

function finishTask(st: ChatState, committed: boolean) {
  if (st.liveDraft && !committed) st.restoreCanvas = (st.restoreCanvas ?? 0) + 1;
  st.liveDraft = undefined;
  st.savingDraft = false;
  if (!st.queue.length) {
    st.running = false;
    return;
  }
  // Keep the page reserved until its saved draft and canvas have synchronized.
  void nextTick(() => {
    const next = st.queue.shift();
    st.running = false;
    if (!next) return;
    st.items = st.items.filter(item => item.id !== next.itemId);
    sendChat(next.input);
  });
}

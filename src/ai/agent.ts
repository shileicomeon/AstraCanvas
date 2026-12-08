import type { AiMessage, AiProvider, ElementInfo } from '@/types';
import { ANNOTATION_TYPE_LABEL, MEMORY_LAYER_LABEL } from '@/types';
import { annotations } from '@/store/annotation';
import { memories } from '@/store/memory';
import { knowledge as knowledgeStore } from '@/store/knowledge';
import { pageDocuments } from '@/store/pageDocument';
import { pages } from '@/store/project';
import { state } from '@/store/state';
import { chatStream, type ChatMessage } from './client';
import { buildOutline, getTool, isEditorTool, toolSchemas, type DraftProposal } from './tools';
import { nextTick } from 'vue';
import { canvasMarks } from './pageEdit';
import type { CanvasFindData, CanvasOperation, ResolvedCanvasRequirement } from '@/editor/canvasBus';
import { getCanvas } from '@/editor/canvasBus';
import { businessSignature, changedDocumentSections, documentSections } from '@/lib/documentSections';

export interface AgentContext {
  projectId: string;
  pageId?: string | null;
  element?: ElementInfo | null;
  /** 用户在预览里多选出来的元素，要求一起处理 */
  selection?: { psId: string; tag: string; text: string }[];
  requirements?: ResolvedCanvasRequirement[];
  backgroundPage?: boolean;
  userInput: string;
  /** 超长对话的滚动摘要，替代原始历史，省 token */
  summary?: string;
}

export interface AgentStepEvent {
  type: 'thinking' | 'tool' | 'message' | 'error' | 'done' | 'delta' | 'draft' | 'focus';
  draft?: DraftProposal;
  operation?: CanvasOperation;
  elementId?: string;
  label?: string;
  tool?: string;
  args?: Record<string, unknown>;
  result?: string;
  content?: string;
}

const MAX_STEPS = 16;
/** 单次工具输出上限（字符），超出截断并显式告知模型 */
const TOOL_OUTPUT_LIMIT = 6000;
/** 页面 HTML 超过这个长度就只给结构清单，不再塞整页 */
const INLINE_HTML_LIMIT = 20000;

/** 按任务动态组装上下文，避免每次发送整个项目 */
/** 从切片里截出命中词附近的窗口，避免把 1200 字符整段塞进上下文 */
function snippetAround(chunk: string, query: string, size = 600): string {
  const terms = String(query ?? '').toLowerCase().split(/[\s，。,.、;；:：()（）\[\]【】]+/).filter((t) => t.length > 1);
  const lower = chunk.toLowerCase();
  let at = -1;
  for (const t of terms) {
    const i = lower.indexOf(t);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (at < 0) return chunk.slice(0, size);
  const start = Math.max(0, at - Math.floor(size / 3));
  return (start > 0 ? '…' : '') + chunk.slice(start, start + size) + (start + size < chunk.length ? '…' : '');
}

export function buildContext(ctx: AgentContext): string {
  const project = state.projects.find((p) => p.id === ctx.projectId);
  const page = ctx.pageId ? state.pages.find((p) => p.id === ctx.pageId) : null;
  const revision = page ? pages.currentRevision(page.id) : null;

  const contextRules = memories.contextRules(ctx.projectId, ctx.pageId, ctx.userInput);

  const pageAnnotations = page ? annotations.forPage(page.id) : [];

  const lines: string[] = [];
  lines.push('# 产品上下文');
  if (project) {
    lines.push('项目：' + project.name);
    lines.push('描述：' + (project.description || '（无）'));
    lines.push('类型：' + project.type + '｜状态：' + project.status);
    lines.push('页面清单：' + (state.pages.map((p) => p.name).join('、') || '（空）'));
  }

  if (page) {
    const html = page.draftHtml;
    const size = html.length;
    lines.push('');
    lines.push('# 当前页面');
    lines.push('名称：' + page.name + '（pageId: ' + page.id + '）');
    lines.push('版本：' + (revision?.versionLabel ?? '未发布草稿'));
    lines.push('HTML 长度：' + size + ' 字符');
    if (size <= INLINE_HTML_LIMIT) {
      lines.push('页面 HTML（完整）：');
      lines.push('```html');
      lines.push(html);
      lines.push('```');
    } else {
      const nodes = buildOutline(html, 100);
      lines.push('页面较大，下面只给结构清单（id | 节点 | 文本）。需要具体代码时用 page.get 分段读，或 page.search 定位。');
      lines.push('```text');
      for (const n of nodes) lines.push(n.id + ' | ' + n.node + ' | ' + n.text);
      lines.push('```');
    }
  }

  if (page) {
    const document = pageDocuments.forPage(page.id);
    if (document?.markdown.trim()) {
      lines.push('', '# 当前页面绑定的 Markdown 说明', '文件：' + document.fileName);
      lines.push('以下是当前页面的业务和交互说明：');
      lines.push(document.markdown.slice(0, 16000));
      lines.push('段落与模块关联：' + JSON.stringify(documentSections(document.markdown).map(section => ({ id: section.id, title: section.title, bindings: document.bindings?.filter(binding => binding.sectionId === section.id) ?? [] }))));
      if (document.markdown.length > 16000) lines.push('说明文档已截取至前 16000 个字符。');
    }
  }

  if (ctx.element) {
    lines.push('');
    lines.push('# 当前选中元素');
    lines.push('data-ps-id：' + ctx.element.id);
    lines.push('标签：<' + ctx.element.tag + '>' + (ctx.element.className ? ' class=' + ctx.element.className : ''));
    lines.push('文本：' + (ctx.element.text || '（无文本）'));
    lines.push('画布中的节点 HTML（可能由页面脚本生成）：' + ctx.element.outerHtml);
    lines.push('尺寸：' + ctx.element.rect.width + '×' + ctx.element.rect.height);
    lines.push(
      '关键样式：' +
        Object.entries(ctx.element.styles)
          .filter(([, v]) => v && v !== 'none' && v !== 'normal')
          .slice(0, 14)
          .map(([k, v]) => k + '=' + v)
          .join('; ')
    );
  }

  if (ctx.selection && ctx.selection.length) {
    lines.push('');
    lines.push('# 已多选元素（共 ' + ctx.selection.length + ' 个，用户要求一起处理）');
    for (const s of ctx.selection.slice(0, 30)) lines.push('- ' + s.psId + '  <' + s.tag + '>  ' + (s.text || '（无文本）'));
    lines.push('处理方式：同类改动优先用 page.styleMany 一次改完（elementIds = 上面的 psId 列表）；文字用 page.edit setText 逐个改。改完用 preview.inspect 抽查 1 个元素确认生效。');
  }

  if (page && ctx.requirements?.length) {
    lines.push('', '# 本轮点选要求', '发起页：' + page.name + '（' + page.id + '）');
    lines.push('每条要求已由画布核验。用 page_edit 的 requirementId 指定序号，工具会绑定准确的 elementId。直接增删改优先用具体操作。脚本生成的元素改文字或样式时，先用 page_search 定位渲染模板。');
    if (ctx.backgroundPage) lines.push('本页在后台执行。请用已核验的目标编辑本页草稿，并用 page_get 或 page_outline 核对结果。');
    for (const [index, row] of ctx.requirements.entries()) {
      lines.push(JSON.stringify({ requirementId: String(index + 1), text: row.text, elementId: row.match.elementId, selector: row.match.selector, html: row.match.html }));
    }
  }

  // 知识库：按本次问题自动检索，命中才注入（不命中不占 token）
  const kbHits = ctx.userInput.trim()
    ? knowledgeStore.search(ctx.userInput, ctx.projectId, 3).filter((h) => h.score > 0).slice(0, 2)
    : [];
  if (kbHits.length) {
    lines.push('');
    lines.push('# 知识库摘录（按问题自动检索，来自外部文档）');
    for (const h of kbHits) lines.push('- 《' + h.title + '》：' + snippetAround(h.chunk, ctx.userInput, 600));
    lines.push('需要更多细节时用 knowledge.search 精确检索。');
  }

  if (pageAnnotations.length) {
    lines.push('');
    lines.push('# 页面注释');
    for (const a of pageAnnotations.slice(0, 30)) {
      lines.push(
        '- [' + ANNOTATION_TYPE_LABEL[a.type] + '][' + a.status + ']' + (a.elementId ? ' 元素 ' + a.elementId : ' 位置批注') + '：' + a.content
      );
    }
  }

  if (contextRules.length) {
    lines.push('', '# 已确认的项目规则');
    for (const rule of contextRules) {
      lines.push('- [' + MEMORY_LAYER_LABEL[rule.layer] + '／' + rule.type + '] ' + rule.content.slice(0, 1200));
    }
  }

  if (ctx.summary) {
    lines.push('');
    lines.push('# 之前的对话摘要');
    lines.push(ctx.summary);
  }

  return lines.join('\n');
}

const SYSTEM_PROMPT = [
  '你是 ProductSpace 内置的 AI 产品助手，服务于产品经理与开发者。',
  '',
  '工作原则：',
  '1. 页面 HTML 是产品的核心资产。修改前先理解现有结构，不要整页重写。',
  '2. 所有修改都通过工具完成，禁止凭空编造结果。写完必须告诉用户改了什么。',
  '3. 修改只落到草稿（draft），不会自动覆盖已发布版本。',
  '4. 遵循已确认的项目规则。只有用户明确要求记住长期规则或决策时，才用 memory.propose 提交待确认规则。',
  '5. 需要精确定位元素时，使用 data-ps-id；大页面先用 page.outline 看结构，再用 page.get(offset,limit) 分段读，不要要求整页。',
  '6. 改完交互或布局，用 preview.inspect / preview.click 在画布里实测一次再回复，不要只凭想象断言“已完成”。',
  '改纯色背景使用 background，同时核对 backgroundImage。backgroundColor 透明时仍可能显示渐变。工具失败时按返回的错误纠正调用，只有工具实际写入了草稿才能声称修改完成。',
  '7. 需要新页面时用 page.create；发布用 release.publish（会自动把草稿存成版本）。',
  '8. 回答使用简体中文，简洁、具体、可执行。涉及代码时使用代码块。',
  '9. 页面绑定了 Markdown 时，功能、业务文案、流程或交互改变必须调用 document_get 和 document_edit 更新所有受影响的说明段落。保留段落 ID 和模块关联。HTML 与说明一起保存。配色、字体、圆角等纯视觉变化跳过说明修改。只同步说明时使用 document_edit，保留 HTML。新建说明按模块分别调用 document_edit，可用 elementId 关联源码模块。',
  '',
  '可用工具已通过 function calling 提供。优先调用工具，再总结。少调用、少读全文，能用结构清单就不要整页 HTML。'
].join('\n');

/** 运行一轮 Agent：模型 → 工具 → 模型 …… 直到收敛 */
export async function runAgent(
  ctx: AgentContext,
  history: AiMessage[],
  onEvent: (e: AgentStepEvent) => void | Promise<void>,
  provider: AiProvider,
  signal?: AbortSignal
): Promise<{ text: string; proposal?: DraftProposal }> {
  const page = state.pages.find((item) => item.id === ctx.pageId && item.projectId === ctx.projectId);
  const document = page ? pageDocuments.forPage(page.id) : null;
  const documentSnapshot = document ? JSON.parse(JSON.stringify(document)) : null;
  const draft: DraftProposal | undefined = page ? { pageId: page.id, before: page.draftHtml, after: page.draftHtml,
    documentation: { before: documentSnapshot, after: documentSnapshot ? JSON.parse(JSON.stringify(documentSnapshot)) : null } } : undefined;
  const documentationRequest = /说明|文档|markdown|\bmd\b/i.test(ctx.userInput) && /同步|更新|生成|编写|修改|创建|补充|添加|改/.test(ctx.userInput);
  const requestTexts = ctx.requirements?.length ? ctx.requirements.map(row => row.text) : [ctx.userInput];
  const functionalRequest = requestTexts.some(text => /交互|功能|流程|点击|跳转|提交|校验|隐藏|显示|禁用|启用|筛选|排序|必填|多选|单选|展开|收起/.test(text));
  const visualOnly = !documentationRequest && requestTexts.every(text => /颜色|红色|蓝色|绿色|紫色|橙色|黑色|白色|金色|背景|配色|字体|字号|圆角|阴影|边框/.test(text) &&
    !/交互|功能|流程|点击|跳转|提交|校验|新增|删除|移除|隐藏|显示|禁用|启用|文案|文字|内容|数据|购物车数量/.test(text));
  let verifiedNoop = false;
  let attemptedDocumentEdit = false;
  const documentChanged = () => JSON.stringify(draft?.documentation?.before) !== JSON.stringify(draft?.documentation?.after);
  function synchronizationError(): string {
    if (!draft || draft.before === draft.after || visualOnly || !documentSnapshot?.markdown.trim()) return '';
    if (!functionalRequest && businessSignature(draft.before) === businessSignature(draft.after)) return '';
    const after = draft.documentation?.after;
    if (!after || after.markdown === documentSnapshot.markdown) return '页面功能已变化，尚未更新对应 Markdown。请用 document_get 和 document_edit 同步说明。';
    const oldSections = documentSections(documentSnapshot.markdown);
    const newSections = documentSections(after.markdown);
    const pending = changedDocumentSections(draft.before, draft.after, documentSnapshot.bindings ?? [])
      .filter(id => oldSections.find(section => section.id === id)?.markdown === newSections.find(section => section.id === id)?.markdown);
    return pending.length ? '以下受影响模块的说明尚未更新，请逐段调用 document_edit：' + pending.join('、') : '';
  }
  const finish = (text: string) => {
    const error = synchronizationError();
    if (error) throw new Error(error + '本轮页面和说明均未保存。');
    if (draft?.documentation?.after && (draft.before !== draft.after || attemptedDocumentEdit)) {
      draft.documentation.after = { ...draft.documentation.after, htmlSignature: businessSignature(draft.after) };
    }
    const changed = draft && (draft.before !== draft.after || documentChanged());
    return { text: verifiedNoop && !changed ? '本次设置与现有源码一致，已核对画布，本轮没有新增修改。' : text,
      proposal: changed ? { ...draft, documentation: documentChanged() ? draft.documentation : undefined, marks: canvasMarks(draft.before, draft.after) } : undefined };
  };
  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT + (page
      ? '\n页面 HTML 编辑只修改当前页，实时更新画布，任务成功后自动保存当前页草稿。新增元素用 page_edit 的 insertHtml，删除用 remove；未选中时用 preview_find 按可见文案定位，存在多个匹配时请用户选中。节点由脚本生成时，用 page_search 定位原始模板，再用精确 replace 修改源代码。没有成功修改就明确说明。'
      : '') },
    { role: 'system', content: buildContext(ctx) },
    ...history
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .slice(-16)
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content })),
    { role: 'user', content: ctx.userInput }
  ];

  const tools = provider.capabilities?.tools === false ? [] : toolSchemas(!!ctx.pageId);
  let finalText = '';
  const editingRequest = !!page && (!!ctx.requirements?.length || (
    /修改要求|改成|改为|变成|调成|修改|调整|添加|删除|移除|新增|去掉|设置|替换|优化|重构/.test(ctx.userInput) &&
    !/怎么|如何|为什么|什么原因|解释|分析/.test(ctx.userInput)
  ));
  let attemptedEdit = false;
  let repairAttempts = 0;
  let lastEditError = '';
  const callCache = new Map<string, string>();

  for (let step = 0; step < MAX_STEPS; step++) {
    if (signal?.aborted) throw new Error('已停止');
    onEvent({ type: 'thinking', label: step === 0 ? '正在理解产品上下文…' : '正在分析工具返回结果…' });

    let result;
    try {
      result = await chatStream({ provider, messages, tools, signal }, {
        onDelta: (d: string) => { if (!page) onEvent({ type: 'delta', content: d }); }
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : '模型调用失败';
      onEvent({ type: 'error', content: message });
      throw err;
    }

    const assistantMsg = result.message;
    if (assistantMsg.content) finalText = assistantMsg.content;

    const calls = assistantMsg.tool_calls ?? [];
    if (!calls.length) {
      const syncError = synchronizationError();
      const missingEdit = draft && draft.after === draft.before && !documentChanged() && !verifiedNoop &&
        ((editingRequest && !documentationRequest) || attemptedEdit || (documentationRequest && !attemptedDocumentEdit));
      if (syncError || missingEdit) {
        if (tools.length && repairAttempts < 2 && step < MAX_STEPS - 1) {
          repairAttempts++;
          messages.push({ role: 'assistant', content: assistantMsg.content ?? '' });
          messages.push({ role: 'user', content: syncError || (documentationRequest
            ? '执行校验未通过，请实际调用 document_edit 完成说明的更新。'
            : '执行校验未通过：本轮页面 HTML 没有任何修改。' +
            (lastEditError ? '最近一次编辑失败：' + lastEditError : '') +
            '请继续实际调用 page_edit 或 page_styleMany 完成原要求，再检查画布。源元素不存在时先查源 ID 或渲染模板，不要重复宣称已完成。') });
          onEvent({ type: 'thinking', label: '修改尚未写入，正在纠正工具调用…' });
          continue;
        }
        throw new Error(syncError ? syncError + '本轮页面和说明均未保存。' : '本轮修改未生效，页面草稿没有变化。' + (lastEditError || '模型未执行有效的编辑，请重试或切换支持工具调用的模型。'));
      }
      if (!page && assistantMsg.content) onEvent({ type: 'message', content: assistantMsg.content });
      onEvent({ type: 'done' });
      return finish(finalText);
    }

    if (assistantMsg.content) onEvent({ type: 'message', content: assistantMsg.content });
    messages.push({ role: 'assistant', content: assistantMsg.content ?? '', tool_calls: calls });

    for (const call of calls) {
      if (signal?.aborted) throw new Error('已停止');
      const name = call.function.name;
      let args: Record<string, any> = {};
      try {
        args = JSON.parse(call.function.arguments || '{}');
      } catch {
        args = {};
      }
      onEvent({ type: 'tool', tool: name, args, label: '调用 ' + name });

      const tool = getTool(name);
      if (!tool) {
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify({ ok: false, error: '未知工具 ' + name }) });
        onEvent({ type: 'tool', tool: name, result: '未知工具', label: name + ' 失败' });
        continue;
      }

      // 同参数重复调用直接复用结果：模型经常来回重问同一个问题，白烧 token
      const cacheKey = name + '::' + JSON.stringify(args);
      const cacheable = ['project.get', 'page.list', 'page.get', 'page.outline', 'page.search', 'knowledge.search'].includes(tool.name);
      const cached = cacheable ? callCache.get(cacheKey) : undefined;
      let output: string;
      if (cached) {
        output = cached;
        onEvent({ type: 'tool', tool: name, args, result: '成功', label: name + '（复用结果）' });
      } else {
        try {
          const before = draft?.after;
          const sameProject = state.pages.every((item) => item.projectId === ctx.projectId) &&
            state.settings.lastProjectId === ctx.projectId;
          const isDraftEdit = tool.name === 'page.edit' || tool.name === 'page.styleMany';
          if (isDraftEdit) attemptedEdit = true;
          const isPreviewTool = tool.name.startsWith('preview.');
          const isDocumentTool = tool.name.startsWith('document.');
          const isPageWrite = isDraftEdit || isDocumentTool || tool.name === 'annotation.create';
          if (isPreviewTool) await nextTick();
          const requirements = ctx.requirements ?? [];
          const nodeEdit = tool.name === 'page.edit' && ['remove', 'setText', 'setStyle', 'insertHtml'].includes(args.mode);
          const requirementId = args.requirementId === undefined ? '' : String(args.requirementId);
          const picked = nodeEdit && requirements.length ? (
            requirementId
              ? requirements.find((_, index) => String(index + 1) === requirementId)
              : args.elementId
                ? requirements.find(row => row.match.elementId === args.elementId)
                : requirements.length === 1 ? requirements[0] : undefined
          ) : undefined;
          const targetPage = typeof args.pageId === 'string' ? args.pageId : ctx.pageId;
          const denied = visualOnly && tool.name === 'document.edit' ? '本轮是纯视觉修改，请保留现有 Markdown 说明。'
            : !sameProject ? '项目已切换，请返回原项目后重试'
            : ctx.pageId && !isEditorTool(tool.name) ? '请在项目管理界面执行此操作'
            : (isDraftEdit || (ctx.pageId && (isPageWrite || isPreviewTool))) && (!draft || targetPage !== draft.pageId)
              ? '此任务仅能修改发起时的页面' : '';
          const scopedArgs = tool.name.startsWith('memory.') ? { ...args, projectId: ctx.projectId, contextPageId: ctx.pageId }
            : isPreviewTool ? { ...args, pageId: ctx.pageId }
            : (page && (isPageWrite || ['page.get', 'page.outline', 'annotation.list'].includes(tool.name)))
              ? { ...args, pageId: targetPage } : args;
          const missingAnchor = requirements.length && nodeEdit && !picked;
          const outsideSelection = requirements.length && tool.name === 'page.styleMany' && Array.isArray(args.elementIds) &&
            args.elementIds.some(id => !requirements.some(row => row.match.elementId === id));
          const res = denied || missingAnchor || outsideSelection
            ? { ok: false, error: denied || '请使用本轮点选要求中的 requirementId，或传入该条要求已核验的 elementId。' }
            : await tool.run(picked ? { ...scopedArgs, elementId: picked.match.elementId } : scopedArgs, draft, picked?.match);
          if (isDraftEdit) lastEditError = res.ok ? '' : res.error ?? '编辑失败';
          if (tool.name === 'document.edit' && res.ok) attemptedDocumentEdit = true;
          if (isDraftEdit) verifiedNoop = false;
          if (res.ok && draft && before !== undefined && draft.after !== before) {
            callCache.clear();
            const marks = canvasMarks(before, draft.after);
            await onEvent({ type: 'draft', draft: { ...draft, marks }, operation: res.canvasOperation });
          } else if (res.ok && tool.name === 'preview.find') {
            const found = res.data as CanvasFindData;
            if (found.matches === 1 && found.elements[0]?.elementId) {
              await onEvent({ type: 'focus', elementId: found.elements[0].elementId, label: String(args.text ?? '') });
            }
          }
          // Return rendered styles with the write receipt, so the next model turn
          // can catch CSS conflicts without relying on a separate inspection call.
          const operation = res.canvasOperation;
          if (res.ok && draft && operation?.kind === 'style') {
            await nextTick();
            const canvas = getCanvas(draft.pageId, draft.after, draft.before);
            const checks = await Promise.all(operation.elementIds.slice(0, 6).map(async id => {
              const checked = await canvas?.inspect('[data-ps-id="' + CSS.escape(id) + '"]');
              return { elementId: id, ok: checked?.ok ?? false, styles: checked?.data?.styles,
                error: checked?.error ?? (!canvas ? '当前画布未打开，尚未核验渲染效果' : undefined) };
            }));
            res.data = { ...(res.data as Record<string, unknown>), rendered: { checked: checks.length, total: operation.elementIds.length, elements: checks } };
            verifiedNoop = before === draft.after && checks.length === operation.elementIds.length && checks.every(check => check.ok);
          }
          const raw = JSON.stringify(res.ok ? { ok: true, data: res.data } : { ok: false, error: res.error });
          output = raw.length > TOOL_OUTPUT_LIMIT
            ? raw.slice(0, TOOL_OUTPUT_LIMIT) + '…[已截断，共 ' + raw.length + ' 字符，需要更多请缩小范围重查]'
            : raw;
          if (cacheable) callCache.set(cacheKey, output);
          onEvent({ type: 'tool', tool: name, args, result: res.ok ? '成功' : res.error, label: name + (res.ok ? ' 完成' : ' 失败') });
        } catch (err) {
          if (tool.name === 'page.edit' || tool.name === 'page.styleMany') lastEditError = err instanceof Error ? err.message : String(err);
          output = JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) });
          onEvent({ type: 'tool', tool: name, args, result: '异常', label: name + ' 异常' });
        }
      }
      messages.push({ role: 'tool', tool_call_id: call.id, content: output });
    }
  }

  if (draft && draft.before === draft.after && !documentChanged() && ((editingRequest && !documentationRequest) || attemptedEdit || (documentationRequest && !attemptedDocumentEdit))) {
    throw new Error('已达到本轮执行步数上限，修改尚未写入页面。' + lastEditError);
  }
  onEvent({ type: 'done' });
  return finish('已达到本轮执行步数上限。' + (draft && draft.before !== draft.after
    ? '已保留本轮产生的页面修改，请检查画布确认剩余要求。' : '本轮没有修改页面。'));
}

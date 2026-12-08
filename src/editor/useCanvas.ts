import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { Annotation, DocumentBinding, ElementInfo } from '@/types';
import { BRIDGE_SCRIPT } from './bridge';
import { PREVIEW_CSP, injectCsp, sanitizeForPreview } from './sanitize';
import type { CanvasBridgeApi, CanvasRequirementPick } from './canvasBus';
import { prototypeMetadata, prototypeStorage, savePrototypeStorage } from '@/lib/prototypeRuntime';

export interface CanvasOptions {
  annotations: () => Annotation[];
  showAnnotations: () => boolean;
  onHtmlChange: (pageId: string, html: string, before: string) => void;
  onHistoryCommand?: (direction: 'undo' | 'redo') => void;
  onAnnotationClick: (id: string) => void;
  onBubbleClick: (id: string) => void;
  onCommentSubmit: (payload: {
    anchorId: string | null;
    x: number;
    y: number;
    content: string;
    relX?: number | null;
    relY?: number | null;
    scope?: string | null;
    viewPath?: string[];
    elementSelector?: string;
  }) => void;
  onCommentModeChange?: (on: boolean) => void;
  /** 运行时节点补丁：页面脚本重建节点后要重贴的样式 */
  onPatch?: (patch: { sig: string; style: string }) => void;
  onMultiSelect?: (items: { psId: string; tag: string; text: string }[]) => void;
  onSpecClick?: (payload: { psId: string | null; text: string; tag: string }) => void;
  onModeChange?: (mode: 'design' | 'preview') => void;
  onRequirementPick?: (pageId: string, pick: CanvasRequirementPick) => void;
  onRequirementExit?: () => void;
  onDocumentSection?: (sectionId: string) => void;
  onDocumentBind?: (target: Omit<DocumentBinding, 'sectionId'>) => void;
  onToast?: (message: string) => void;
  prototypePages?: () => { id: string; html: string }[];
  onPrototypeNavigate?: (pageId: string) => boolean | void | Promise<boolean | void>;
}

/**
 * iframe 画布控制器：宿主侧消息代理。
 * 桥接脚本注入到 iframe 内，宿主只通过 postMessage 通信，不直接访问 iframe DOM。
 */
export function useCanvas(readOnly = false) {
  const iframeRef = ref<HTMLIFrameElement | null>(null);
  const selected = ref<ElementInfo | null>(null);
  const ready = ref(false);
  const hoverTag = ref<string | null>(null);
  const currentHtml = ref('');

  let opts: CanvasOptions | null = null;
  let lastHtml = '';
  let pageId: string | null = null;
  const document = ref('');
  let navigationCheck: ReturnType<typeof setTimeout> | undefined;
  const pendingReplies = new Map<string, (payload: any) => void>();
  let currentMode: 'design' | 'preview' = 'preview';
  let pendingPatches: { sig: string; style: string }[] = [];
  let documentLinks: DocumentBinding[] = [];
  let prototypeHref = '';
  let prototypeNavigation = 0;

  function setDocumentLinks(links: DocumentBinding[]) {
    documentLinks = links.map(link => ({ ...link }));
    post({ type: 'setDocumentLinks', links: documentLinks });
  }

  /**
   * 唯一文档：保留页面原始交互（script / on* / 外链）并注入桥接脚本。
   * 设计 / 预览只是「交互模式」切换，不重载文档 —— 这样在设计模式点选、拖动时
   * 页面不会退回首屏或丢失当前视图状态。
   */
  function buildSrcdoc(html: string): string {
    const cleaned = injectCsp(sanitizeForPreview(html), PREVIEW_CSP);
    const metadata = prototypeMetadata(html);
    const context = metadata ? 'window.__PS_PROTOTYPE_CONTEXT__=' + JSON.stringify({
      href: prototypeHref || metadata.path, storage: prototypeStorage(metadata.packageId)
    }).replace(/</g, '\\u003c') + ';' : '';
    const tag = '<script data-ps-bridge data-document="' + document.value + '"' +
      (readOnly ? ' data-read-only' : '') + '>' + context + BRIDGE_SCRIPT + '</script>';
    const csp = /<meta http-equiv="Content-Security-Policy"[^>]*>/i;
    if (csp.test(cleaned)) return cleaned.replace(csp, (meta) => meta + tag);
    if (/<body[^>]*>/i.test(cleaned)) return cleaned.replace(/<body[^>]*>/i, (body) => '<head>' + tag + '</head>' + body);
    return tag + cleaned;
  }

  function load(html: string, nextPageId: string | null = pageId) {
    const frame = iframeRef.value;
    if (!frame) return;
    const metadata = prototypeMetadata(html);
    if (!metadata || !prototypeHref || decodeURIComponent(new URL(prototypeHref, 'https://prototype.invalid/').pathname.slice(1)) !== metadata.path) {
      prototypeHref = metadata?.path ?? '';
    }
    clearTimeout(navigationCheck);
    lastHtml = html;
    currentHtml.value = html;
    pageId = nextPageId;
    document.value = Math.random().toString(36).slice(2);
    ready.value = false;
    selected.value = null;
    for (const resolve of pendingReplies.values()) resolve({ ok: false, error: '画布已切换' });
    pendingReplies.clear();
    const marker = frame as HTMLIFrameElement & { __psGuard?: boolean };
    if (!marker.__psGuard) {
      marker.__psGuard = true;
      frame.addEventListener('load', () => {
        if (frame === iframeRef.value) window.setTimeout(guardNavigation, 60);
      });
    }
    frame.srcdoc = buildSrcdoc(html);
  }

  async function navigatePrototype(href: string) {
    const metadata = prototypeMetadata(lastHtml);
    if (!metadata || !opts?.onPrototypeNavigate) return;
    const url = new URL(href, 'https://prototype.invalid/' + metadata.path);
    const path = decodeURIComponent(url.pathname.slice(1));
    const target = opts.prototypePages?.().find(candidate => {
      const entry = prototypeMetadata(candidate.html);
      return entry?.packageId === metadata.packageId && entry.path === path;
    });
    if (!target) { opts.onToast?.('原型中没有找到页面「' + path + '」，请确认导入了完整文件夹'); return; }
    const sequence = ++prototypeNavigation;
    const previousHref = prototypeHref;
    prototypeHref = url.pathname + url.search + url.hash;
    const previousDocument = document.value;
    const accepted = await opts.onPrototypeNavigate(target.id);
    if (sequence !== prototypeNavigation) return;
    if (accepted === false) { prototypeHref = previousHref; return; }
    if (previousDocument === document.value && target.id === pageId) load(lastHtml, target.id);
  }

  function setMode(mode: 'design' | 'preview') {
    currentMode = mode;
    // 只切换交互模式，文档保持不动（页面脚本已跑过的状态、滚动位置都保留）
    post({ type: 'setMode', mode });
  }

  /**
   * 兜底：页面里如果有脚本强行导航（location.assign / form target / window.top 等），
   * iframe 会离开 about:srcdoc。这里检测到就立刻重放当前内容，避免画布变成"应用套娃"。
   */
  function guardNavigation() {
    clearTimeout(navigationCheck);
    navigationCheck = setTimeout(() => {
      load(lastHtml);
      opts?.onToast?.('画布被页面跳转打断，已恢复当前草稿');
    }, 1200);
    post({ type: 'ping' });
  }

  /** 向画布发一条请求并等待回包（AI 自检用） */
  function canvasRequest(type: string, payload: Record<string, unknown>, timeout = 4000): Promise<any> {
    return new Promise((resolve) => {
      if (!iframeRef.value) {
        resolve({ ok: false, error: '画布未打开' });
        return;
      }
      const reqId = Math.random().toString(36).slice(2) + Date.now().toString(36);
      pendingReplies.set(reqId, resolve);
      post({ type, reqId, ...payload });
      setTimeout(() => {
        if (pendingReplies.has(reqId)) {
          pendingReplies.delete(reqId);
          resolve({ ok: false, error: '画布未在 ' + Math.round(timeout / 1000) + ' 秒内响应' });
        }
      }, timeout);
    });
  }

  function post(message: Record<string, unknown>) {
    iframeRef.value?.contentWindow?.postMessage({ ...message, source: 'ps-host', documentId: document.value }, '*');
  }

  async function syncEdits() {
    if (ready.value) await canvasRequest('sync', {}, 750);
  }

  /** 渲染评论气泡（归一化坐标 + 状态 + 内容） */
  function refreshBubbles() {
    if (!opts) return;
    if (!opts.showAnnotations()) {
      post({ type: 'clearBubbles' });
      return;
    }
    const list = opts.annotations().filter((a) => a.target === 'point' && a.x !== null && a.y !== null);
    post({
      type: 'bubbles',
      bubbles: list.map((a, i) => ({
        id: a.id,
        index: i + 1,
        x: a.x,
        y: a.y,
        status: a.status,
        content: a.content,
        psId: a.elementId ?? null,
        relX: a.anchorRelX ?? null,
        relY: a.anchorRelY ?? null,
        scope: a.scope ?? null
      }))
    });
  }

  /** 进入/退出评论模式（点击画布处即弹评论气泡） */
  function setCommentMode(on: boolean) {
    post({ type: 'setCommentMode', on });
  }

  /** 在选中元素（或页面某位置）打开评论输入气泡 */
  function openCommentBubble(anchorId: string | null, x: number, y: number) {
    post({ type: 'openCommentBubble', anchorId, x, y });
  }

  function closeCommentBubble() {
    post({ type: 'closeCommentBubble' });
  }

  /** 从右侧评论列表跳转到画布上的评论位置（锚点元素或坐标） */
  function focusAnnotation(payload: { psId: string | null; x: number | null; y: number | null; scope?: string | null; viewPath?: string[]; selector?: string | null }) {
    // Vue stores expose reactive arrays, which postMessage cannot clone.
    post({ type: 'focusAnnotation', ...payload, viewPath: [...(payload.viewPath ?? [])] });
  }

  function refreshMarkers() {
    if (!opts) return;
    if (!opts.showAnnotations()) {
      post({ type: 'clearMarkers' });
      return;
    }
    const list = opts.annotations().filter((a) => a.target === 'point' && a.x !== null && a.y !== null);
    post({
      type: 'markers',
      markers: list.map((a, i) => ({ id: a.id, index: i + 1, x: a.x, y: a.y, status: a.status }))
    });
  }

  function setStyle(prop: string, value: string) {
    if (!selected.value) return;
    post({ type: 'setStyle', id: selected.value.id, prop, value });
  }

  function setStyleBatch(styles: Record<string, string>) {
    if (!selected.value) return;
    post({ type: 'setStyleBatch', id: selected.value.id, styles });
  }

  /** 把一串 CSS 文本发给画布，批量应用到多个元素（多选批量处理用） */
  function styleMany(ids: string[], css: string) {
    const styles: Record<string, string> = {};
    css.split(';').forEach((kv) => {
      const i = kv.indexOf(':');
      if (i > 0) styles[kv.slice(0, i).trim()] = kv.slice(i + 1).trim();
    });
    if (!ids.length || !Object.keys(styles).length) return;
    post({ type: 'styleMany', ids, styles });
  }

  /** 进入/退出多选模式（点页面元素累加选中，交给 AI 一起处理） */
  function setMultiSelect(on: boolean) {
    post({ type: 'setMultiSelect', on });
  }

  function setSpecMode(on: boolean) {
    post({ type: 'setSpecMode', on });
  }

  function setSpecs(list: { psId: string; title: string; content: string }[]) {
    post({ type: 'setSpecs', list });
  }

  /** 把已保存的运行时补丁下发给画布（切页时调） */
  function setPatches(list: { sig: string; style: string }[]) {
    pendingPatches = list.slice();
    if (ready.value) post({ type: 'setPatches', list: pendingPatches });
  }

  function clearPatches() {
    pendingPatches = [];
    post({ type: 'clearPatches' });
  }

  /** 从多选集合里去掉一个元素 */
  function multiRemove(psId: string) {
    post({ type: 'multiRemove', psId });
  }

  /** 清空多选（保持多选模式） */
  function multiClear() {
    post({ type: 'multiClear' });
  }

  function deleteSelected() {
    if (!selected.value) return;
    post({ type: 'delete', id: selected.value.id });
  }

  function duplicateSelected() {
    if (!selected.value) return;
    post({ type: 'duplicate', id: selected.value.id });
  }

  function insertHtml(html: string, position: 'append' | 'before' | 'after' | 'prepend' = 'append') {
    post({ type: 'insert', html, parentId: selected.value?.id ?? null, position });
  }

  function reorder(direction: 'up' | 'down') {
    if (!selected.value) return;
    post({ type: 'reorder', id: selected.value.id, direction });
  }

  function selectById(id: string | null) {
    if (!id) {
      post({ type: 'clearSelection' });
      selected.value = null;
      return;
    }
    post({ type: 'selectById', id });
    post({ type: 'scrollTo', id });
  }

  function onMessage(e: MessageEvent) {
    const data = e.data;
    if (e.source !== iframeRef.value?.contentWindow || data?.source !== 'ps-bridge' || data.documentId !== document.value) return;

    switch (data.type) {
      case 'prototype-navigate':
        if (typeof data.href === 'string') void navigatePrototype(data.href);
        break;
      case 'prototype-storage': {
        const metadata = prototypeMetadata(lastHtml);
        if (metadata && data.storage && typeof data.storage === 'object') savePrototypeStorage(metadata.packageId, data.storage);
        break;
      }
      case 'pong':
        clearTimeout(navigationCheck);
        break;
      case 'ready':
        ready.value = true;
        post({ type: 'setMode', mode: currentMode });
        if (pendingPatches.length) post({ type: 'setPatches', list: pendingPatches });
        post({ type: 'setDocumentLinks', links: documentLinks });
        refreshMarkers();
        refreshBubbles();
        break;
      case 'select':
        selected.value = data.element ?? null;
        hoverTag.value = data.element?.tag ?? null;
        break;
      case 'patch':
        opts?.onPatch?.({ sig: String(data.sig ?? ''), style: String(data.style ?? '') });
        break;
      case 'change':
        if (readOnly) break;
        if (pageId && typeof data.html === 'string') {
          const before = lastHtml;
          lastHtml = data.html;
          currentHtml.value = data.html;
          opts?.onHtmlChange(pageId, data.html, before);
        }
        if (data.element) selected.value = data.element;
        break;
      case 'history-command':
        opts?.onHistoryCommand?.(data.direction === 'redo' ? 'redo' : 'undo');
        break;
      case 'annotation-click':
        opts?.onAnnotationClick(data.id);
        break;
      case 'bubble-click':
        opts?.onBubbleClick(data.id);
        break;
      case 'comment-submit':
      case 'comment-submit-mode':
        opts?.onCommentSubmit(data);
        break;
      case 'spec-click':
        opts?.onSpecClick?.({ psId: data.psId ?? null, text: data.text ?? '', tag: data.tag ?? '' });
        break;
      case 'multi-select':
        opts?.onMultiSelect?.((data.items ?? []) as { psId: string; tag: string; text: string }[]);
        break;
      case 'comment-mode':
        opts?.onCommentModeChange?.(!!data.on);
        break;
      case 'mode-changed':
        currentMode = data.mode === 'design' ? 'design' : 'preview';
        opts?.onModeChange?.(currentMode);
        break;
      case 'requirement-pick':
        if (pageId) opts?.onRequirementPick?.(pageId, { target: data.target, match: data.match, point: data.point });
        break;
      case 'requirement-exit':
        opts?.onRequirementExit?.();
        break;
      case 'document-section':
        opts?.onDocumentSection?.(String(data.sectionId ?? ''));
        break;
      case 'document-bind':
        opts?.onDocumentBind?.(data.target);
        break;
      case 'toast':
        opts?.onToast?.(String(data.message ?? ''));
        break;
      case 'sync-result':
      case 'markEdits-result':
      case 'resolveRequirement-result':
      case 'applyEdit-result':
      case 'find-result':
      case 'inspect-result':
      case 'click-result': {
        const resolve = data.reqId ? pendingReplies.get(String(data.reqId)) : undefined;
        if (resolve) {
          pendingReplies.delete(String(data.reqId));
          resolve(data);
        }
        break;
      }
    }
  }

  onMounted(() => {
    window.addEventListener('message', onMessage);
  });
  onBeforeUnmount(() => {
    window.removeEventListener('message', onMessage);
    clearTimeout(navigationCheck);
  });

  function forTool(targetPage: string, html?: string): CanvasBridgeApi | null {
    if (targetPage !== pageId || (html !== undefined && html !== lastHtml)) return null;
    const targetDocument = document.value;
    function isCurrent() {
      return targetDocument === document.value && !!iframeRef.value?.isConnected && (html === undefined || html === lastHtml);
    }
    async function waitUntilReady() {
      if (!ready.value) {
        await new Promise<void>((resolve) => {
          const stop = watch([ready, document], ([loaded]) => {
            if (loaded || targetDocument !== document.value) finish();
          });
          const timer = setTimeout(finish, 8000);
          function finish() { stop(); clearTimeout(timer); resolve(); }
        });
      }
      return ready.value && isCurrent();
    }
    async function request(type: string, payload: Record<string, unknown>) {
      if (!await waitUntilReady()) {
        return { ok: false, error: '目标画布已切换或尚未加载' };
      }
      return canvasRequest(type, payload);
    }
    return {
      documentId: targetDocument,
      waitUntilReady,
      resolveRequirement: (target) => request('resolveRequirement', { target: { ...target } }),
      find: (text: string, selector?: string, includeRuntimeRemoval?: boolean) => request('find', { text, selector, includeRuntimeRemoval }),
      inspect: (selector: string) => request('inspect', { selector }),
      click: (selector: string) => request('click', { selector }),
      mark: (marks) => request('markEdits', { marks: marks.map(({ selector, kind, label }) => ({ selector, kind, label })) }),
      async applyEdit(after, edit) {
        const result = await request('applyEdit', { edit });
        if (!result.ok || !isCurrent()) return false;
        lastHtml = after;
        currentHtml.value = after;
        return true;
      }
    };
  }

  function configure(o: CanvasOptions) {
    opts = o;
  }


  return {
    iframeRef,
    selected,
    ready,
    hoverTag,
    currentHtml,
    documentId: document,
    forTool,
    configure,
    setDocumentLinks,
    load,
    syncEdits,
    post,
    setMode,
    refreshMarkers,
    refreshBubbles,
    setCommentMode,
    setMultiSelect,
    setSpecMode,
    setSpecs,
    setPatches,
    clearPatches,
    multiRemove,
    multiClear,
    styleMany,
    openCommentBubble,
    closeCommentBubble,
    focusAnnotation,
    setStyle,
    setStyleBatch,
    deleteSelected,
    duplicateSelected,
    insertHtml,
    reorder,
    selectById
  };
}

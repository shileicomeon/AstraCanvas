<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router';
import Icon from '@/components/ui/Icon.vue';
import Modal from '@/components/ui/Modal.vue';
import ProjectRenameModal from '@/components/ProjectRenameModal.vue';
import MarkdownPreview from '@/components/ui/MarkdownPreview.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import PrototypeDiff from '@/components/ui/PrototypeDiff.vue';
import PageTree from '@/editor/PageTree.vue';
import Inspector from '@/editor/Inspector.vue';
import AiChat from '@/editor/AiChat.vue';
import PageHistoryPanel from '@/editor/PageHistoryPanel.vue';
import AnnotationPanel from '@/editor/AnnotationPanel.vue';
import LinkedDocument from '@/editor/LinkedDocument.vue';
import { useCanvas } from '@/editor/useCanvas';
import { registerCanvas, getCanvas } from '@/editor/canvasBus';
import type { CanvasMark, CanvasRequirementPick, PendingCanvasRequirement } from '@/editor/canvasBus';
import { uid } from '@/db';
import { state, toast } from '@/store/state';
import { pages, projects, revisions } from '@/store/project';
import { annotations } from '@/store/annotation';
import { specs } from '@/store/spec';
import { pageDocuments } from '@/store/pageDocument';
import { patches } from '@/store/patch';
import { canWrite, saveSettings } from '@/store/session';
import { chatState, hasRunningTask, pendingRequirementChats, stopChat, sendChat } from '@/ai/chatTask';
import { canMovePageHistory, movePageHistory, recordPageEdit } from '@/editor/pageHistory';
import { DEFAULT_HTML, ensureElementIds } from '@/lib/html';
import { buildMarkdownExport, markdownFileName, type MarkdownExportPage } from '@/lib/exportMarkdown';
import { buildPrototypeFiles, prototypeFolderName, writePrototypeFiles, zipPrototypeFiles } from '@/lib/prototypeExport';
import { importDirectoryPrototype, importZipPrototype } from '@/lib/zipImport';
import type { AiEditReceipt, DocumentBinding, ElementInfo, SelectOptions } from '@/types';

const props = defineProps<{ projectId: string; pageId?: string }>();
const router = useRouter();
const route = useRoute();

const activePageId = ref<string | null>(props.pageId ?? null);
const showTree = ref(true);
const showInspector = ref(false);
const showChat = ref(true);
const showProjectRename = ref(false);
const showAnnotations = ref(state.settings.editor.showAnnotations !== false);
const commentsOpen = ref(false);
const compact = ref(false);
const narrowPanel = ref<'pages' | 'details' | null>(null);
const compareReceipt = ref<AiEditReceipt | null>(null);
const compareExpanded = ref(false);
const compareWidth = ref(1280);
watch(activePageId, () => { compareReceipt.value = null; compareExpanded.value = false; });

function openComparison(receipt: AiEditReceipt) {
  if (receipt.pageId !== activePageId.value) return;
  compareWidth.value = viewport.value === 'mobile' ? 390 : viewport.value === 'tablet' ? 834 : Math.max(1280, canvasSize.value.width);
  compareReceipt.value = receipt;
  compareExpanded.value = false;
  if (compact.value) narrowPanel.value = null;
}
type DetailTab = 'ai' | 'inspector' | 'annotations' | 'documentation' | 'history';
const rightTab = ref<DetailTab>('ai');
showInspector.value = rightTab.value === 'inspector';
commentsOpen.value = rightTab.value === 'annotations';
showChat.value = rightTab.value === 'ai';
const panelVisible = ref(true);
watch(rightTab, () => {
  panelVisible.value = true;
});
const detailsOpen = computed(() => panelVisible.value && (rightTab.value === 'ai' || !!activePageId.value));
const editMode = ref<'design' | 'preview'>('preview');
const presenting = ref(false);
const presentationTree = ref(false);
const toolbarCollapsed = ref(false);
const viewport = ref<'desktop' | 'tablet' | 'mobile'>(state.settings.editor.viewport);
const zoomOptions = [50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150];
const compactQuery = window.matchMedia('(max-width: 1100px)');
const overlayChatQuery = window.matchMedia('(max-width: 759px)');

function syncCompact() {
  compact.value = compactQuery.matches;
  narrowPanel.value = compact.value && panelVisible.value ? 'details' : null;
}

function togglePanel(panel: 'pages' | 'inspector' | 'annotations' | 'ai' | 'history') {
  if (panel === 'pages') {
    if (presenting.value) presentationTree.value = !presentationTree.value;
    else if (compact.value) narrowPanel.value = narrowPanel.value === 'pages' ? null : 'pages';
    else showTree.value = !showTree.value;
    return;
  }
  const wasVisible = detailsOpen.value && rightTab.value === panel && (!compact.value || narrowPanel.value === 'details');
  activatePanel(panel);
  panelVisible.value = !wasVisible;
  if (compact.value) narrowPanel.value = wasVisible ? null : 'details';
}

function activatePanel(panel: DetailTab) {
  rightTab.value = panel;
  panelVisible.value = true;
  showInspector.value = panel === 'inspector';
  commentsOpen.value = panel === 'annotations';
  showChat.value = panel === 'ai';
  if (panel === 'annotations') showAnnotations.value = true;
  if (compact.value) narrowPanel.value = 'details';
}

function closePanel() {
  showChat.value = false;
  panelVisible.value = false;
  narrowPanel.value = null;
}

function openComments() { activatePanel('annotations'); }

async function requestSelected() {
  const element = selected.value;
  const page = activePage.value;
  if (!element || !page) return;
  const target = { elementId: element.id, tag: element.tag, label: element.text.slice(0, 80), selector: element.selector };
  setRequirementMode(true);
  const result = await getCanvas(page.id)?.resolveRequirement(target);
  if (!result?.ok || !result.data) return toast('error', result?.error ?? '目标需要重新点选');
  openRequirement(page.id, { target, match: result.data, point: { x: element.rect.x + element.rect.width, y: element.rect.y } });
}

async function selectPage(id: string) {
  if (id === activePageId.value || !await saveBeforeLeaving()) return;
  activePageId.value = id;
  if (compact.value) closePanel();
}

/* 面板拖拽调宽 */
const treeWidth = ref(208);
const inspWidth = ref(252);
const documentWidth = ref(340);
const MIN_PANEL = 160;
const MAX_PANEL = 640;

function startResizePanel(e: MouseEvent, which: 'tree' | 'insp' | 'document') {
  e.preventDefault();
  const startX = e.clientX;
  const width = { tree: treeWidth, insp: inspWidth, document: documentWidth }[which];
  const startW = width.value;
  const onMove = (ev: MouseEvent) => {
    const delta = which === 'tree' ? ev.clientX - startX : startX - ev.clientX;
    width.value = Math.max(which === 'document' ? 270 : MIN_PANEL, Math.min(MAX_PANEL, startW + delta));
  };
  const onUp = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
  document.body.style.cursor = 'col-resize';
  document.body.style.userSelect = 'none';
}
const saving = ref(false);
const showSaveModal = ref(false);
const saveMessage = ref('');
const showNewPage = ref(false);
const newPageName = ref('');
const renameTarget = ref<{ id: string; name: string } | null>(null);
const deletePageId = ref<string | null>(null);
const showImport = ref(false);
const showImportChoices = ref(false);
const prototypeDirectoryInput = ref<HTMLInputElement | null>(null);
const prototypeZipInput = ref<HTMLInputElement | null>(null);
const importingPrototype = ref(false);
const prototypeImportProgress = ref('');
const prototypeImportError = ref('');
const importHtml = ref('');
const importName = ref('');
const commentModeActive = ref(false);
const requirementMode = ref(false);
const canvasArea = ref<HTMLElement | null>(null);
const requirementInput = ref<HTMLTextAreaElement | null>(null);
const requirementPick = ref<(PendingCanvasRequirement & { x: number; y: number }) | null>(null);
const activeAnnotationId = ref<string | null>(null);
const multiSel = ref<{ psId: string; tag: string; text: string }[]>([]);
const activeDocumentSection = ref('');
const documentFocusSequence = ref(0);
const bindingDocumentSection = ref('');
const documentOpen = computed(() => detailsOpen.value && rightTab.value === 'documentation' && (!compact.value || narrowPanel.value === 'details'));
const saveStatus = ref<'saved' | 'pending' | 'saving' | 'error'>('saved');
const savedAt = ref('');
let draftTimer: ReturnType<typeof setTimeout> | null = null;
const pendingDrafts = new Map<string, string>();
let draftWrite: Promise<void> = Promise.resolve();

const canvas = useCanvas();
const previewCanvases = [useCanvas(true), useCanvas(true)];
function setPreviewFrame(index: number, frame: unknown) {
  previewCanvases[index].iframeRef.value = frame instanceof HTMLIFrameElement ? frame : null;
}
const selected = canvas.selected;
const restoringHistory = ref(false);

const project = computed(() => state.projects.find((p) => p.id === props.projectId) ?? null);
const activePage = computed(() => state.pages.find((p) => p.id === activePageId.value && p.projectId === props.projectId) ?? null);
const pageChat = computed(() => chatState(props.projectId, activePageId.value));
const pendingRequirements = computed(() => pendingRequirementChats(props.projectId)
  .reduce((count, chat) => count + chat.requirements.length, 0));
const stagedEdit = computed(() => {
  const { liveDraft, savingDraft } = pageChat.value;
  if (!liveDraft || liveDraft.before === liveDraft.after) return;
  if (!liveDraft.fallback && canvas.currentHtml.value === liveDraft.after) return;
  const savedHtml = activePage.value?.draftHtml;
  if (savedHtml === liveDraft.before || (savingDraft && savedHtml === liveDraft.after)) return liveDraft;
});
const showingFeedback = computed(() => pageChat.value.running && !presenting.value);
const visiblePreview = ref<number | null>(null);
const loadingPreview = ref<number | null>(null);
const committedPreview = ref<{ pageId: string; documentId: string } | null>(null);
const renderedPreview = computed(() => {
  if (presenting.value) return null;
  if (stagedEdit.value || (committedPreview.value?.pageId === activePageId.value &&
      committedPreview.value?.documentId === canvas.documentId.value && !canvas.ready.value)) return visiblePreview.value;
  return null;
});
const historyLocked = computed(() => pageChat.value.running || restoringHistory.value);
watch([activePageId, canvas.documentId, historyLocked], () => {
  if (requirementMode.value) setRequirementMode(false);
});
const canUndo = computed(() => !historyLocked.value && !!activePageId.value &&
  canMovePageHistory(activePageId.value, canvas.currentHtml.value, 'undo'));
const canRedo = computed(() => !historyLocked.value && !!activePageId.value &&
  canMovePageHistory(activePageId.value, canvas.currentHtml.value, 'redo'));

onMounted(() => registerCanvas((pageId, previewHtml, sourceHtml) => {
  if (activePage.value?.id !== pageId || (sourceHtml !== undefined && activePage.value.draftHtml !== sourceHtml)) return null;
  if (previewHtml !== undefined && stagedEdit.value) {
    const index = loadingPreview.value ?? visiblePreview.value;
    return index === null ? null : previewCanvases[index].forTool(pageId, previewHtml);
  }
  return canvas.forTool(pageId, previewHtml ?? sourceHtml);
}));
onBeforeUnmount(() => registerCanvas(null));

watch(() => [stagedEdit.value, ...previewCanvases.map((preview) => preview.iframeRef.value)] as const, ([edit]) => {
  if (!edit) {
    loadingPreview.value = null;
    if (!committedPreview.value) visiblePreview.value = null;
    return;
  }
  const visible = visiblePreview.value;
  if (visible !== null && previewCanvases[visible].currentHtml.value === edit.after) return;
  const next = visible === 0 ? 1 : 0;
  const preview = previewCanvases[next];
  if (!preview.iframeRef.value) return;
  if (loadingPreview.value === next && preview.currentHtml.value === edit.after) return;
  loadingPreview.value = next;
  preview.load(edit.after, edit.pageId);
}, { flush: 'post' });

watch(() => pageChat.value.canvasStatus, (status) => {
  if (status && status !== '正在定位目标' && showingFeedback.value && overlayChatQuery.matches && narrowPanel.value === 'details' && rightTab.value === 'ai') closePanel();
});

function showCanvasMarks(target: typeof canvas, pageId: string, html: string, marks: CanvasMark[] = []) {
  const visible = marks.filter(({ kind }) => kind !== 'remove');
  if (visible.length && !presenting.value && activePageId.value === pageId) {
    void target.forTool(pageId, html)?.mark(visible);
  }
}

watch(() => {
  const index = loadingPreview.value;
  return index !== null && previewCanvases[index].ready.value ? index : null;
}, (index) => {
  const edit = stagedEdit.value;
  if (index === null || !edit) return;
  const preview = previewCanvases[index];
  if (preview.currentHtml.value !== edit.after) return;
  visiblePreview.value = index;
  loadingPreview.value = null;
  showCanvasMarks(preview, edit.pageId, edit.after, edit.marks);
}, { flush: 'post' });

watch(() => [activePageId.value, pageChat.value.appliedDraft] as const, ([pageId, edit], [previousPageId, previous]) => {
  if (edit && pageId === previousPageId && edit !== previous && edit.pageId === activePage.value?.id && edit.after === activePage.value.draftHtml) {
    if (canvas.currentHtml.value !== edit.after) {
      const visible = visiblePreview.value;
      loadPage(activePage.value);
      if (visible !== null && previewCanvases[visible].currentHtml.value === edit.after) {
        committedPreview.value = { pageId: edit.pageId, documentId: canvas.documentId.value };
      } else {
        showCanvasMarks(canvas, edit.pageId, edit.after, edit.marks);
      }
    }
    saveStatus.value = 'saved';
    savedAt.value = new Date().toTimeString().slice(0, 5);
    toast('success', '已保存当前页草稿');
  }
});

watch(() => [activePageId.value, canvas.documentId.value, canvas.ready.value] as const, ([pageId, documentId, ready]) => {
  const retained = committedPreview.value;
  if (retained && (ready || retained.pageId !== pageId || retained.documentId !== documentId)) {
    committedPreview.value = null;
    visiblePreview.value = null;
  }
});

watch(() => [activePageId.value, pageChat.value.restoreCanvas] as const, ([pageId, restore], [previousPageId, previous]) => {
  if (restore && restore !== previous && pageId === previousPageId &&
      pageChat.value.canvasDocumentId === canvas.documentId.value) loadPage(activePage.value);
});

function stopCanvasTask() {
  stopChat(props.projectId, activePageId.value);
}

async function changeHistory(direction: 'undo' | 'redo') {
  const pageId = activePageId.value;
  const projectId = props.projectId;
  if (!pageId || historyLocked.value) return;
  restoringHistory.value = true;
  try {
    if (!await saveBeforeLeaving()) return;
    const page = activePage.value;
    if (page?.id !== pageId) return;
    if (!await movePageHistory(projectId, pageId, page.draftHtml, direction)) return;
    if (activePage.value?.id === pageId) loadPage(activePage.value);
    toast('success', direction === 'undo' ? '已撤销' : '已重做');
  } catch (error) {
    toast('error', error instanceof Error ? error.message : '恢复编辑失败');
  } finally {
    restoringHistory.value = false;
  }
}
const pageAnnotations = computed(() => (activePageId.value ? annotations.forPage(activePageId.value) : []));
const pagePatchCount = computed(() => (activePageId.value ? patches.forPage(activePageId.value).length : 0));

async function clearPatchOverrides() {
  if (!activePageId.value) return;
  const list = patches.forPage(activePageId.value);
  if (!list.length) return;
  if (!window.confirm('清除本页的 ' + list.length + ' 条样式补丁？\n\n这些是你在弹窗/动态列表这类元素上改的样式，清掉后它们会恢复成页面原始样式。')) return;
  for (const item of list) await patches.destroy(item.id);
  canvas.clearPatches?.();
  toast('success', '已清除样式补丁');
}

function pushPatches() {
  if (!activePageId.value) return;
  canvas.setPatches(patches.forPage(activePageId.value).map((x) => ({ sig: x.sig, style: x.style })));
}

const activePageDocument = computed(() => activePageId.value ? pageDocuments.forPage(activePageId.value) : null);
const showExport = ref(false);
const exportKind = ref<'prototype' | 'markdown'>('prototype');
const exportingPrototype = ref(false);
const prototypeExportProgress = ref(0);
const prototypeExportError = ref('');
const directoryPicker = (window as Window & { showDirectoryPicker?: (options: { mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
const prototypePages = computed(() => state.pages.filter(page => page.projectId === props.projectId)
  .slice().sort((a, b) => a.sortOrder - b.sortOrder));
const exportScope = ref<'page' | 'project'>('project');
const exportDate = ref('');
const markdownPages = computed<MarkdownExportPage[]>(() => state.pages
  .filter(page => page.projectId === props.projectId)
  .map(page => ({
    id: page.id,
    name: page.name,
    version: pages.currentRevision(page.id)?.versionLabel,
    documentation: pageDocuments.forPage(page.id)?.markdown,
    specs: specs.forPage(page.id)
  }))
  .filter(page => page.documentation?.trim() || page.specs.length));
const exportPages = computed(() => exportScope.value === 'page'
  ? markdownPages.value.filter(page => page.id === activePageId.value) : markdownPages.value);
const exportedMarkdown = computed(() => exportPages.value.length
  ? buildMarkdownExport(project.value?.name ?? '项目', exportPages.value, exportDate.value) : '');
const exportName = computed(() => markdownFileName(project.value?.name ?? '项目',
  ...(exportScope.value === 'page' && activePage.value ? [activePage.value.name] : []), '功能说明'));
const dirty = computed(() => (activePageId.value ? pages.hasDraft(activePageId.value) : false));
const aiRunning = computed(() => hasRunningTask(props.projectId));

const zoom = ref(100);
const canvasWrap = ref<HTMLElement | null>(null);
const canvasSize = ref({ width: 960, height: 540 });
watch(canvasWrap, (wrap, _, onCleanup) => {
  if (!wrap) return;
  const observer = new ResizeObserver(([entry]) => {
    const { width, height } = entry.contentRect;
    canvasSize.value = { width: Math.max(1, width), height: Math.max(1, height) };
  });
  observer.observe(wrap);
  onCleanup(() => observer.disconnect());
}, { flush: 'post' });
const canvasDimensions = computed(() => {
  const { width, height } = canvasSize.value;
  const layoutWidth = viewport.value === 'desktop' ? width : viewport.value === 'tablet' ? 834 : 390;
  const scale = zoom.value / 100;
  return {
    '--canvas-layout-width': layoutWidth + 'px',
    '--canvas-layout-height': height + 'px',
    '--canvas-scaled-width': layoutWidth * scale + 'px',
    '--canvas-scaled-height': height * scale + 'px',
    '--canvas-scaled-radius': 8 * scale + 'px',
    '--canvas-scale': scale
  };
});

/** 改动后 600ms 落库，避免拖动过程中疯狂写盘；状态显示在工具栏 */
function scheduleDraftSave(pageId: string, html: string, before: string) {
  if (html === before) return;
  recordPageEdit({ pageId, before, after: html });
  pendingDrafts.set(pageId, html);
  saveStatus.value = 'pending';
  if (draftTimer) clearTimeout(draftTimer);
  draftTimer = setTimeout(flushDraft, 600);
}

function flushDraft() {
  draftWrite = draftWrite.then(async () => {
    if (!pendingDrafts.size) return;
    if (draftTimer) clearTimeout(draftTimer);
    draftTimer = null;
    saveStatus.value = 'saving';
    try {
      for (const [pageId, html] of [...pendingDrafts]) {
        await pages.saveDraft(pageId, html);
        if (pendingDrafts.get(pageId) === html) pendingDrafts.delete(pageId);
      }
      if (pendingDrafts.size) {
        saveStatus.value = 'pending';
        return;
      }
      saveStatus.value = 'saved';
      savedAt.value = new Date().toTimeString().slice(0, 5);
    } catch {
      saveStatus.value = 'error';
      toast('error', '草稿保存失败，请重试');
    }
  });
  return draftWrite;
}

async function saveBeforeLeaving() {
  await canvas.syncEdits();
  await flushDraft();
  return saveStatus.value !== 'error';
}
onBeforeRouteLeave(saveBeforeLeaving);
onBeforeRouteUpdate((to, from) => {
  if (to.params.projectId !== from.params.projectId || to.params.pageId !== from.params.pageId) return saveBeforeLeaving();
});

function togglePresentation() {
  setRequirementMode(false);
  presenting.value = !presenting.value;
  if (presenting.value) {
    presentationTree.value = false;
    toolbarCollapsed.value = false;
    panelVisible.value = false;
    editMode.value = 'preview';
    canvas.setMode('preview');
    if (commentModeActive.value) {
      commentModeActive.value = false;
      canvas.setCommentMode(false);
    }
    document.documentElement.requestFullscreen?.().catch(() => undefined);
  } else {
    toolbarCollapsed.value = false;
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => undefined);
  }
}

function onPresentationKeydown(e: KeyboardEvent) {
  if (e.target instanceof Element && e.target.closest('dialog[open], [role="dialog"]')) return;
  if (e.key === 'Escape' && compareReceipt.value) {
    e.preventDefault();
    compareReceipt.value = null;
    compareExpanded.value = false;
    return;
  }
  if (e.key === 'Escape' && requirementMode.value && !e.defaultPrevented) {
    setRequirementMode(false);
    return;
  }
  if (e.key === 'Escape' && narrowPanel.value && !presenting.value) {
    closePanel();
    return;
  }
  if (e.key === 'Escape' && presenting.value) {
    e.preventDefault();
    togglePresentation();
  }
  if (e.defaultPrevented || e.isComposing || e.altKey ||
    !(e.metaKey || e.ctrlKey) || (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable], [role="dialog"]'))) return;
  const key = e.key.toLowerCase();
  if (key === 'z' || key === 'y') {
    e.preventDefault();
    void changeHistory(key === 'y' || e.shiftKey ? 'redo' : 'undo');
  }
}

onMounted(() => {
  syncCompact();
  compactQuery.addEventListener('change', syncCompact);
  window.addEventListener('keydown', onPresentationKeydown);
  document.addEventListener('fullscreenchange', onFullscreenChange);
});
onBeforeUnmount(() => {
  annotationFocusSequence++;
  if (presenting.value && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  compactQuery.removeEventListener('change', syncCompact);
  window.removeEventListener('keydown', onPresentationKeydown);
  document.removeEventListener('fullscreenchange', onFullscreenChange);
});
function onFullscreenChange() {
  if (!document.fullscreenElement && presenting.value) {
    presenting.value = false;
  }
}

function switchMode(mode: 'design' | 'preview') {
  if (requirementMode.value) setRequirementMode(false);
  editMode.value = mode;
  canvas.setMode(mode);
  // 评论两种模式都能用，不因切换模式强制退出评论状态
  if (!compact.value && mode === 'design') {
    activatePanel('inspector');
  }
  if (mode === 'preview') {
    canvas.selected.value = null;
  }
}

function setRequirementMode(on: boolean) {
  if (on) {
    bindingDocumentSection.value = '';
    canvas.post({ type: 'setDocumentBindMode', on: false });
    if (!canvas.ready.value || historyLocked.value) return;
    if (editMode.value !== 'preview') switchMode('preview');
    if (commentModeActive.value) {
      commentModeActive.value = false;
      canvas.setCommentMode(false);
    }
    if (overlayChatQuery.matches) closePanel();
    else {
      activatePanel('ai');
    }
  }
  requirementMode.value = on;
  requirementPick.value = null;
  canvas.post({ type: 'setRequirementMode', on });
}

function openRequirement(pageId: string, { target, match, point }: CanvasRequirementPick) {
  const frame = canvas.iframeRef.value;
  const area = canvasArea.value?.getBoundingClientRect();
  const page = activePage.value;
  if (!requirementMode.value || pageId !== page?.id || historyLocked.value || !frame || !area || !match) return;
  const bounds = frame.getBoundingClientRect();
  requirementPick.value = {
    id: uid('req'), projectId: page.projectId, pageId, pageName: page.name, target, match, text: '',
    documentId: canvas.documentId.value, draftHtml: canvas.currentHtml.value,
    x: bounds.left - area.left + point.x * bounds.width / frame.clientWidth + 12,
    y: bounds.top - area.top + point.y * bounds.height / frame.clientHeight + 12
  };
  void nextTick(() => requirementInput.value?.focus({ preventScroll: true }));
}

function dismissRequirement() {
  requirementPick.value = null;
  canvas.post({ type: 'clearRequirementPick' });
}

function addRequirement() {
  const pick = requirementPick.value;
  if (!pick || !pick.text.trim() || !requirementMode.value || historyLocked.value ||
      pick.projectId !== props.projectId || pick.pageId !== activePageId.value ||
      pick.documentId !== canvas.documentId.value) return;
  const { x, y, ...row } = pick;
  chatState(row.projectId, row.pageId).requirements.push({ ...row, text: row.text.trim() });
  dismissRequirement();
}

function onRequirementKey(event: KeyboardEvent) {
  if (event.isComposing || event.key !== 'Enter' || event.shiftKey) return;
  event.preventDefault();
  addRequirement();
}

onMounted(async () => {
  mountCanvas();
  await pages.load(props.projectId);
  await saveSettings({ lastProjectId: props.projectId });

  if (!activePage.value) {
    activePageId.value = state.pages[0]?.id ?? null;
    return;
  }
  await nextTick();
  loadPage(activePage.value);
});

function mountCanvas() {
  canvas.configure({
    prototypePages: () => state.pages.map(page => ({ id: page.id, html: page.draftHtml })),
    onPrototypeNavigate: async (id) => {
      if (historyLocked.value || !await saveBeforeLeaving()) return false;
      activePageId.value = id;
      return true;
    },
    annotations: () => pageAnnotations.value,
    showAnnotations: () => showAnnotations.value,
    onHtmlChange: scheduleDraftSave,
    onDocumentSection: (sectionId) => {
      activeDocumentSection.value = sectionId;
      documentFocusSequence.value++;
      activatePanel('documentation');
    },
    onDocumentBind: bindDocumentTarget,
    onRequirementPick: openRequirement,
    onRequirementExit: () => setRequirementMode(false),
    onHistoryCommand: changeHistory,
    onAnnotationClick: (id) => {
      void focusAnnotation(id);
    },
    onBubbleClick: (id) => {
      void focusAnnotation(id);
    },
    onCommentModeChange: (on: boolean) => {
      commentModeActive.value = on;
    },
    onMultiSelect: (items) => {
      multiSel.value = items;
    },
    onModeChange: (mode) => {
      editMode.value = mode;
      if (mode === 'design' && !compact.value) {
        showInspector.value = true;
        rightTab.value = 'inspector';
      }
    },
    onToast: (message: string) => {
      if (message) toast('info', message);
    },
    onPatch: (patch) => {
      if (!activePageId.value || !patch.sig || !patch.style) return;
      void patches.upsert({ projectId: props.projectId, pageId: activePageId.value, sig: patch.sig, style: patch.style });
    },
    onCommentSubmit: async (payload) => {
      if (!activePageId.value) return;
      await annotations.create({
        pageId: activePageId.value,
        type: 'Requirement',
        target: 'point',
        content: payload.content,
        elementId: payload.anchorId,
        x: payload.x,
        y: payload.y,
        anchorRelX: typeof payload.relX === 'number' ? payload.relX : null,
        anchorRelY: typeof payload.relY === 'number' ? payload.relY : null,
        scope: typeof payload.scope === 'string' && payload.scope ? payload.scope : null,
        viewPath: Array.isArray(payload.viewPath) ? payload.viewPath : [],
        elementSelector: typeof payload.elementSelector === 'string' ? payload.elementSelector : null
      });
      toast('success', '评论已添加');
      void nextTick(() => {
        canvas.refreshBubbles();
        canvas.refreshMarkers();
      });
    }
  });
}

watch(() => route.query.panel, (panel) => {
  if (panel === 'ai') activatePanel('ai');
}, { immediate: true });

watch(() => props.pageId, (id) => {
  if (id && state.pages.some((page) => page.id === id)) activePageId.value = id;
});

watch(viewport, (value) => {
  void saveSettings({ editor: { ...state.settings.editor, viewport: value } });
});

function loadPage(page: { id: string; draftHtml: string } | null) {
  if (!page) return;
  canvas.load(page.draftHtml, page.id);
  pushPatches();
}

watch(activePageId, async (id) => {
  if (!id) return;
  const page = state.pages.find((p) => p.id === id);
  if (!page) return;
  canvas.selected.value = null;
  multiSel.value = [];
  canvas.setMultiSelect(false);
  activeAnnotationId.value = null;
  await flushDraft();
  await nextTick();
  if (activePageId.value !== id) return;
  loadPage(activePage.value);
  if (route.params.pageId !== id) await router.replace({ name: 'editor', params: { projectId: props.projectId, pageId: id } });
  void nextTick(() => {
    canvas.refreshMarkers();
  });
});

watch(selected, (element) => {
  if (element?.tag !== 'select' || !compact.value || narrowPanel.value) return;
  activatePanel('inspector');
});

/* 关掉 AI 面板时退出多选，避免点击继续被吃掉 */
watch(showChat, (on) => {
  if (on) return;
  multiSel.value = [];
  canvas.setMultiSelect(false);
});

watch(showAnnotations, (on) => {
  void saveSettings({ editor: { ...state.settings.editor, showAnnotations: on } });
  void nextTick(() => {
    canvas.refreshMarkers();
    canvas.refreshBubbles();
  });
});

/* ---------------- 页面操作 ---------------- */

async function createPage() {
  const name = newPageName.value.trim();
  if (!name) return toast('error', '请填写页面名称');
  const page = await pages.create({ projectId: props.projectId, name, html: DEFAULT_HTML });
  showNewPage.value = false;
  newPageName.value = '';
  activePageId.value = page.id;
  toast('success', '页面已创建');
}

function renamePage(id: string) {
  const page = state.pages.find((p) => p.id === id);
  if (page) renameTarget.value = { id, name: page.name };
}

async function confirmRename() {
  const target = renameTarget.value;
  if (!target?.name.trim()) return;
  try {
    await pages.rename(target.id, target.name.trim());
    renameTarget.value = null;
    toast('success', '已重命名');
  } catch {
    toast('error', '重命名失败，请重试');
  }
}

function askDeletePage(id: string) {
  deletePageId.value = id;
}

async function confirmDeletePage() {
  const id = deletePageId.value;
  if (!id) return;
  await pages.destroy(id);
  deletePageId.value = null;
  if (activePageId.value === id) {
    activePageId.value = state.pages[0]?.id ?? null;
    if (!activePageId.value) canvas.selected.value = null;
  }
  toast('success', '页面已删除');
}

/* ---------------- 版本 ---------------- */

function openSaveModal() {
  if (!activePage.value || saving.value) return;
  saveMessage.value = '';
  showSaveModal.value = true;
}

async function saveVersion() {
  if (!activePage.value) return;
  const pageId = activePage.value.id;
  const message = saveMessage.value.trim() || '手动保存版本';
  saving.value = true;
  try {
    if (!await saveBeforeLeaving()) return;
    await revisions.create(pageId, { html: pages.currentHtml(pageId), message, source: 'manual' });
    showSaveModal.value = false;
    toast('success', '版本已保存');
  } catch {
    toast('error', '版本保存失败，请重试');
  } finally {
    saving.value = false;
  }
}

/* ---------------- 注释 ---------------- */

function toggleCommentMode() {
  if (requirementMode.value) setRequirementMode(false);
  commentModeActive.value = !commentModeActive.value;
  canvas.setCommentMode(commentModeActive.value);
  if (commentModeActive.value) {
    if (!compact.value) openComments();
    else closePanel();
    toast('info', '在画布上点击任意位置添加评论气泡（Esc 取消）');
  }
}

let annotationFocusSequence = 0;

async function focusAnnotation(id: string) {
  const ann = pageAnnotations.value.find((a) => a.id === id) ?? state.annotations.find((a) => a.id === id);
  if (!ann) return;
  if (!state.pages.some((page) => page.id === ann.pageId && page.projectId === props.projectId)) {
    toast('info', '评论对应的页面已删除');
    return;
  }
  const sequence = ++annotationFocusSequence;
  if (ann.pageId !== activePageId.value && !await saveBeforeLeaving()) return;
  if (sequence !== annotationFocusSequence) return;

  const changingPage = ann.pageId !== activePageId.value;
  const previousDocument = canvas.documentId.value;
  const isReady = () => canvas.ready.value && !!canvas.forTool(ann.pageId)
    && (!changingPage || canvas.documentId.value !== previousDocument);
  const loaded = isReady() ? Promise.resolve(true) : new Promise<boolean>((resolve) => {
    const stop = watch([canvas.ready, canvas.documentId], () => {
      if (isReady()) finish(true);
    }, { flush: 'post' });
    const timer = window.setTimeout(() => finish(false), 10000);
    function finish(ready: boolean) {
      stop();
      window.clearTimeout(timer);
      resolve(ready);
    }
  });
  activePageId.value = ann.pageId;
  const ready = await loaded;
  if (sequence !== annotationFocusSequence || activePageId.value !== ann.pageId) return;
  if (!ready) {
    toast('info', '页面尚未加载完成，请再次点击评论定位');
    return;
  }

  activeAnnotationId.value = id;
  openComments();
  if (compact.value) closePanel();
  await nextTick();
  if (sequence !== annotationFocusSequence || activePageId.value !== ann.pageId) return;
  canvas.focusAnnotation({
    psId: ann.elementId ?? null,
    selector: ann.elementSelector ?? null,
    x: ann.x ?? null,
    y: ann.y ?? null,
    scope: ann.scope ?? null,
    viewPath: ann.viewPath ?? []
  });
}

/* ---------------- 元素操作 ---------------- */

function onStyle(prop: string, value: string) {
  canvas.setStyle(prop, value);
  if (selected.value) selected.value = { ...selected.value, styles: { ...selected.value.styles, [prop]: value } };
}

function onText(value: string) {
  if (!selected.value) return;
  canvas.post({ type: 'setStyle', id: selected.value.id, prop: 'text', value });
}

function onHtml(value: string) {
  if (!selected.value) return;
  canvas.post({ type: 'setStyle', id: selected.value.id, prop: 'html', value });
}

function onSelectOptions(settings: SelectOptions) {
  if (!selected.value) return;
  // postMessage needs plain data rather than Vue proxies.
  const options = settings.options.map((row) => ({ ...row }));
  canvas.post({ type: 'setSelectOptions', id: selected.value.id, settings: { ...settings, options } });
}

function onInsert(html: string) {
  canvas.insertHtml(html, 'after');
}

async function reloadCanvas() {
  if (!activePage.value || !await saveBeforeLeaving()) return;
  loadPage(activePage.value);
  toast('info', '画布已刷新');
}

watch(() => canvas.ready.value, (ok) => {
  if (!ok) return;
  pushPatches();
});

watch([() => route.query.annotation, () => canvas.ready.value], ([id, ready]) => {
  if (ready && typeof id === 'string' && pageAnnotations.value.some((annotation) => annotation.id === id)) void focusAnnotation(id);
}, { flush: 'post' });

function openExport(scope: 'project' | 'page' = 'project') {
  exportScope.value = scope;
  const now = new Date();
  exportDate.value = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')].join('-');
  exportKind.value = 'prototype';
  prototypeExportError.value = '';
  prototypeExportProgress.value = 0;
  showExport.value = true;
}

function downloadMarkdown() {
  if (!exportedMarkdown.value) return;
  downloadFile(new Blob([exportedMarkdown.value], { type: 'text/markdown;charset=utf-8' }), exportName.value);
  toast('success', 'Markdown 已下载');
}

function downloadFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportPrototype(destination: 'zip' | 'directory') {
  if (exportingPrototype.value) return;
  exportingPrototype.value = true;
  prototypeExportError.value = '';
  prototypeExportProgress.value = 0;
  try {
    const directory = destination === 'directory' && directoryPicker
      ? await directoryPicker.call(window, { mode: 'readwrite' }) : null;
    if (!await saveBeforeLeaving()) throw new Error('请先重试保存草稿，再导出原型');
    const name = project.value?.name ?? '原型项目';
    const files = buildPrototypeFiles(name, prototypePages.value.map(page => {
      const document = pageDocuments.forPage(page.id);
      return { name: page.name, path: page.path, html: page.draftHtml,
        documentation: document?.markdown, documentBindings: document?.bindings };
    }));
    const progress = (percent: number) => { prototypeExportProgress.value = percent; };
    if (directory) await writePrototypeFiles(directory, name, files, progress);
    else downloadFile(await zipPrototypeFiles(name, files, progress), prototypeFolderName(name) + '.zip');
    toast('success', directory ? '原型文件夹已导出' : '原型 ZIP 已下载，解压后可打开 index.html');
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) {
      prototypeExportError.value = error instanceof Error ? error.message : '原型导出失败，请重试';
    }
  } finally {
    exportingPrototype.value = false;
  }
}

function openPageDocument() {
  if (!activePageId.value) return;
  activatePanel('documentation');
}

function closePageDocument() {
  closePanel();
}

function setDocumentBinding(sectionId: string) {
  bindingDocumentSection.value = sectionId;
  setRequirementMode(false);
  canvas.post({ type: 'setDocumentBindMode', on: !!sectionId });
}

async function bindDocumentTarget(target: Omit<DocumentBinding, 'sectionId'>) {
  const doc = activePageDocument.value;
  const sectionId = bindingDocumentSection.value;
  if (!doc || !sectionId || historyLocked.value) return;
  try {
    await pageDocuments.save({ ...doc, bindings: [...(doc.bindings ?? []).filter(row => row.sectionId !== sectionId), { ...target, sectionId }] });
    activeDocumentSection.value = sectionId;
    setDocumentBinding('');
    toast('success', '模块已关联到说明段落');
  } catch (error) { toast('error', error instanceof Error ? error.message : '关联失败'); }
}

function locateDocumentModule(binding: DocumentBinding) {
  activeDocumentSection.value = binding.sectionId;
  canvas.post({ type: 'focusDocument', binding: { ...binding } });
}

async function synchronizeDocument() {
  if (!activePageId.value || !await saveBeforeLeaving()) return;
  sendChat({ projectId: props.projectId, pageId: activePageId.value, element: null,
    text: activePageDocument.value
      ? '核对当前 HTML 的功能和交互，将变化同步到现有 Markdown 的对应段落，保留其他内容和模块关联。只更新说明，忽略颜色等纯视觉变化。'
      : '根据当前 HTML 生成功能和交互说明，按模块编写 Markdown 段落，并用 elementId 关联对应源码模块，忽略颜色等纯视觉信息。' });
}

watch([activePageId, activePageDocument, () => canvas.ready.value], () => {
  canvas.setDocumentLinks(activePageDocument.value?.bindings ?? []);
}, { deep: true });
watch([activePageId, historyLocked, presenting], () => { setDocumentBinding(''); activeDocumentSection.value = ''; });

/* ---------------- HTML 导入 ---------------- */

const importMode = ref<'replace' | 'new'>('replace');
const importing = ref(false);

function openImport() {
  showImportChoices.value = false;
  importMode.value = activePage.value ? 'replace' : 'new';
  importHtml.value = '';
  importName.value = '';
  showImport.value = true;
}

async function importPrototypeProject(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  if (!files.length || importingPrototype.value || !canWrite()) return;
  importingPrototype.value = true;
  prototypeImportError.value = '';
  prototypeImportProgress.value = '正在读取原型文件…';
  showImportChoices.value = true;
  try {
    if (!await saveBeforeLeaving()) throw new Error('请先保存当前草稿，再导入项目');
    const progress = (message: string) => { prototypeImportProgress.value = message; };
    const directory = files.some(file => file.webkitRelativePath.includes('/'));
    const imported = directory ? await importDirectoryPrototype(files, progress) : await importZipPrototype(files[0], progress);
    const name = directory ? files[0].webkitRelativePath.split('/')[0] : files[0].name.replace(/\.zip$/i, '');
    const id = await projects.importPrototype(name, name, imported);
    showImportChoices.value = false;
    toast('success', '已导入 ' + imported.length + ' 个页面');
    await router.push({ name: 'editor', params: { projectId: id } });
  } catch (error) {
    prototypeImportError.value = error instanceof Error ? error.message : '原型导入失败，请重试';
  } finally {
    importingPrototype.value = false;
    input.value = '';
  }
}

async function doImport() {
  const html = importHtml.value.trim();
  if (!html) return toast('error', '请粘贴或选择一个 HTML 文件');
  if (importing.value) return;
  importing.value = true;
  try {
    if (!await saveBeforeLeaving()) return;
    if (importMode.value === 'new') {
      const name = importName.value.trim() || '导入页面';
      const page = await pages.create({ projectId: props.projectId, name, html });
      activePageId.value = page.id;
    } else {
      if (!activePage.value) return toast('error', '请先选择一个页面');
      const pageId = activePage.value.id;
      await revisions.create(pageId, { html: ensureElementIds(html), message: '导入 HTML', source: 'import' });
      for (const item of patches.forPage(pageId)) await patches.destroy(item.id);
      if (activePage.value?.id === pageId) loadPage(activePage.value);
    }
    showImport.value = false;
    toast('success', importMode.value === 'new' ? '已导入为新页面' : '已替换当前页面并保存版本');
  } catch {
    toast('error', '导入失败，请重试');
  } finally {
    importing.value = false;
  }
}

function onImportFile(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    importHtml.value = String(reader.result ?? '');
  };
  reader.readAsText(file);
  input.value = '';
}

</script>

<template>
  <div class="editor" :class="{ 'editor--presenting': presenting, 'editor--compact': compact }">
    <!-- 顶栏 -->
    <header v-show="!presenting || !toolbarCollapsed" class="bar">
      <div class="ps-row ps-gap-8" style="min-width: 0">
        <button class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" title="页面列表" aria-label="页面列表" :aria-pressed="presenting ? presentationTree : compact ? narrowPanel === 'pages' : showTree" @click="togglePanel('pages')">
          <Icon name="layout" :size="15" />
        </button>
        <div class="bar__title ps-col">
          <button v-if="project && canWrite()" class="bar__project bar__rename" title="重命名项目" aria-label="重命名项目" @click="showProjectRename = true">
            <span class="ps-truncate">{{ project.name }}</span><Icon name="edit" :size="12" />
          </button>
          <span v-else class="bar__project ps-truncate">{{ project?.name ?? '项目' }}</span>
          <span class="bar__page ps-truncate">
            {{ activePage?.name ?? '未选择页面' }}
            <span v-if="dirty" class="bar__dirty">· 有未提交的草稿</span>
          </span>
        </div>
      </div>

      <div class="bar__actions ps-row ps-gap-6">
        <button class="ps-btn ps-btn--tone ps-btn--comment ps-btn--sm" :aria-pressed="rightTab === 'annotations' && commentsOpen && (!compact || narrowPanel === 'details')" title="评论面板" aria-label="评论面板" @click="togglePanel('annotations')">
          <Icon name="message" :size="13" />
          <span class="action-label">评论</span><span class="bar__count">{{ pageAnnotations.length }}</span>
        </button>
        <button class="ps-btn ps-btn--tone ps-btn--document ps-btn--sm" :aria-pressed="documentOpen" title="模块说明" aria-label="模块说明" :disabled="!activePage" @click="documentOpen ? closePageDocument() : openPageDocument()">
          <Icon name="file" :size="13" />
          <span class="action-label">模块说明</span><span v-if="activePageDocument" class="bar__document-dot" aria-label="已有说明" />
        </button>
        <div class="bar__files" role="group" aria-label="文件操作">
          <button v-if="canWrite()" class="ps-btn ps-btn--tone ps-btn--import ps-btn--sm" aria-label="导入" title="导入 HTML、文件夹或 ZIP" @click="showImportChoices = true; prototypeImportError = ''">
            <Icon name="upload" :size="14" />导入
          </button>
          <button class="ps-btn ps-btn--tone ps-btn--export ps-btn--sm" title="导出项目" aria-label="导出项目" :disabled="!prototypePages.length" @click="openExport()">
            <Icon name="download" :size="14" />导出项目
          </button>
        </div>
        <button v-if="pagePatchCount" class="ps-btn ps-btn--ghost ps-btn--sm" title="清除本页样式补丁（弹窗等动态元素上改的样式）" @click="clearPatchOverrides">
          <Icon name="undo" :size="13" />
          补丁 <span class="bar__count">{{ pagePatchCount }}</span>
        </button>
        <button class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" title="属性面板" aria-label="属性面板" :aria-pressed="rightTab === 'inspector' && showInspector && (!compact || narrowPanel === 'details')" @click="togglePanel('inspector')">
          <Icon name="palette" :size="15" />
        </button>
        <button class="ps-btn ps-btn--tone ps-btn--assistant ps-btn--sm" title="AI 助手" aria-label="AI 助手" :aria-pressed="detailsOpen && rightTab === 'ai'" @click="togglePanel('ai')">
          <Icon name="sparkles" :size="15" />
          <span class="action-label">AI 助手</span>
          <span v-if="pendingRequirements" class="bar__count">{{ pendingRequirements }}</span>
        </button>
        <button v-if="saveStatus === 'error'" class="ps-btn ps-btn--danger ps-btn--sm" @click="flushDraft">重试保存草稿</button>
        <span v-else class="save-state" :class="'save-state--' + saveStatus" role="status">
          {{ saveStatus === 'saved' ? '已自动保存' + (savedAt ? ' ' + savedAt : '') : saveStatus === 'saving' ? '保存中…' : '待保存…' }}
        </span>
        <span v-if="aiRunning" class="ps-tag ps-tag--ai ai-status" title="AI 正在后台执行，离开页面也不会中断">AI 后台执行中</span>
        <button class="ps-btn ps-btn--ghost ps-btn--sm" title="版本历史" aria-label="版本历史" @click="togglePanel('history')">
          <Icon name="git" :size="13" /><span class="action-label">历史</span>
        </button>
        <button class="ps-btn ps-btn--primary ps-btn--sm" :disabled="!activePage" @click="openSaveModal">
          <Icon name="save" :size="13" />保存版本
        </button>
        <button v-if="presenting" class="ps-btn ps-btn--sm" @click="togglePresentation"><Icon name="minimize" :size="14" />退出演示</button>
      </div>
    </header>

    <!-- 主体 -->
    <div class="body">
      <PageTree
        v-if="presenting ? presentationTree : compact ? narrowPanel === 'pages' : showTree"
        :project-id="props.projectId"
        :active-page-id="activePageId"
        :width="treeWidth"
        @select="selectPage"
        @create="showNewPage = true"
        @rename="renamePage"
        @delete="askDeletePage"
      />
      <div v-if="!compact && (presenting ? presentationTree : showTree)" class="resizer resizer--tree" @mousedown="(e) => startResizePanel(e, 'tree')" />

      <section ref="canvasArea" class="canvas-area" aria-label="原型画布">
        <nav v-show="!presenting || !toolbarCollapsed" class="canvas-controls" aria-label="画布操作">
          <div class="canvas-controls__edit" role="group" aria-label="编辑操作">
            <div class="seg seg--mode">
              <button class="seg__btn mode-manual" :aria-pressed="editMode === 'design'" title="手动模式" :disabled="historyLocked" @click="switchMode('design')">
                <Icon name="edit" :size="14" /><span>手动模式</span>
              </button>
              <button class="seg__btn mode-preview" :aria-pressed="editMode === 'preview' && !requirementMode" title="预览模式" @click="switchMode('preview')">
                <Icon name="play" :size="14" /><span>预览</span>
              </button>
            </div>
            <button type="button" class="ps-btn ps-btn--tone ps-btn--request ps-btn--sm requirement-toggle" :aria-pressed="requirementMode" :disabled="!activePage || !canvas.ready.value || historyLocked" @click="setRequirementMode(!requirementMode)">
              <Icon name="cursor" :size="14" />提出要求
            </button>
            <template v-if="activePage && !showingFeedback">
              <button class="ps-btn ps-btn--tone ps-btn--comment ps-btn--sm" :aria-pressed="commentModeActive" :title="commentModeActive ? '取消添加评论' : '添加评论'" aria-label="添加评论" @click="toggleCommentMode">
                <Icon name="message" :size="13" />{{ commentModeActive ? '取消添加评论' : '添加评论' }}
              </button>
              <button class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" title="撤销（⌘ / Ctrl+Z）" aria-label="撤销" :disabled="!canUndo" @click="changeHistory('undo')"><Icon name="undo" :size="15" /></button>
              <button class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" title="重做（⌘ / Ctrl+Shift+Z）" aria-label="重做" :disabled="!canRedo" @click="changeHistory('redo')"><Icon name="redo" :size="15" /></button>
              <template v-if="editMode === 'design'">
                <button v-if="selected?.inlineTextEditable" class="ps-btn ps-btn--ghost ps-btn--sm" @click="canvas.post({ type: 'editSelectedText' })"><Icon name="type" :size="13" />编辑文字</button>
                <button v-if="selected?.parentId" class="ps-btn ps-btn--ghost ps-btn--sm" @click="canvas.selectById(selected.parentId)">选父级</button>
              </template>
              <span v-if="selected && editMode === 'design'" class="mode-state ps-truncate">
                &lt;{{ selected.tag }}&gt; {{ selected.id }}{{ selected.movable ? '' : ' · 结构锁' }}
              </span>
              <button v-if="editMode === 'design'" class="ps-btn ps-btn--ghost ps-btn--sm" title="取消编辑并返回预览" @click="switchMode('preview')">完成</button>
            </template>
          </div>
          <div class="canvas-controls__view" role="group" aria-label="画布视图">
            <div class="seg">
              <button v-for="v in (['desktop', 'tablet', 'mobile'] as const)" :key="v" class="seg__btn" :class="{ 'seg__btn--active': viewport === v }" :aria-pressed="viewport === v" :aria-label="{ desktop: '桌面', tablet: '平板', mobile: '手机' }[v]" :title="{ desktop: '桌面', tablet: '平板', mobile: '手机' }[v]" @click="viewport = v">
                <Icon :name="v === 'desktop' ? 'monitor' : v === 'tablet' ? 'tablet' : 'mobile'" :size="14" />
              </button>
            </div>
            <select v-model.number="zoom" class="ps-select zoom-control" aria-label="画布缩放">
              <option v-for="value in zoomOptions" :key="value" :value="value">{{ value }}%</option>
            </select>
            <button class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" :aria-label="presenting ? '退出演示' : '全屏演示'" title="全屏演示" @click="togglePresentation">
              <Icon :name="presenting ? 'minimize' : 'maximize'" :size="14" />
            </button>
            <button v-if="presenting" class="ps-btn ps-btn--sm" @click="toolbarCollapsed = true">收起工具栏</button>
            <button class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" aria-label="刷新画布" title="刷新画布" @click="reloadCanvas">
              <Icon name="refresh" :size="14" />
            </button>
          </div>
        </nav>
        <div v-if="presenting && toolbarCollapsed" class="presentation-tools"><button class="ps-btn ps-btn--sm" @click="toolbarCollapsed = false">展开工具栏</button><button class="ps-btn ps-btn--sm" @click="togglePresentation">退出演示</button></div>
        <div v-if="selected && editMode === 'design' && !historyLocked" class="selection-tools" aria-label="选中元素操作">
          <strong class="ps-truncate">{{ selected.text?.slice(0,24) || selected.tag }}</strong>
          <button class="ps-btn ps-btn--tone ps-btn--request ps-btn--sm" @click="requestSelected">提出要求</button>
          <button class="ps-btn ps-btn--tone ps-btn--comment ps-btn--sm" @click="toggleCommentMode">评论</button>
          <button class="ps-btn ps-btn--tone ps-btn--document ps-btn--sm" @click="openPageDocument">绑定说明</button>
          <button v-if="selected.inlineTextEditable" class="ps-btn ps-btn--sm" @click="canvas.post({ type: 'editSelectedText' })">编辑文字</button>
        </div>
        <EmptyState v-if="!activePage" class="canvas-empty" icon="file" title="还没有页面">
          <div class="ps-row ps-gap-8">
            <button class="ps-btn ps-btn--tone ps-btn--import" @click="showImportChoices = true"><Icon name="upload" :size="15" />导入原型</button>
            <button class="ps-btn ps-btn--primary" @click="showNewPage = true"><Icon name="plus" :size="15" />新建页面</button>
          </div>
        </EmptyState>

        <template v-else>
          <div v-if="showingFeedback" class="canvas-proposal" role="region" aria-label="AI 画布状态">
            <div class="ps-row ps-gap-6" role="status">
              <Icon name="sparkles" :size="15" />
              {{ pageChat.savingDraft ? '正在保存草稿' : pageChat.canvasStatus }}
            </div>
            <div class="ps-row ps-gap-6">
              <button v-if="!pageChat.savingDraft" class="ps-btn ps-btn--ghost ps-btn--sm" @click="stopCanvasTask">停止</button>
            </div>
          </div>
          <div ref="canvasWrap" class="canvas-wrap" :inert="!!compareReceipt">
            <div class="canvas-stage" :style="canvasDimensions">
              <div class="canvas-frame">
                <iframe
                  :inert="historyLocked"
                  :ref="canvas.iframeRef"
                  class="canvas-iframe"
                  :class="{ 'canvas-iframe--hidden': renderedPreview !== null }"
                  sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock"
                  title="页面画布"
                />
                <template v-if="stagedEdit || committedPreview">
                  <iframe
                    v-for="(preview, index) in previewCanvases"
                    :key="index"
                    :ref="(frame) => setPreviewFrame(index, frame)"
                    inert
                    class="canvas-iframe"
                    :class="{ 'canvas-iframe--hidden': renderedPreview !== index }"
                    sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock"
                    title="AI 修改预览画布"
                  />
                </template>
              </div>
            </div>
          </div>
          <form v-if="requirementPick" class="requirement-popover" role="dialog" aria-label="提出要求"
            :style="{ '--request-x': requirementPick.x + 'px', '--request-y': requirementPick.y + 'px' }"
            @submit.prevent="addRequirement" @keydown.esc.prevent.stop="dismissRequirement">
            <div class="requirement-popover__head">
              <Icon name="pin" :size="13" />
              <strong class="ps-truncate">{{ requirementPick.target.label || '<' + requirementPick.target.tag + '>' }}</strong>
              <button type="button" class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" title="取消这条要求" aria-label="取消这条要求" @click="dismissRequirement"><Icon name="x" :size="14" /></button>
            </div>
            <textarea ref="requirementInput" v-model="requirementPick.text" class="ps-textarea" rows="2" maxlength="2000" aria-label="要求内容" placeholder="你想怎么改？" @keydown="onRequirementKey" />
            <button type="submit" class="ps-btn ps-btn--primary ps-btn--icon ps-btn--sm" :disabled="!requirementPick.text.trim()" title="添加到对话框" aria-label="添加到对话框">
              <Icon name="check" :size="16" />
            </button>
          </form>
        </template>
        <Teleport to="body" :disabled="!compareExpanded">
        <section v-if="compareReceipt" class="canvas-comparison" :class="{ 'canvas-comparison--expanded': compareExpanded }" aria-label="AI 修改前后对比">
          <header class="canvas-comparison__head">
            <strong>本轮修改对比</strong>
            <div class="ps-row ps-gap-6">
              <button class="ps-btn ps-btn--sm" :aria-pressed="compareExpanded" @click="compareExpanded = !compareExpanded">{{ compareExpanded ? '收起' : '全屏查看' }}</button>
              <button class="ps-btn ps-btn--sm" @click="compareReceipt = null; compareExpanded = false">退出对比</button>
            </div>
          </header>
          <PrototypeDiff :before="compareReceipt.before" :after="compareReceipt.after" before-label="修改前" after-label="本轮修改后"
            :before-document="compareReceipt.beforeDocument" :after-document="compareReceipt.afterDocument" :preview-width="compareWidth" />
        </section>
        </Teleport>
      </section>

      <button v-if="compact && narrowPanel" class="panel-backdrop" type="button" tabindex="-1" aria-label="关闭面板" @click="narrowPanel = null" />
      <div v-if="!compact && detailsOpen" class="resizer resizer--right" @mousedown="(e) => startResizePanel(e, rightTab === 'inspector' ? 'insp' : 'document')" />
      <aside v-if="detailsOpen && (presenting || !compact || narrowPanel === 'details')" class="right" :style="{ width: (rightTab === 'inspector' ? inspWidth : documentWidth) + 'px' }">
        <nav class="right__tabs" aria-label="页面详情">
          <button class="right__tab" :aria-pressed="rightTab === 'ai'" @click="activatePanel('ai')">AI</button>
          <button class="right__tab" :aria-pressed="rightTab === 'documentation'" :disabled="!activePage" @click="openPageDocument">说明</button>
          <button class="right__tab" :aria-pressed="rightTab === 'annotations'" @click="openComments">评论</button>
          <button class="right__tab" :aria-pressed="rightTab === 'inspector'" @click="activatePanel('inspector')">属性</button>
          <button class="right__tab" :aria-pressed="rightTab === 'history'" @click="activatePanel('history')">历史</button>
          <button class="right__tab marker-toggle" aria-label="关闭详情面板" @click="closePanel">×</button>
        </nav>
      <AiChat
        v-if="rightTab === 'ai'"
        :project-id="props.projectId"
        :page-id="activePageId"
        :element="selected"
        :multi="multiSel"
        :on-toggle-multi="(on: boolean) => canvas.setMultiSelect(on)"
        :on-multi-remove="(psId: string) => canvas.multiRemove(psId)"
        :on-multi-clear="() => canvas.multiClear()"
        :flush-draft="saveBeforeLeaving"
        :restoring-history="restoringHistory"
        @open-page="selectPage"
        @history-command="changeHistory"
        @compare="openComparison"
        :width="documentWidth"
      />
        <PageHistoryPanel v-if="rightTab === 'history' && activePage" :project-id="projectId" :page-id="activePage.id" :flush-draft="saveBeforeLeaving" :locked="historyLocked" @restored="loadPage(activePage)" @close="closePanel" />
        <Inspector
          v-if="rightTab === 'inspector' && showInspector"
          :element="historyLocked ? null : selected"
          :width="inspWidth"
          @style="onStyle"
          @text="onText"
          @html="onHtml"
          @select-options="onSelectOptions"
          @remove="canvas.deleteSelected()"
          @duplicate="canvas.duplicateSelected()"
          @reorder="canvas.reorder"
          @insert="onInsert"
        />
        <AnnotationPanel
          v-else-if="rightTab === 'annotations'"
          :page-id="activePageId"
          :project-id="props.projectId"
          :active-id="activeAnnotationId"
          @focus="focusAnnotation"
        />
        <LinkedDocument v-if="rightTab === 'documentation' && activePage" :key="activePage.id"
          :page-id="activePage.id" :page-name="activePage.name" :document="activePageDocument"
          :html="activePage.draftHtml" :active-section="activeDocumentSection" :focus-sequence="documentFocusSequence" :binding-section="bindingDocumentSection"
          :locked="historyLocked" @bind="setDocumentBinding" @locate="locateDocumentModule"
          @sync="synchronizeDocument" @close="closePageDocument" />
      </aside>
    </div>

    <ProjectRenameModal v-if="showProjectRename && project" :project="project" @close="showProjectRename = false" />
    <input ref="prototypeDirectoryInput" type="file" webkitdirectory multiple hidden @change="importPrototypeProject" />
    <input ref="prototypeZipInput" type="file" accept=".zip,application/zip" hidden @change="importPrototypeProject" />
    <Modal v-if="showImportChoices" title="导入" @close="!importingPrototype && (showImportChoices = false)">
      <div class="prototype-import-choices">
        <button class="prototype-import-choice" :disabled="importingPrototype" @click="openImport">
          <Icon name="file" :size="22" /><span><strong>HTML 页面</strong><small>导入到当前项目，可新建页面或替换当前页面</small></span><Icon name="chevronRight" :size="16" />
        </button>
        <button class="prototype-import-choice" :disabled="importingPrototype" @click="prototypeDirectoryInput?.click()">
          <Icon name="folder" :size="22" /><span><strong>原型文件夹</strong><small>导入完整目录为新项目，包含页面、样式和脚本</small></span><Icon name="chevronRight" :size="16" />
        </button>
        <button class="prototype-import-choice" :disabled="importingPrototype" @click="prototypeZipInput?.click()">
          <Icon name="layers" :size="22" /><span><strong>ZIP 原型包</strong><small>导入压缩包为新项目，也支持导出的原型包</small></span><Icon name="chevronRight" :size="16" />
        </button>
      </div>
      <p v-if="importingPrototype" role="status">{{ prototypeImportProgress }}</p>
      <p v-if="prototypeImportError" class="prototype-export__error" role="alert">{{ prototypeImportError }}</p>
    </Modal>
    <Modal v-if="showExport" title="导出项目" :width="860" @close="!exportingPrototype && (showExport = false)">
      <div class="export-tabs" role="tablist" aria-label="导出内容">
        <button role="tab" class="ps-btn ps-btn--tone ps-btn--export" :aria-selected="exportKind === 'prototype'" :aria-pressed="exportKind === 'prototype'" :disabled="exportingPrototype" @click="exportKind = 'prototype'">原型文件夹 / ZIP</button>
        <button role="tab" class="ps-btn ps-btn--tone ps-btn--document" :aria-selected="exportKind === 'markdown'" :aria-pressed="exportKind === 'markdown'" :disabled="exportingPrototype" @click="exportKind = 'markdown'">Markdown 说明</button>
      </div>
      <section v-if="exportKind === 'prototype'" class="prototype-export">
        <div class="prototype-export__summary">
          <span class="prototype-export__icon"><Icon name="folder" :size="28" /></span>
          <div><h3>{{ project?.name }}</h3><p>{{ prototypePages.length }} 个 HTML 页面 · 按原目录导出</p></div>
        </div>
        <p>包含当前草稿、页面跳转和关联 Markdown。下载 ZIP 后解压，打开 index.html 即可浏览，也可再次导入。</p>
        <p v-if="directoryPicker" class="ps-dim">保存到文件夹时，会在你选择的位置创建项目同名子文件夹。</p>
        <p v-else class="ps-dim">当前浏览器可下载 ZIP，解压后即可得到完整项目文件夹。</p>
        <p v-if="exportingPrototype" role="status">正在导出 {{ prototypeExportProgress }}%</p>
        <p v-if="prototypeExportError" class="prototype-export__error" role="alert">{{ prototypeExportError }}</p>
      </section>
      <div v-else class="markdown-export__content">
      <div class="markdown-export__bar">
        <label class="ps-label" for="markdown-export-scope">导出范围</label>
        <select id="markdown-export-scope" v-model="exportScope" class="ps-select">
          <option value="project">整个项目</option>
          <option value="page" :disabled="!markdownPages.some(page => page.id === activePageId)">当前页面</option>
        </select>
        <span class="ps-dim ps-truncate" :title="exportName">{{ exportName }}</span>
      </div>
      <MarkdownPreview v-if="exportedMarkdown" class="markdown-export__preview" :source="exportedMarkdown" aria-label="Markdown 预览" />
      <p v-else class="ps-empty">所选范围还没有可导出的说明</p>
      </div>
      <template #footer>
        <button class="ps-btn" :disabled="exportingPrototype" @click="showExport = false">关闭</button>
        <template v-if="exportKind === 'prototype'">
          <button class="ps-btn ps-btn--tone ps-btn--export" :disabled="exportingPrototype || !directoryPicker" @click="exportPrototype('directory')"><Icon name="folder" :size="14" />保存到文件夹</button>
          <button class="ps-btn ps-btn--tone ps-btn--export" :disabled="exportingPrototype" @click="exportPrototype('zip')"><Icon name="download" :size="14" />下载 ZIP</button>
        </template>
        <button v-else class="ps-btn ps-btn--primary" :disabled="!exportedMarkdown" @click="downloadMarkdown"><Icon name="download" :size="14" />下载 .md</button>
      </template>
    </Modal>

    <!-- 导入 HTML -->
    <Modal v-if="showImport" title="导入 HTML" subtitle="粘贴代码或选择 .html 文件" @close="!importing && (showImport = false)">
      <div class="ps-field">
        <label class="ps-label">导入方式</label>
        <div class="ps-row ps-gap-8" style="margin-bottom: 6px">
          <label class="ps-radio"><input type="radio" value="replace" v-model="importMode" :disabled="!activePage" />替换当前页面</label>
          <label class="ps-radio"><input type="radio" value="new" v-model="importMode" />新建页面</label>
        </div>
        <input v-if="importMode === 'new'" v-model="importName" class="ps-input" style="margin-bottom: 8px" placeholder="页面名称（默认「导入页面」）" />
        <input type="file" accept=".html,.htm,text/html" class="ps-input" style="margin-bottom: 8px" @change="onImportFile" />
      </div>
      <div class="ps-field">
        <label class="ps-label">HTML 内容</label>
        <textarea v-model="importHtml" class="ps-textarea" rows="12" placeholder="粘贴完整的 HTML 代码…" style="font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px" />
      </div>
      <p class="ps-muted" style="font-size: 12px; line-height: 1.55">切到预览模式可以试用页面的按钮、菜单和表单。</p>
      <template #footer>
        <button class="ps-btn" :disabled="importing" @click="showImport = false">取消</button>
        <button class="ps-btn ps-btn--primary" :disabled="importing" @click="doImport">{{ importing ? '导入中…' : '导入' }}</button>
      </template>
    </Modal>

    <!-- 保存版本 -->
    <Modal v-if="showSaveModal" title="保存版本" :subtitle="activePage?.name" @close="showSaveModal = false">
      <div class="ps-field">
        <label class="ps-label">版本说明</label>
        <input v-model="saveMessage" class="ps-input" placeholder="例如：调整入库表单校验提示" @keydown.enter="saveVersion" />
      </div>
      <p class="ps-muted" style="font-size: 12px; line-height: 1.6">
        保存后会生成新的版本号（当前 {{ pages.currentRevision(activePageId ?? '')?.versionLabel ?? 'V1.0' }}），草稿内容将被快照。
      </p>
      <template #footer>
        <button class="ps-btn" @click="showSaveModal = false">取消</button>
        <button class="ps-btn ps-btn--primary" :disabled="saving" @click="saveVersion">{{ saving ? '保存中…' : '保存版本' }}</button>
      </template>
    </Modal>

    <!-- 新建页面 -->
    <Modal v-if="showNewPage" title="新建页面" subtitle="将自动生成带元素 ID 的页面骨架" @close="showNewPage = false">
      <div class="ps-field">
        <label class="ps-label">页面名称</label>
        <input v-model="newPageName" class="ps-input" placeholder="例如：出库管理" @keydown.enter="createPage" />
      </div>
      <template #footer>
        <button class="ps-btn" @click="showNewPage = false">取消</button>
        <button class="ps-btn ps-btn--primary" @click="createPage">创建</button>
      </template>
    </Modal>

    <Modal v-if="renameTarget" title="重命名页面" @close="renameTarget = null">
      <label class="ps-field"><span class="ps-label">页面名称</span><input v-model="renameTarget.name" class="ps-input" @keydown.enter="confirmRename" /></label>
      <template #footer>
        <button class="ps-btn" @click="renameTarget = null">取消</button>
        <button class="ps-btn ps-btn--primary" :disabled="!renameTarget.name.trim()" @click="confirmRename">保存名称</button>
      </template>
    </Modal>

    <!-- 删除确认 -->
    <Modal v-if="deletePageId" title="删除页面" subtitle="该页面的所有版本与注释将一并删除" @close="deletePageId = null">
      <p style="font-size: 13px; line-height: 1.65">确认删除页面「{{ state.pages.find((p) => p.id === deletePageId)?.name }}」？此操作不可撤销。</p>
      <template #footer>
        <button class="ps-btn" @click="deletePageId = null">取消</button>
        <button class="ps-btn ps-btn--danger" @click="confirmDeletePage">删除</button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.markdown-export__bar { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px; }
.export-tabs { display: flex; gap: 8px; margin-bottom: 20px; flex-wrap: wrap; }
.bar__files { display: flex; gap: 4px; padding-inline: 6px; border-inline: 1px solid var(--ps-border); }
.prototype-import-choices { display: grid; gap: 10px; }
.prototype-import-choice { display: flex; gap: 12px; align-items: center; padding: 16px; border: 1px solid var(--ps-border); border-radius: var(--ps-radius); background: var(--ps-surface); text-align: left; }
.prototype-import-choice > svg { flex: none; color: var(--ps-action-import); }
.prototype-import-choice > span { flex: 1; display: grid; gap: 4px; }
.prototype-import-choice small { font-size: 12px; color: var(--ps-text-2); }
.prototype-import-choice:hover { background: var(--ps-surface-2); border-color: var(--ps-action-import); }
.prototype-import-choice:disabled { opacity: .5; cursor: not-allowed; }
.markdown-export__content { display: grid; gap: 14px; }
.prototype-export { display: grid; gap: 14px; padding-block: 6px 20px; font-size: 13px; }
.prototype-export__summary { display: flex; gap: 14px; align-items: center; }
.prototype-export__summary h3 { font-size: 16px; overflow-wrap: anywhere; }
.prototype-export__summary p { margin-top: 4px; color: var(--ps-text-2); }
.prototype-export__icon { display: grid; place-items: center; width: 54px; height: 54px; flex: none; border-radius: 12px; color: var(--ps-action-export); background: color-mix(in srgb, var(--ps-action-export) 10%, var(--ps-surface)); }
.prototype-export__error { color: var(--ps-danger); }
.markdown-export__bar select { width: auto; }
.markdown-export__bar > span { font-size: 12px; }
.markdown-export__preview { padding: 8px 20px 20px; border: 1px solid var(--ps-border); border-radius: var(--ps-radius-lg); background: var(--ps-surface); }

.bar__document-dot { width: 6px; height: 6px; flex: none; border-radius: 50%; background: currentColor; }

.editor { display: flex; flex-direction: column; height: 100%; min-height: 0; overflow: hidden; background: var(--ps-bg); }
.editor--presenting { position: fixed; inset: 0; z-index: 99999; background: #fff; }
.editor--presenting .right { position:static; flex:none; max-width:40vw; }
.editor--presenting .canvas-wrap { padding: 0; scrollbar-gutter: auto; }
.editor--presenting .canvas-stage, .editor--presenting .canvas-frame { border: 0; border-radius: 0; box-shadow: none; }
.bar { flex: none; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 5px 12px; padding: 8px 12px; border-bottom: 1px solid var(--ps-border); background: var(--ps-surface); }
.bar > :first-child { grid-column: 1; grid-row: 1; }
.bar__title { line-height: 1.4; min-width: 0; }
.bar__project { font-size: 13px; font-weight: 680; }
.bar__rename { display: flex; align-items: center; gap: 6px; min-width: 0; padding: 0; border: 0; background: transparent; text-align: left; }
.bar__rename svg { flex: none; color: var(--ps-text-3); }
.bar__rename:hover, .bar__rename:hover svg { color: var(--ps-brand); }
.bar__page { font-size: 11px; color: var(--ps-text-3); }
.bar__dirty { color: var(--ps-warning); }
.canvas-controls { display: flex; flex: none; align-items: center; gap: 12px; padding: 8px 12px; border-bottom: 1px solid var(--ps-border); background: var(--ps-surface); }
.canvas-controls__edit, .canvas-controls__view { display: flex; align-items: center; gap: 4px; }
.canvas-controls__edit { flex: 1; min-width: 0; overflow-x: auto; scrollbar-width: thin; }
.canvas-controls__edit > * { flex: none; }
.canvas-controls__view { flex: none; margin-left: auto; padding-left: 12px; border-left: 1px solid var(--ps-border); }
.canvas-controls__edit .mode-state { max-width: 130px; }

.bar__actions { grid-column: 2; grid-row: 1; justify-content: flex-end; flex-wrap: wrap; }
.bar__count { font-size: 11px; font-variant-numeric: tabular-nums; }
:is(.bar, .canvas-controls) :is(.ps-btn:not(.ps-btn--tone), .seg__btn)[aria-pressed="true"], .right__tab[aria-pressed="true"] { color: var(--ps-brand); background: var(--ps-brand-soft); }
.seg { display: flex; gap: 2px; padding: 3px; border-radius: 8px; background: var(--ps-surface-3); }
.seg--mode .seg__btn { width: auto; padding: 0 9px; display: flex; gap: 5px; font-size: 12px; }
.seg__btn { width: 29px; height: 26px; border: 0; border-radius: 6px; background: transparent; color: var(--ps-text-2); display: grid; place-items: center; align-items: center; }
.seg__btn:hover { color: var(--ps-text); }
.canvas-controls .seg__btn[aria-pressed="true"] { background: var(--ps-surface); box-shadow: var(--ps-shadow-xs); }
.canvas-controls .mode-manual { color: var(--ps-action-import); }
.canvas-controls .mode-preview { color: var(--ps-action-export); }
.canvas-controls .mode-manual[aria-pressed='true'] { background: var(--ps-action-import); color: var(--ps-action-on); }
.canvas-controls .mode-preview[aria-pressed='true'] { background: var(--ps-action-export); color: var(--ps-action-on); }
.zoom-control { width: 74px; height: 32px; font-size: 12px; padding-left: 7px; background-position: right 6px center; padding-right: 19px; }
.ps-radio { display: flex; align-items: center; gap: 6px; font-size: 13px; cursor: pointer; }
.body { position: relative; flex: 1; min-height: 0; display: flex; overflow: hidden; }
.canvas-area { container-type: inline-size; position: relative; flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden; background-color: var(--ps-canvas); background-image: radial-gradient(var(--ps-canvas-dot) .8px, transparent .8px); background-size: 16px 16px; }
.canvas-empty { flex: 1; }
.canvas-comparison { position: absolute; inset: 0; z-index: 4; display: flex; flex-direction: column; min-width: 0; min-height: 0; padding: 12px; background: var(--ps-surface); }
.canvas-comparison--expanded { position: fixed; z-index: 100001; }
.canvas-comparison__head { display: flex; flex: none; align-items: center; justify-content: space-between; gap: 8px; padding-bottom: 8px; border-bottom: 1px solid var(--ps-border); }
.canvas-comparison__head strong { font-size: 13px; }

.mode-state { font-family: var(--ps-mono); font-size: 11px; color: var(--ps-text-2); }
.canvas-wrap { flex: 1; min-height: 0; overflow: auto; padding: 16px; scrollbar-gutter: stable; }
.canvas-stage { margin-inline: auto; width: var(--canvas-scaled-width); height: var(--canvas-scaled-height); overflow: clip; border-radius: var(--canvas-scaled-radius); box-shadow: var(--ps-shadow-md); }
.canvas-frame { position: relative; box-sizing: border-box; width: var(--canvas-layout-width); height: var(--canvas-layout-height); background: #fff; border: 1px solid var(--ps-border-strong); border-radius: 8px; overflow: hidden; transform: scale(var(--canvas-scale)); transform-origin: top left; }
.canvas-iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; color-scheme: light; }
.canvas-iframe--hidden { visibility: hidden; pointer-events: none; }
.requirement-popover { position: absolute; z-index: 3; left: clamp(8px, var(--request-x), max(8px, 100% - 304px)); top: clamp(8px, var(--request-y), max(8px, 100% - 132px)); width: min(296px, calc(100% - 16px)); padding: 8px; display: grid; gap: 6px; grid-template-columns: minmax(0, 1fr) auto; align-items: end; background: var(--ps-surface); color: var(--ps-text); border: 1px solid var(--ps-border-strong); border-radius: 8px; box-shadow: var(--ps-shadow-lg); }
.requirement-popover__head { grid-column: 1 / -1; display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--ps-text-2); }
.requirement-popover__head strong { min-width: 0; flex: 1; }
.requirement-popover textarea { min-width: 0; resize: none; }
.canvas-proposal { display: flex; flex: none; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; min-height: 43px; padding: 5px 12px; border-bottom: 1px solid var(--ps-border); background: var(--ps-ai-soft); font-size: 12px; }
.resizer { flex: none; width: 5px; cursor: col-resize; background: transparent; position: relative; }
.resizer:hover, .resizer:active { background: var(--ps-brand); }
.right :deep(.chat) { width: 100% !important; border: 0; flex: 1; min-height: 0; }
.selection-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 7px 12px; background: var(--ps-surface); border-bottom: 1px solid var(--ps-border); font-size: 12px; }
.selection-tools strong { max-width: 180px; margin-right: 6px; }
.presentation-tools { position: absolute; top: 10px; right: 18px; z-index: 3; display: flex; gap: 6px; padding: 4px; border: 1px solid var(--ps-border); border-radius: 8px; background: var(--ps-surface); box-shadow: var(--ps-shadow-md); }
.right { flex: none; min-width: 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden; background: var(--ps-surface); border-left: 1px solid var(--ps-border); }
.right__tabs { display: flex; flex: none; gap: 3px; padding: 8px; border-bottom: 1px solid var(--ps-border); }
.right__tab { height: 29px; padding: 0 9px; border: 0; border-radius: 6px; background: transparent; font-size: 12px; color: var(--ps-text-2); }
.right__tab[aria-pressed='true'] { background: var(--ps-brand-soft); color: var(--ps-brand); font-weight: 650; }
.right__tab:hover { background: var(--ps-surface-3); }
.marker-toggle { margin-left: auto; }
.save-state { font-size: 11px; color: var(--ps-text-3); white-space: nowrap; }
.save-state--pending, .save-state--error { color: var(--ps-danger); }
.save-state--saving { color: var(--ps-text-2); }
.panel-backdrop { display: none; }
.editor--compact .panel-backdrop { position: absolute; display: block; z-index: 4; inset: 0; border: 0; background: var(--ps-overlay); }
.editor--compact :is(.right, :deep(.tree)) { position: absolute; z-index: 5; inset: 0 0 0 auto; max-width: min(calc(100% - 32px), 400px); height: 100%; box-shadow: var(--ps-shadow-lg); }
.editor--compact :deep(.tree) { left: 0; right: auto; }
.editor--compact .right :deep(.chat) { position: static; max-width: none; box-shadow: none; }
@container (max-width: 900px) {
  .canvas-controls__edit button[title="导入 HTML"] span { display: none; }
}
@container (max-width: 760px) {
  .canvas-controls .seg--mode span { display: none; }
  .canvas-controls .seg--mode .seg__btn { width: 28px; padding: 0; }
}
@container (max-width: 560px) {
  .canvas-controls { flex-wrap: wrap; }
  .canvas-controls__edit { flex-basis: 100%; }
  .canvas-controls__view { padding-left: 0; border-left: 0; }
}
@media (max-width: 800px) {
  .bar { padding: 6px 9px; }
  .bar__actions .action-label, .save-state:not(.save-state--error), .ai-status { display: none; }
  .bar__actions { gap: 2px; }
  .bar__actions .ps-btn:not(.ps-btn--primary) { min-width: 30px; padding-inline: 5px; }
  .canvas-wrap { padding: 9px; }
}
@media (max-width: 460px) {
  .bar { grid-template-columns: minmax(0, 1fr); gap: 5px; }
  .bar__actions { grid-row: 2; grid-column: 1; justify-content: flex-start; flex-wrap: wrap; }
  .bar__actions > .ps-btn--primary:last-child { margin-left: auto; }
  .markdown-export__preview { padding-inline: 12px; }
  .canvas-controls { gap: 6px; padding: 6px 9px; }
  .canvas-controls__view { padding-left: 6px; gap: 2px; }
  .seg--mode .seg__btn { padding-inline: 6px; }
  .seg__btn { width: 25px; }
  .zoom-control { width: 66px; }
}
</style>

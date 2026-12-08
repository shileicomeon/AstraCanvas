import { reactive } from 'vue';
import { pages, type DraftChange } from '@/store/project';

type Direction = 'undo' | 'redo';
type Edit = DraftChange;
const histories = reactive(new Map<string, { undo: Edit[]; redo: Edit[] }>());

export function recordPageEdit(edit: Edit) {
  if (edit.before === edit.after && !edit.documentation) return;
  if (!histories.has(edit.pageId)) histories.set(edit.pageId, { undo: [], redo: [] });
  const stack = histories.get(edit.pageId)!;
  const previous = stack.undo.at(-1);
  if (previous && previous.after !== edit.before) stack.undo.length = 0;
  stack.undo.push(edit);
  if (stack.undo.length > 50) stack.undo.shift();
  stack.redo.length = 0;
}

function historyEdit(pageId: string, html: string, direction: Direction) {
  const edit = histories.get(pageId)?.[direction].at(-1);
  if (!edit || html !== (direction === 'undo' ? edit.after : edit.before)) return;
  return edit;
}

export function canMovePageHistory(pageId: string, html: string, direction: Direction) {
  return !!historyEdit(pageId, html, direction);
}

export async function movePageHistory(projectId: string, pageId: string, html: string, direction: Direction) {
  const edit = historyEdit(pageId, html, direction);
  if (!edit) return false;
  const stack = histories.get(pageId)!;
  const destination = direction === 'undo' ? 'redo' : 'undo';
  await pages.applyDraftChanges(projectId, [
    direction === 'undo' ? { pageId, before: edit.after, after: edit.before,
      documentation: edit.documentation ? { before: edit.documentation.after, after: edit.documentation.before } : undefined } : { ...edit }
  ]);
  stack[direction].pop();
  stack[destination].push(edit);
  return true;
}

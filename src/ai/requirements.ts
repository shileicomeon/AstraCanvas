import { getCanvas, type CanvasMatch, type PendingCanvasRequirement, type ResolvedCanvasRequirement } from '@/editor/canvasBus';
import type { Page } from '@/types';
import { editTarget } from './pageEdit';

/** Resolve against the latest draft when a turn starts, including after earlier queued edits. */
export async function resolveRequirements(page: Page, rows: PendingCanvasRequirement[]) {
  const html = page.draftHtml;
  const source = new DOMParser().parseFromString(html, 'text/html');
  const canvas = getCanvas(page.id, undefined, html);
  const results = await Promise.all(rows.map(async row => {
    if (row.projectId !== page.projectId || row.pageId !== page.id) {
      return { row, error: '这条要求的目标不属于本页面' };
    }
    const original = editTarget(new DOMParser().parseFromString(row.draftHtml, 'text/html'), row.target.elementId);
    const node = editTarget(source, row.target.elementId);
    let match: CanvasMatch | undefined;
    const stable = original && node && node.localName === row.target.tag && node.id === (row.match.id ?? '');
    if (stable) {
      const clone = node.cloneNode(true) as Element;
      clone.removeAttribute('data-ps-id');
      clone.querySelectorAll('[data-ps-id]').forEach(child => child.removeAttribute('data-ps-id'));
      match = {
        ...row.match, html: node.outerHTML.slice(0, 600), id: node.id,
        fingerprint: clone.outerHTML.length <= 4096 ? clone.outerHTML : undefined
      };
    }
    if (canvas && (canvas.documentId === row.documentId || stable)) {
      const result = await canvas.resolveRequirement(row.target);
      if (result.ok && result.data) match = result.data;
      else if (getCanvas(page.id, undefined, html)?.documentId === canvas.documentId) {
        return { row, error: result.error || '无法核验目标，请重新点选' };
      }
    } else if (!original && html === row.draftHtml && !canvas) {
      // This runtime node was verified at click time and its source has not changed.
      match = row.match;
    }
    if (!match) return { row, error: original ? '目标已被删除或替换，请重新点选' : '动态目标的源码已变化，请重新点选' };
    return { row, resolved: { id: row.id, target: row.target, text: row.text, match } satisfies ResolvedCanvasRequirement };
  }));
  return { html, results };
}

export function requirementMessage(text: string, rows: { target: { label: string; tag: string }; text: string }[]) {
  const changes = rows.map(({ target, text }, index) =>
    `${index + 1}. 「${target.label || '<' + target.tag + '>'}」${text}`).join('\n');
  return [text, changes && '修改要求：\n' + changes].filter(Boolean).join('\n\n');
}

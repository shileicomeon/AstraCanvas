import type { DocumentBinding, PageDocument } from '@/types';
import { canvasMarks } from '@/ai/pageEdit';
import { businessSignature } from './documentSections';

type Documentation = Pick<PageDocument, 'markdown' | 'bindings'> | null | undefined;

export function sameDocumentation(a: Documentation, b: Documentation): boolean {
  return (a?.markdown ?? '') === (b?.markdown ?? '') &&
    JSON.stringify(a?.bindings ?? []) === JSON.stringify(b?.bindings ?? []);
}

export function changeSummary(before: string, after: string, oldDocument?: Documentation, newDocument?: Documentation): string {
  const labels: string[] = [];
  if (before !== after) {
    const marks = canvasMarks(before, after);
    const added = marks.filter(mark => mark.kind === 'add').length;
    const removed = marks.filter(mark => mark.kind === 'remove').length;
    const updated = marks.filter(mark => mark.kind === 'update').length;
    if (added) labels.push('新增 ' + added + ' 处元素');
    if (removed) labels.push('删除 ' + removed + ' 处元素');
    if (updated) labels.push('调整 ' + updated + ' 处元素');
    if (!marks.length) labels.push(businessSignature(before) === businessSignature(after) ? '样式调整' : '页面内容更新');
  }
  if (!sameDocumentation(oldDocument, newDocument)) labels.push('说明更新');
  return labels.join(' · ') || '内容一致';
}

export function snapshotDocumentation(markdown?: string, bindings?: DocumentBinding[]): Documentation {
  return markdown !== undefined ? { markdown, bindings } : null;
}

export const revisionSources = { manual: '手动保存', ai: 'AI 修改', restore: '版本恢复', import: '原型导入' };

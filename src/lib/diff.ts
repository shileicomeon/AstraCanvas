import type { DiffHunk } from '@/types';

/** 行级 LCS diff — 页面版本 HTML 对比 */
export function diffLines(oldText: string, newText: string): DiffHunk[] {
  const a = (oldText || '').split('\n');
  const b = (newText || '').split('\n');
  const n = a.length;
  const m = b.length;

  if (n * m > 16_000_000) {
    return [
      ...a.map((line) => ({ type: 'del' as const, line: 0, content: line })),
      ...b.map((line) => ({ type: 'add' as const, line: 0, content: line }))
    ];
  }

  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const out: DiffHunk[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ type: 'equal', line: j + 1, content: b[j] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: 'del', line: i + 1, content: a[i] });
      i++;
    } else {
      out.push({ type: 'add', line: j + 1, content: b[j] });
      j++;
    }
  }
  while (i < n) out.push({ type: 'del', line: i + 1, content: a[i++] });
  while (j < m) out.push({ type: 'add', line: j + 1, content: b[j++] });
  return out;
}

export function diffStats(hunks: DiffHunk[]) {
  return {
    added: hunks.filter((h) => h.type === 'add').length,
    removed: hunks.filter((h) => h.type === 'del').length,
    unchanged: hunks.filter((h) => h.type === 'equal').length
  };
}

/** 折叠连续未变更行，便于渲染 */
export interface DiffBlock {
  type: 'equal' | 'add' | 'del';
  lines: { line: number; content: string }[];
  collapsed?: boolean;
}

export function groupDiff(hunks: DiffHunk[], context = 4): DiffBlock[] {
  const blocks: DiffBlock[] = [];
  let buffer: DiffHunk[] = [];

  const flush = () => {
    if (!buffer.length) return;
    const same = buffer.every((h) => h.type === buffer[0].type);
    if (same) {
      blocks.push({
        type: buffer[0].type as DiffBlock['type'],
        lines: buffer.map((h) => ({ line: h.line, content: h.content }))
      });
    } else {
      for (const h of buffer) {
        const last = blocks[blocks.length - 1];
        if (last && last.type === h.type) last.lines.push({ line: h.line, content: h.content });
        else blocks.push({ type: h.type, lines: [{ line: h.line, content: h.content }] });
      }
    }
    buffer = [];
  };

  for (const h of hunks) {
    buffer.push(h);
    if (buffer.length > 400) flush();
  }
  flush();

  return blocks
    .filter((b) => b.type !== 'equal' || b.lines.length <= context * 2)
    .map((b) => (b.type === 'equal' && b.lines.length > context * 2 ? { ...b, collapsed: true } : b));
}

import { marked, type Tokens } from 'marked';
import type { FeatureSpec } from '@/types';

export interface MarkdownExportPage {
  id: string;
  name: string;
  version?: string;
  documentation?: string;
  specs: FeatureSpec[];
}

const normalize = (value: string) => value.replace(/\r\n?/g, '\n');
const singleLine = (value: string) => value.replace(/\s+/g, ' ').trim();
const escapeText = (value: string) => singleLine(value)
  .replace(/[\\`*_{}\[\]<>#&~]/g, '\\$&');

function inlineCode(value: string): string {
  const text = singleLine(value);
  const fence = '`'.repeat(Math.max(0, ...(text.match(/`+/g) ?? []).map(run => run.length)) + 1);
  const padded = text.startsWith('`') || text.endsWith('`') ? ' ' + text + ' ' : text;
  return fence + padded + fence;
}

function nestHeadings(markdown: string, depth: number): string {
  const source = normalize(markdown).replace(/<!-- ps-section:[\w-]+ -->\s*/g, '').replace(/^\s*\n|\n\s*$/g, '');
  const tokens = marked.lexer(source);
  const headings = tokens.filter((token): token is Tokens.Heading => token.type === 'heading');
  const firstDepth = headings.reduce((min, heading) => Math.min(min, heading.depth), 6);
  let cursor = 0;
  let output = '';
  for (const token of tokens) {
    const start = source.indexOf(token.raw, cursor);
    if (start === -1) continue;
    if (token.type === 'heading') {
      const heading = token as Tokens.Heading;
      output += source.slice(cursor, start) + '#'.repeat(Math.min(6, depth + heading.depth - firstDepth)) +
        ' ' + heading.text + (token.raw.match(/\n*$/)?.[0] ?? '');
    } else {
      output += source.slice(cursor, start) + token.raw;
    }
    cursor = start + token.raw.length;
  }
  const last = tokens.at(-1);
  const fence = last?.type === 'code' && last.raw.match(/^ {0,3}(`{3,}|~{3,})/);
  const closing = fence && new RegExp('^ {0,3}' + fence[1][0] + '{' + fence[1].length + ',}[ \t]*$');
  const unclosed = closing && !last?.raw.trimEnd().split('\n').slice(1).some(line => closing.test(line));
  return output + source.slice(cursor) + (unclosed && fence ? '\n' + fence[1] : '');
}

export function buildMarkdownExport(project: string, pages: MarkdownExportPage[], date: string): string {
  const specCount = pages.reduce((count, page) => count + page.specs.length, 0);
  const lines = [
    '# ' + escapeText(project) + ' · 功能说明',
    '',
    '- **导出日期** ' + escapeText(date),
    '- **收录范围** ' + pages.length + ' 个页面，' + specCount + ' 条元素说明'
  ];
  if (pages.length > 1) {
    lines.push('', '## 目录', '', ...pages.map((page, index) =>
      '- [' + escapeText(page.name) + '](#ps-page-' + (index + 1) + ')'));
  }
  pages.forEach((page, index) => {
    lines.push('', '<a id="ps-page-' + (index + 1) + '"></a>', '', '## ' + escapeText(page.name));
    if (page.version) lines.push('', '**最新保存版** ' + inlineCode(page.version));
    if (page.documentation?.trim()) {
      lines.push('', '### 页面说明', '', nestHeadings(page.documentation, 4));
    }
    if (page.specs.length) {
      lines.push('', '### 元素说明');
      for (const spec of page.specs) {
        lines.push('', '#### ' + escapeText(spec.title), '', '**元素 ID** ' + inlineCode(spec.elementId));
        if (spec.content.trim()) lines.push('', nestHeadings(spec.content, 5));
      }
    }
  });
  return lines.join('\n') + '\n';
}

export function markdownFileName(...parts: string[]): string {
  const name = parts.map(singleLine).join(' - ')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[. ]+|[. ]+$/g, '');
  return (Array.from(name).slice(0, 110).join('') || '功能说明') + '.md';
}

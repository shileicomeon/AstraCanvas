import { marked } from 'marked';
import { uid } from '@/db';
import type { DocumentBinding } from '@/types';

export interface DocumentSection {
  id: string;
  title: string;
  markdown: string;
  start: number;
  end: number;
}

export function documentSections(markdown: string): DocumentSection[] {
  const sections: DocumentSection[] = [];
  let offset = 0;
  for (const token of marked.lexer(markdown)) {
    if (token.type === 'heading') {
      const prefix = markdown.slice(0, offset);
      const marker = prefix.match(/<!-- ps-section:([\w-]+) -->\s*$/);
      const start = marker ? offset - marker[0].length : offset;
      sections.push({ id: marker?.[1] ?? 'section-' + (sections.length + 1), title: token.text,
        markdown: '', start, end: markdown.length });
    }
    offset += token.raw.length;
  }
  if (!sections.length || markdown.slice(0, sections[0].start).trim()) {
    sections.unshift({ id: 'overview', title: '概述', markdown: '', start: 0, end: markdown.length });
  }
  return sections.map((section, index) => ({ ...section,
    end: sections[index + 1]?.start ?? markdown.length,
    markdown: markdown.slice(section.start, sections[index + 1]?.start).replace(/<!-- ps-section:[\w-]+ -->\s*/g, '').trim()
  }));
}

export function prepareDocument(markdown: string, bindings: DocumentBinding[] = [], previousMarkdown?: string) {
  const source = markdown.replace(/\r\n?/g, '\n');
  const sections = documentSections(source);
  const previous = previousMarkdown ? documentSections(previousMarkdown) : [];
  const preserved = new Map<string, string>();
  const used = new Set<string>();
  for (const section of sections) {
    const matching = previous.find(row => row.title === section.title && !used.has(row.id));
    if (matching) { preserved.set(section.id, matching.id); used.add(matching.id); }
  }
  const unmatched = previous.filter(section => !used.has(section.id));
  sections.forEach(section => {
    const prior = !preserved.has(section.id) ? unmatched.shift() : undefined;
    if (!preserved.has(section.id) && prior && !used.has(prior.id)) {
      preserved.set(section.id, prior.id);
      used.add(prior.id);
    }
  });
  const ids = new Map<string, string>();
  let normalized = source;
  for (const section of [...sections].reverse()) {
    const marked = source.slice(section.start, section.end).startsWith('<!-- ps-section:');
    const id = section.id === 'overview' || marked ? section.id : preserved.get(section.id) ?? uid('section');
    ids.set(section.id, id);
    ids.set(id, id);
    if (!marked && id !== 'overview') normalized = normalized.slice(0, section.start) +
      '<!-- ps-section:' + id + ' -->\n' + normalized.slice(section.start);
  }
  return { markdown: normalized, bindings: bindings.filter(binding => ids.has(binding.sectionId))
    .map(binding => ({ ...binding, sectionId: ids.get(binding.sectionId)! })) };
}

export function businessSignature(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('style, link[rel="stylesheet"]').forEach(node => node.remove());
  doc.querySelectorAll('*').forEach(node => {
    for (const attribute of [...node.attributes]) {
      if (['class', 'style', 'width', 'height', 'bgcolor', 'color'].includes(attribute.name) || attribute.name.startsWith('data-ps-')) node.removeAttribute(attribute.name);
    }
  });
  return doc.documentElement.outerHTML;
}

export function changedDocumentSections(before: string, after: string, bindings: DocumentBinding[]): string[] {
  const oldDoc = new DOMParser().parseFromString(before, 'text/html');
  const newDoc = new DOMParser().parseFromString(after, 'text/html');
  function find(doc: Document, binding: DocumentBinding) {
    const byId = doc.querySelectorAll('[data-ps-id="' + CSS.escape(binding.elementId) + '"]');
    if (byId.length === 1) return byId[0];
    try { const matches = doc.querySelectorAll(binding.selector); return matches.length === 1 ? matches[0] : null; }
    catch { return null; }
  }
  return [...new Set(bindings.filter(binding => {
    const oldNode = find(oldDoc, binding);
    const newNode = find(newDoc, binding);
    if (!oldNode && !newNode) return false;
    return businessSignature(oldNode?.outerHTML ?? '') !== businessSignature(newNode?.outerHTML ?? '');
  }).map(binding => binding.sectionId))];
}

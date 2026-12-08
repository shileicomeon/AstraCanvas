import type { ElementInfo } from '@/types';
import type { CanvasMark, CanvasMatch, CanvasOperation } from '@/editor/canvasBus';
import { runtimeRemovalScript } from '@/editor/runtimeRemoval';
import { uid } from '@/db';

export const BUTTON = 'button, input[type="button"], input[type="submit"], [role="button"]';
const labelOf = (element: Element) => (element.getAttribute('aria-label') ||
  (element.tagName === 'INPUT' ? element.getAttribute('value') : element.textContent) || '').replace(/\s+/g, ' ').trim();

export function editTarget(doc: Document, id: unknown): Element | null {
  if (typeof id !== 'string' || !id) return null;
  const matches = doc.querySelectorAll(`body [data-ps-id="${CSS.escape(id)}"]`);
  return matches.length === 1 ? matches[0] : null;
}

export function serializePage(doc: Document): string {
  const doctype = doc.doctype ? new XMLSerializer().serializeToString(doc.doctype) + '\n' : '';
  return doctype + doc.documentElement.outerHTML;
}

// Only handle direct, affirmative deletion commands here. Other requests go to the model.
export function buttonDeletionRequest(text: string, element: ElementInfo | null | undefined) {
  const command = text.trim().replace(/[。！!]+$/, '');
  const match = command.match(/^(?:请)?(?:帮我)?(?:把)?(?:去掉|删除|移除|删掉)(?:这个|当前(?:选中)?(?:的)?|名为)?\s*([「『“"']?[^「」『』“”"'，。！？,\s]{1,32}[」』”"']?)\s*按钮$/);
  const selectedButton = element?.outerHtml
    ? new DOMParser().parseFromString(element.outerHtml, 'text/html').body.firstElementChild
    : null;
  const selectedLabel = selectedButton?.matches(BUTTON) ? labelOf(selectedButton) : '';
  const label = match?.[1]?.replace(/^[「『“"']|[」』”"']$/g, '') || (
    selectedLabel && /^(?:请)?(?:帮我)?(?:去掉|删除|移除|删掉)(?:这个|当前|选中)(?:的)?(?:按钮|元素)?$/.test(command)
      ? selectedLabel : ''
  );
  if (!label || /^(这个|该|当前|选中|全部|所有|每个|一个)$/.test(label)) return null;
  return { label, id: selectedLabel === label ? element?.id : undefined };
}

function* literalButtons(doc: Document) {
  for (const script of doc.querySelectorAll<HTMLScriptElement>('script:not([src])')) {
    if (script.type && !['module', 'text/javascript', 'application/javascript'].includes(script.type)) continue;
    // A complete literal button can be removed without rewriting its surrounding JavaScript.
    const code = script.textContent ?? '';
    for (const match of code.matchAll(/<button\b[^<>]*>(?:(?!<\/?button\b)[\s\S])*?<\/button\s*>/gi)) {
      if (match[0].includes('${')) continue;
      const template = doc.createElement('template');
      template.innerHTML = match[0];
      const element = template.content.firstElementChild;
      const start = match.index;
      if (element) yield { element, remove: () => {
        script.textContent = code.slice(0, start) + code.slice(start + match[0].length);
      } };
    }
  }
}

export function removeButton(html: string, label: string, target: CanvasMatch): { html: string; operation?: CanvasOperation } | { error: string } {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const candidates = Array.from(doc.body.querySelectorAll(BUTTON), (element) => ({
    element, remove: () => element.remove()
  })).concat(Array.from(literalButtons(doc)));
  const sameTag = candidates.filter(({ element }) => element.localName === target.tag);
  const bySourceId = sameTag.filter(({ element }) => element.getAttribute('data-ps-id') === target.elementId);
  const byDomId = target.id ? sameTag.filter(({ element }) => element.id === target.id) : [];
  const byMarkup = target.fingerprint ? sameTag.filter(({ element }) => {
    const clone = element.cloneNode(true) as Element;
    clone.removeAttribute('data-ps-id');
    clone.querySelectorAll('[data-ps-id]').forEach((child) => child.removeAttribute('data-ps-id'));
    return clone.outerHTML === target.fingerprint;
  }) : [];
  const matches = bySourceId.length === 1 ? bySourceId : byMarkup.length === 1 ? byMarkup : byDomId;
  if (matches.length === 1) {
    const inDocument = doc.body.contains(matches[0].element);
    matches[0].remove();
    if (inDocument) return { html: serializePage(doc), operation: { kind: 'remove', elementId: target.elementId } };
    // The current iframe's template code has already executed and can still redraw the old button.
    const runtimeScript = target.runtimeRemoval && runtimeRemovalScript(target.runtimeRemoval, uid('remove'));
    const operation: CanvasOperation | undefined = runtimeScript
      ? { kind: 'remove', elementId: target.elementId, runtimeScript, transient: true }
      : undefined;
    return { html: serializePage(doc), operation };
  }
  if (!target.runtimeRemoval) return { error: `找到了画布上的「${label}」按钮，但无法为它保存唯一的移除位置。` };
  const runtimeScript = runtimeRemovalScript(target.runtimeRemoval, uid('remove'));
  const script = doc.createElement('script');
  script.setAttribute('data-ps-runtime-removal', '');
  script.textContent = runtimeScript;
  doc.head.append(script);
  return { html: serializePage(doc), operation: { kind: 'remove', elementId: target.elementId, runtimeScript } };
}

function anchoredNodes(html: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const nodes = new Map<string, Element[]>();
  const templateNodes = Array.from(literalButtons(doc), ({ element }) => element);
  for (const node of [...doc.body.querySelectorAll('[data-ps-id], [id]'), ...templateNodes]) {
    if (node.matches('script, style, link, template')) continue;
    const id = node.getAttribute('data-ps-id');
    if (!id && !node.id) continue;
    const selector = id ? '[data-ps-id="' + CSS.escape(id) + '"]' : '#' + CSS.escape(node.id);
    const matches = nodes.get(selector) ?? [];
    matches.push(node);
    nodes.set(selector, matches);
  }
  return nodes;
}

export function canvasMarks(before: string, after: string): CanvasMark[] {
  const oldNodes = anchoredNodes(before);
  const newNodes = anchoredNodes(after);
  const pending: (CanvasMark & { node: Element })[] = [];
  for (const selector of new Set([...oldNodes.keys(), ...newNodes.keys()])) {
    const old = oldNodes.get(selector) ?? [];
    const next = newNodes.get(selector) ?? [];
    if (old.length > 1 || next.length > 1) continue;
    if (!next.length) {
      pending.push({ selector, kind: 'remove', node: old[0] });
    } else if (!old.length) {
      pending.push({ selector, kind: 'add', node: next[0] });
    } else {
      const a = old[0];
      const b = next[0];
      // Compare local markup so a changed child does not highlight every ancestor.
      const local = (node: Element) => {
        const shell = node.cloneNode(false) as Element;
        shell.append(...Array.from(node.childNodes).filter((child) => child.nodeType === 3).map((child) => child.cloneNode()));
        return shell.outerHTML;
      };
      if (local(a) !== local(b)) pending.push({ selector, kind: 'update', node: b });
    }
  }
  const addedOrRemoved = new Set(pending.filter(({ kind }) => kind !== 'update').map(({ node }) => node));
  return pending.filter(({ node }) => {
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      if (addedOrRemoved.has(parent)) return false;
    }
    return true;
  }).map(({ selector, kind }) => ({ selector, kind }));
}

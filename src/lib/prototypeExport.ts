import JSZip from 'jszip';
import type { DocumentBinding } from '@/types';
import { prototypeMetadata, PROTOTYPE_RUNTIME } from './prototypeRuntime';
import { adaptPrototypeScript } from './prototypeScript';

export interface PrototypeFile { path: string; content: string }
export interface PrototypeExportPage {
  name: string;
  path: string;
  html: string;
  documentation?: string;
  documentBindings?: DocumentBinding[];
}
export interface PrototypeManifest {
  format: 'productspace-prototype-v1';
  name: string;
  generatedIndex: boolean;
  pages: { path: string; name: string; documentPath?: string; documentBindings?: DocumentBinding[] }[];
}

export function prototypeFolderName(name: string): string {
  return name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/^[. ]+|[. ]+$/g, '') || '原型项目';
}

function pagePath(page: PrototypeExportPage): string {
  const path = (prototypeMetadata(page.html)?.path || page.path).replace(/\\/g, '/').replace(/^\/+/, '') || 'index.html';
  if (path.split('/').some(part => !part || part === '.' || part === '..' || /[<>:"|?*\u0000-\u001f]/.test(part))) {
    throw new Error('页面「' + page.name + '」的路径无法导出，请先调整页面路径');
  }
  return /\.html?$/i.test(path) ? path : path + '.html';
}

function standaloneHtml(html: string, path: string, packageId: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script[data-ps-bridge], script[data-ps-prototype-runtime], script[data-ps-prototype-context], meta[name="ps-prototype-path"], meta[name="ps-prototype-package"]').forEach(node => node.remove());
  for (const script of doc.querySelectorAll('script:not([src])')) {
    const type = (script.getAttribute('type') ?? '').toLowerCase();
    if (type && !['module', 'text/javascript', 'application/javascript'].includes(type)) continue;
    script.textContent = adaptPrototypeScript(script.textContent ?? '', type === 'module').replace(/<\/script/gi, '<\\/script');
  }
  for (const node of doc.querySelectorAll('*')) {
    for (const name of node.getAttributeNames().filter(name => /^on/i.test(name))) {
      node.setAttribute(name, adaptPrototypeScript(node.getAttribute(name)!));
    }
  }
  const metadata = [['path', encodeURIComponent(path)], ['package', packageId]].map(([name, content]) => {
    const meta = doc.createElement('meta');
    meta.name = 'ps-prototype-' + name;
    meta.content = content;
    return meta;
  });
  const context = doc.createElement('script');
  context.setAttribute('data-ps-prototype-context', '');
  const prefix = '../'.repeat(path.split('/').length - 1) || './';
  context.textContent = 'window.__PS_PROTOTYPE_CONTEXT__={baseHref:new URL(' + JSON.stringify(prefix) + ',window.location.href).href};';
  const runtime = doc.createElement('script');
  runtime.setAttribute('data-ps-prototype-runtime', '');
  runtime.textContent = PROTOTYPE_RUNTIME;
  doc.head.prepend(...metadata, context, runtime);
  return '<!DOCTYPE html>\n' + doc.documentElement.outerHTML;
}

export function buildPrototypeFiles(name: string, pages: PrototypeExportPage[]): PrototypeFile[] {
  if (!pages.length) throw new Error('项目中没有可导出的页面');
  const files: PrototypeFile[] = [];
  const paths = new Set<string>();
  const packageId = 'prototype_' + crypto.randomUUID();
  const manifest: PrototypeManifest = { format: 'productspace-prototype-v1', name, generatedIndex: false, pages: [] };
  for (const page of pages) {
    const path = pagePath(page);
    if (paths.has(path.toLowerCase())) throw new Error('多个页面使用了相同的导出路径「' + path + '」，请先调整页面路径');
    paths.add(path.toLowerCase());
    files.push({ path, content: standaloneHtml(page.html, path, packageId) });
    const entry: PrototypeManifest['pages'][number] = { path, name: page.name };
    if (page.documentation !== undefined) {
      entry.documentPath = path + '.md';
      entry.documentBindings = page.documentBindings ?? [];
      files.push({ path: entry.documentPath, content: page.documentation });
    }
    manifest.pages.push(entry);
  }
  if (!paths.has('index.html')) {
    const doc = document.implementation.createHTMLDocument(name);
    doc.documentElement.lang = 'zh-CN';
    const title = doc.createElement('h1');
    title.textContent = name;
    const list = doc.createElement('ul');
    for (const page of manifest.pages) {
      const row = doc.createElement('li');
      const link = doc.createElement('a');
      link.href = page.path.split('/').map(encodeURIComponent).join('/');
      link.textContent = page.name;
      row.append(link);
      list.append(row);
    }
    doc.body.append(title, list);
    files.unshift({ path: 'index.html', content: '<!DOCTYPE html>\n' + doc.documentElement.outerHTML });
    manifest.generatedIndex = true;
  }
  files.push({ path: 'productspace-export.json', content: JSON.stringify(manifest, null, 2) });
  return files;
}

export async function zipPrototypeFiles(name: string, files: PrototypeFile[], onProgress?: (percent: number) => void): Promise<Blob> {
  const zip = new JSZip();
  const root = prototypeFolderName(name);
  for (const file of files) zip.file(root + '/' + file.path, file.content);
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' }, progress => onProgress?.(Math.round(progress.percent)));
}

export async function writePrototypeFiles(directory: FileSystemDirectoryHandle, name: string, files: PrototypeFile[], onProgress?: (percent: number) => void): Promise<void> {
  const root = await directory.getDirectoryHandle(prototypeFolderName(name), { create: true });
  for (const [index, file] of files.entries()) {
    const parts = file.path.split('/');
    let folder = root;
    for (const part of parts.slice(0, -1)) folder = await folder.getDirectoryHandle(part, { create: true });
    const handle = await folder.getFileHandle(parts.at(-1)!, { create: true });
    const stream = await handle.createWritable();
    try {
      await stream.write(file.content);
      await stream.close();
    } catch (error) {
      await stream.abort().catch(() => {});
      throw error;
    }
    onProgress?.(Math.round((index + 1) / files.length * 100));
  }
}

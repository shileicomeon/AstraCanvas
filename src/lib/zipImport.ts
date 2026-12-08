import JSZip from 'jszip';
import { extractTitle } from './html';
import { adaptPrototypeScript } from './prototypeScript';
import { PROTOTYPE_RUNTIME } from './prototypeRuntime';
import type { DocumentBinding } from '@/types';
import type { PrototypeManifest } from './prototypeExport';

export interface ImportedPage {
  name: string;
  path: string;
  html: string;
  documentation?: string;
  documentPath?: string;
  documentBindings?: DocumentBinding[];
}
interface PrototypeEntry { path: string; text: () => Promise<string>; bytes: () => Promise<Uint8Array> }
const ORIGIN = 'https://prototype.invalid/';

function resolvePath(reference: string, from: string): { path: string; hash: string } | null {
  if (!reference.trim() || /^(?:[a-z][\w+.-]*:|\/\/|#)/i.test(reference.trim())) return null;
  const url = new URL(reference, ORIGIN + from);
  return { path: decodeURIComponent(url.pathname.slice(1)), hash: url.hash };
}

function mimeOf(path: string): string {
  const types: Record<string, string> = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml',
    webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2',
    ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject', css: 'text/css',
    js: 'text/javascript', mjs: 'text/javascript', json: 'application/json',
    mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav'
  };
  return types[path.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';
}

export async function importZipPrototype(file: File, onProgress?: (message: string) => void): Promise<ImportedPage[]> {
  const zip = await JSZip.loadAsync(file);
  const entries = Object.values(zip.files).filter(entry => !entry.dir).map(entry => ({
    path: entry.name, text: () => entry.async('string'), bytes: () => entry.async('uint8array')
  }));
  return importPrototype(entries, onProgress);
}

export async function importDirectoryPrototype(files: File[], onProgress?: (message: string) => void): Promise<ImportedPage[]> {
  return importPrototype(files.map(file => ({ path: file.webkitRelativePath || file.name,
    text: () => file.text(), bytes: async () => new Uint8Array(await file.arrayBuffer()) })), onProgress);
}

/** Directory readers can return several batches. Read every batch before importing. */
export async function droppedPrototypeFiles(transfer: DataTransfer): Promise<File[]> {
  const entries = Array.from(transfer.items).map(item => item.webkitGetAsEntry?.()).filter((entry): entry is FileSystemEntry => !!entry);
  if (!entries.some(entry => entry.isDirectory)) return Array.from(transfer.files);
  async function read(entry: FileSystemEntry, prefix = ''): Promise<File[]> {
    const path = prefix + entry.name;
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      Object.defineProperty(file, 'webkitRelativePath', { value: path, configurable: true });
      return [file];
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    const files: File[] = [];
    while (true) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      for (const child of batch) files.push(...await read(child, path + '/'));
    }
    return files;
  }
  const files: File[] = [];
  for (const entry of entries) files.push(...await read(entry));
  return files;
}

async function importPrototype(input: PrototypeEntry[], onProgress?: (message: string) => void): Promise<ImportedPage[]> {
  const entries = input.filter(entry => !entry.path.replace(/\\/g, '/').split('/').some(part => part.startsWith('.') || part === '__MACOSX'));
  const firstRoot = entries[0]?.path.split('/')[0] + '/';
  const stripRoot = entries.length > 0 && entries.every(entry => entry.path.startsWith(firstRoot));
  const files = new Map(entries.map(entry => {
    const path = entry.path.replace(/\\/g, '/').replace(/^\.\//, '');
    return [stripRoot ? path.slice(firstRoot.length) : path, entry] as const;
  }));
  let manifest: PrototypeManifest | undefined;
  const manifestFile = files.get('productspace-export.json');
  if (manifestFile) {
    const parsed = JSON.parse(await manifestFile.text());
    if (parsed?.format !== 'productspace-prototype-v1' || !Array.isArray(parsed.pages) ||
        !parsed.pages.every((page: any) => typeof page.path === 'string' && typeof page.name === 'string')) {
      throw new Error('原型包的项目清单格式不正确');
    }
    manifest = parsed;
  }
  const manifestPages = new Map(manifest?.pages.map(page => [page.path, page]) ?? []);
  for (const page of manifest?.pages ?? []) {
    if (!/\.html?$/i.test(page.path) || !files.has(page.path)) throw new Error('原型包缺少页面「' + page.path + '」');
  }
  const paths = manifest ? [...manifestPages.keys()] : [...files.keys()].filter(path => /\.html?$/i.test(path)).sort((a, b) => {
    const rank = (path: string) => /(^|\/)(index|start|home)\.html?$/i.test(path) ? path.split('/').length : 1000;
    return rank(a) - rank(b) || a.localeCompare(b, 'zh-CN');
  });
  if (!paths.length) throw new Error('没有找到 HTML 页面，请选择包含 HTML、CSS、JS 的完整原型文件夹或 ZIP');
  onProgress?.('找到 ' + paths.length + ' 个页面，正在处理资源…');
  const packageId = 'prototype_' + crypto.randomUUID();
  const dataUris = new Map<string, Promise<string>>();

  function resource(reference: string, from: string) {
    const resolved = resolvePath(reference, from);
    if (!resolved) return null;
    const entry = files.get(resolved.path);
    if (!entry) throw new Error('原型缺少资源「' + resolved.path + '」，请导入完整文件夹或 ZIP');
    return { ...resolved, entry };
  }

  async function dataUri(reference: string, from: string): Promise<string | null> {
    const asset = resource(reference, from);
    if (!asset) return null;
    if (!dataUris.has(asset.path)) dataUris.set(asset.path, asset.entry.bytes().then(bytes => {
      let binary = '';
      for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
      return 'data:' + mimeOf(asset.path) + ';base64,' + btoa(binary);
    }));
    return (await dataUris.get(asset.path)!) + asset.hash;
  }

  async function cssUrls(source: string, from: string): Promise<string> {
    let result = source;
    for (const match of [...source.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)]) {
      const value = await dataUri(match[2].trim(), from);
      if (value) result = result.replace(match[0], 'url("' + value + '")');
    }
    return result;
  }

  async function stylesheet(source: string, from: string, ancestors = new Set<string>()): Promise<string> {
    let result = source;
    for (const match of [...source.matchAll(/@import\s+(?:url\(\s*)?['"]([^'"]+)['"]\s*\)?\s*([^;]*);/gi)]) {
      const asset = resource(match[1], from);
      if (!asset) continue;
      let replacement = '';
      if (!ancestors.has(asset.path)) {
        const css = await stylesheet(await asset.entry.text(), asset.path, new Set([...ancestors, asset.path]));
        replacement = match[2].trim() ? '@media ' + match[2].trim() + '{' + css + '}' : css;
      }
      result = result.replace(match[0], replacement);
    }
    return cssUrls(result, from);
  }

  const pages: ImportedPage[] = [];
  for (const path of paths) {
    const source = await files.get(path)!.text();
    const doc = new DOMParser().parseFromString(source, 'text/html');
    doc.querySelectorAll('script[data-ps-prototype-runtime], script[data-ps-prototype-context], script[data-ps-bridge], meta[name="ps-prototype-path"], meta[name="ps-prototype-package"]').forEach(node => node.remove());
    const base = doc.querySelector('base[href]')?.getAttribute('href');
    const from = base ? new URL(base, ORIGIN + path).pathname.slice(1) : path;
    doc.querySelectorAll('base').forEach(node => node.remove());
    for (const link of doc.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"][href]')) {
      const asset = resource(link.getAttribute('href')!, from);
      if (!asset) continue;
      const style = doc.createElement('style');
      if (link.media) style.media = link.media;
      style.dataset.psInlined = asset.path;
      style.textContent = await stylesheet(await asset.entry.text(), asset.path, new Set([asset.path]));
      link.replaceWith(style);
    }
    for (const script of doc.querySelectorAll('script')) {
      const type = (script.getAttribute('type') ?? '').toLowerCase();
      if (type && !['module', 'text/javascript', 'application/javascript'].includes(type)) continue;
      let code = script.textContent ?? '';
      const reference = script.getAttribute('src');
      if (reference) {
        const asset = resource(reference, from);
        if (!asset) continue;
        code = await asset.entry.text();
        script.dataset.psInlined = asset.path;
        for (const attribute of ['src', 'integrity', 'crossorigin', 'async', 'defer']) script.removeAttribute(attribute);
      }
      try { script.textContent = adaptPrototypeScript(code, type === 'module').replace(/<\/script/gi, '<\\/script'); }
      catch (error) { throw new Error('无法处理「' + path + '」的脚本 ' + (reference ?? '') + '，' + (error instanceof Error ? error.message : '脚本语法不受支持')); }
    }
    for (const node of doc.querySelectorAll<HTMLElement>('*')) {
      for (const attribute of node.getAttributeNames().filter(name => /^on/i.test(name))) {
        node.setAttribute(attribute, adaptPrototypeScript(node.getAttribute(attribute)!));
      }
      if (node.hasAttribute('style')) node.setAttribute('style', await cssUrls(node.getAttribute('style')!, from));
      if (node.tagName === 'STYLE' && !node.hasAttribute('data-ps-inlined')) node.textContent = await stylesheet(node.textContent ?? '', from);
      if (['IMG', 'SOURCE', 'VIDEO', 'AUDIO', 'INPUT', 'TRACK', 'LINK', 'IMAGE', 'USE'].includes(node.tagName)) {
        for (const attribute of ['src', 'poster', 'href', 'xlink:href']) {
          const reference = node.getAttribute(attribute);
          if (!reference) continue;
          const value = await dataUri(reference, from);
          if (value) node.setAttribute(attribute, value);
        }
        const srcset = node.getAttribute('srcset');
        if (srcset && !srcset.includes('data:')) {
          const values = [];
          for (const item of srcset.split(',')) {
            const [reference, ...descriptor] = item.trim().split(/\s+/);
            values.push([await dataUri(reference, from) ?? reference, ...descriptor].join(' '));
          }
          node.setAttribute('srcset', values.join(', '));
        }
      }
    }
    const refresh = doc.querySelector('meta[http-equiv="refresh" i]');
    const redirect = refresh?.getAttribute('content')?.match(/^\s*([\d.]+)\s*;\s*url\s*=\s*['"]?(.*?)['"]?\s*$/i);
    refresh?.remove();
    if (redirect && !Array.from(doc.scripts).some(script => script.textContent?.includes('__PS_PROTOTYPE__.location'))) {
      const script = doc.createElement('script');
      script.textContent = 'setTimeout(function(){window.__PS_PROTOTYPE__.location.replace(' + JSON.stringify(redirect[2]).replace(/</g, '\\u003c') + ')},' + Number(redirect[1]) * 1000 + ');';
      doc.body.appendChild(script);
    }
    const runtime = doc.createElement('script');
    runtime.setAttribute('data-ps-prototype-runtime', '');
    runtime.textContent = PROTOTYPE_RUNTIME;
    const metadata = [['path', encodeURIComponent(path)], ['package', packageId]].map(([name, content]) => {
      const meta = doc.createElement('meta');
      meta.name = 'ps-prototype-' + name;
      meta.content = content;
      return meta;
    });
    doc.head.prepend(...metadata, runtime);
    const fallback = path.split('/').pop()!.replace(/\.html?$/i, '');
    const saved = manifestPages.get(path);
    const page: ImportedPage = { name: saved?.name ?? extractTitle(source, fallback), path, html: '<!DOCTYPE html>\n' + doc.documentElement.outerHTML };
    if (saved?.documentPath) {
      const document = files.get(saved.documentPath);
      if (!document) throw new Error('原型包缺少说明文件「' + saved.documentPath + '」');
      page.documentPath = saved.documentPath;
      page.documentation = await document.text();
      page.documentBindings = Array.isArray(saved.documentBindings) ? saved.documentBindings.filter(binding =>
        binding && ['sectionId', 'elementId', 'selector', 'label'].every(key => typeof binding[key as keyof DocumentBinding] === 'string')) : [];
    }
    pages.push(page);
    onProgress?.('已处理 ' + pages.length + ' / ' + paths.length + ' 页');
  }
  return pages;
}

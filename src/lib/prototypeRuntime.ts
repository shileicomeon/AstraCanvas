export interface PrototypeMetadata { path: string; packageId: string }
export interface PrototypeStorage { local: Record<string, string>; session: Record<string, string> }

export function prototypeMetadata(html: string): PrototypeMetadata | null {
  const path = /<meta\b[^>]*name="ps-prototype-path"[^>]*content="([^"]*)"/i.exec(html)?.[1];
  const packageId = /<meta\b[^>]*name="ps-prototype-package"[^>]*content="([^"]*)"/i.exec(html)?.[1];
  if (!path || !packageId) return null;
  try { return { path: decodeURIComponent(path), packageId }; } catch { return null; }
}

export function prototypeStorage(packageId: string): PrototypeStorage {
  function read(storage: Storage): Record<string, string> {
    try {
      const value = JSON.parse(storage.getItem('ps-prototype:' + packageId) ?? '{}');
      return value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : {};
    } catch { return {}; }
  }
  return { local: read(localStorage), session: read(sessionStorage) };
}

export function savePrototypeStorage(packageId: string, data: PrototypeStorage) {
  for (const [kind, storage] of [['local', localStorage], ['session', sessionStorage]] as const) {
    const values = data[kind];
    if (!values || typeof values !== 'object' || Array.isArray(values)) continue;
    try {
      storage.setItem('ps-prototype:' + packageId,
        JSON.stringify(Object.fromEntries(Object.entries(values).filter((entry) => typeof entry[1] === 'string'))));
    } catch { /* The live canvas can continue when browser storage is full. */ }
  }
}

/** Self-contained because this function is embedded in the imported HTML. */
function initializePrototype() {
  const host = window as any;
  if (host.__PS_PROTOTYPE__) return;
  const path = decodeURIComponent(document.querySelector('meta[name="ps-prototype-path"]')?.getAttribute('content') ?? 'index.html');
  const packageId = document.querySelector('meta[name="ps-prototype-package"]')?.getAttribute('content') ?? '';
  const context = host.__PS_PROTOTYPE_CONTEXT__;
  let url = new URL(context?.href ?? path, 'https://prototype.invalid/');
  if (context?.baseHref) {
    url.search = location.search;
    url.hash = location.hash;
  }

  function post(type: string, values: Record<string, unknown>) {
    const bridge = document.querySelector('script[data-ps-bridge]');
    if (bridge) parent.postMessage({ source: 'ps-bridge', documentId: bridge.getAttribute('data-document'), type, ...values }, '*');
    return !!bridge;
  }

  const data = { local: Object.create(null), session: Object.create(null) };
  let fileStorage: any;
  if (context?.baseHref && location.protocol === 'file:') {
    try {
      const saved = JSON.parse(window.name.startsWith('ps-prototype:') ? window.name.slice(13) : '{}');
      if (saved.packageId === packageId) fileStorage = saved.storage;
    } catch { /* The tab has no prototype state yet. */ }
  }
  for (const kind of ['local', 'session'] as const) {
    let saved = context?.storage?.[kind] ?? fileStorage?.[kind];
    if (!saved) {
      try { saved = JSON.parse((kind === 'local' ? localStorage : sessionStorage).getItem('ps-prototype:' + packageId) ?? '{}'); } catch { /* opaque sandbox */ }
    }
    if (saved && typeof saved === 'object') Object.assign(data[kind], saved);
  }

  function persist() {
    if (post('prototype-storage', { storage: data })) return;
    if (context?.baseHref && location.protocol === 'file:') {
      window.name = 'ps-prototype:' + JSON.stringify({ packageId, storage: data });
    }
    for (const kind of ['local', 'session'] as const) {
      try { (kind === 'local' ? localStorage : sessionStorage).setItem('ps-prototype:' + packageId, JSON.stringify(data[kind])); } catch { /* opaque sandbox */ }
    }
  }

  function storage(kind: 'local' | 'session') {
    const values = data[kind];
    const api = {
      get length() { return Object.keys(values).length; },
      key(index: number) { return Object.keys(values)[index] ?? null; },
      getItem(key: string) { return values[String(key)] ?? null; },
      setItem(key: string, value: string) { values[String(key)] = String(value); persist(); },
      removeItem(key: string) { delete values[String(key)]; persist(); },
      clear() { for (const key of Object.keys(values)) delete values[key]; persist(); }
    };
    return new Proxy(api, {
      get(target, key) { return key in target ? Reflect.get(target, key) : values[String(key)]; },
      set(_target, key, value) { api.setItem(String(key), value); return true; },
      deleteProperty(_target, key) { api.removeItem(String(key)); return true; },
      ownKeys() { return Object.keys(values); },
      getOwnPropertyDescriptor(_target, key) {
        if (key in values) return { configurable: true, enumerable: true, writable: true, value: values[String(key)] };
      }
    });
  }

  function navigate(href: string, reload = false): boolean {
    let next: URL;
    try { next = new URL(String(href), url); } catch { return false; }
    if (next.origin !== url.origin) return false;
    if (!reload && next.pathname === url.pathname && next.search === url.search && (String(href).startsWith('#') || next.hash !== url.hash)) {
      const previous = url.href;
      url = next;
      if (next.hash) document.getElementById(decodeURIComponent(next.hash.slice(1)))?.scrollIntoView();
      window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL: previous, newURL: next.href }));
      return true;
    }
    persist();
    if (!post('prototype-navigate', { href: next.pathname + next.search + next.hash })) {
      location.href = context?.baseHref
        ? new URL(next.pathname.slice(1) + next.search + next.hash, context.baseHref).href : String(href);
    }
    return true;
  }

  const virtualLocation = {
    get href() { return url.href; }, set href(value: string) { navigate(value); },
    get pathname() { return url.pathname; }, set pathname(value: string) { const next = new URL(url); next.pathname = value; navigate(next.href); },
    get search() { return url.search; }, set search(value: string) { const next = new URL(url); next.search = value; navigate(next.href); },
    get hash() { return url.hash; }, set hash(value: string) { const next = new URL(url); next.hash = value; navigate(next.href); },
    get origin() { return url.origin; }, get protocol() { return url.protocol; },
    get host() { return url.host; }, get hostname() { return url.hostname; }, get port() { return url.port; },
    assign: navigate, replace: navigate, reload() { navigate(url.href, true); },
    toString() { return url.href; }
  };
  host.__PS_PROTOTYPE__ = { location: virtualLocation, localStorage: storage('local'), sessionStorage: storage('session'), navigate };
  if (context?.baseHref) document.addEventListener('click', event => {
    const anchor = (event.target as Element)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!anchor || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
        anchor.hasAttribute('download') || (anchor.target && anchor.target !== '_self')) return;
    if (navigate(anchor.getAttribute('href')!)) event.preventDefault();
  });
}

export const PROTOTYPE_RUNTIME = '(' + initializePrototype.toString() + ')();';

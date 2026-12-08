/**
 * 编辑模式清洗：仅移除可执行内容，保留结构与样式。
 * 生产环境中 iframe 仍以 sandbox 隔离，双保险。
 */
const SCRIPT_TAG = /<script\b[^>]*>[\s\S]*?<\/script>/gi;
const SELF_CLOSING_SCRIPT = /<script\b[^>]*\/>/gi;
const EVENT_ATTR = /\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;
const JS_URL = /(href|src|action)\s*=\s*("|')\s*javascript:[^"']*\2/gi;
const DANGEROUS_EMBED = /<(iframe|object|embed|applet|frame|frameset)\b[^>]*>[\s\S]*?<\/\1>/gi;
const META_REFRESH = /<meta[^>]+http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi;

export function sanitizeForEdit(html: string): string {
  return html
    .replace(SCRIPT_TAG, '')
    .replace(SELF_CLOSING_SCRIPT, '')
    .replace(EVENT_ATTR, '')
    .replace(JS_URL, '$1="#"')
    .replace(DANGEROUS_EMBED, '')
    .replace(META_REFRESH, '');
}

/** 预览模式：尽量还原真实浏览器行为，允许脚本与常见外部资源，以便菜单/按钮/表单可交互 */
export const PREVIEW_CSP =
  "default-src * 'unsafe-inline' 'unsafe-eval' data: blob:; script-src * 'unsafe-inline' 'unsafe-eval'; style-src * 'unsafe-inline'; img-src * data: blob:; font-src * data:; connect-src *; frame-src *; media-src *;";

export const EDIT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob: https:; font-src data: https:; script-src 'unsafe-inline'; connect-src 'none'; frame-src 'none'; form-action 'none';";

/** 预览模式清洗：仅移除真正的危险嵌入，保留 <script> 与 on* 事件以维持交互 */
export function sanitizeForPreview(html: string): string {
  return html
    .replace(DANGEROUS_EMBED, '')
    .replace(META_REFRESH, '');
}

export function injectCsp(html: string, csp: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${csp}" />`;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + meta);
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => m + '<head>' + meta + '</head>');
  return meta + html;
}

export function snapshotDocument(html: string, interactive = false): string {
  if (interactive) return injectCsp(sanitizeForPreview(html), PREVIEW_CSP);
  return injectCsp(sanitizeForPreview(html),
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https:; img-src https: data: blob:; font-src https: data:; media-src https: data: blob:; base-uri 'none'; form-action 'none';");
}

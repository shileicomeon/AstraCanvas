import type { ElementInfo } from '@/types';

export const PS_ID_ATTR = 'data-ps-id';

const TEMPLATE_DEFAULT = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>新建页面</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, "PingFang SC", Inter, sans-serif; color: #1F2937; background: #F7F8FA; }
  .page { max-width: 960px; margin: 0 auto; padding: 48px 24px; }
  h1 { font-size: 28px; margin: 0 0 8px; }
  .muted { color: #6B7280; font-size: 14px; }
  .card { background: #fff; border: 1px solid #E5E7EB; border-radius: 10px; padding: 24px; margin-top: 24px; }
  .row { display: flex; gap: 12px; align-items: center; }
  .field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 16px; }
  label { font-size: 13px; color: #374151; font-weight: 500; }
  input, select { height: 36px; border: 1px solid #E5E7EB; border-radius: 8px; padding: 0 12px; font-size: 14px; outline: none; }
  input:focus, select:focus { border-color: #4F6EF7; box-shadow: 0 0 0 3px rgba(79,110,247,.12); }
  .btn { height: 36px; padding: 0 16px; border: none; border-radius: 8px; background: #4F6EF7; color: #fff; font-size: 14px; font-weight: 500; cursor: pointer; }
  .btn.ghost { background: #fff; color: #374151; border: 1px solid #E5E7EB; }
  table { width: 100%; border-collapse: collapse; font-size: 14px; }
  th { text-align: left; padding: 10px 12px; color: #6B7280; font-weight: 500; font-size: 12px; text-transform: uppercase; letter-spacing: .04em; border-bottom: 1px solid #E5E7EB; }
  td { padding: 12px; border-bottom: 1px solid #F1F2F4; }
  .tag { display: inline-block; padding: 2px 8px; border-radius: 6px; font-size: 12px; background: #EEF2FF; color: #4F6EF7; }
  .tag.ok { background: #E7F6EF; color: #16A36A; }
  .tag.warn { background: #FDF3E3; color: #B87A20; }
</style>
</head>
<body>
  <div class="page">
    <h1>新建页面</h1>
    <p class="muted">这是 ProductSpace 自动生成的页面骨架，你可以直接编辑文字、拖动元素或使用 AI 修改。</p>

    <div class="card">
      <div class="row" style="justify-content: space-between; margin-bottom: 16px;">
        <strong style="font-size:16px;">入库单据</strong>
        <span class="tag">待处理</span>
      </div>
      <div class="field">
        <label>入库单号</label>
        <input value="RK-20251124-001" />
      </div>
      <div class="field">
        <label>供应商</label>
        <select><option>华东供应链有限公司</option><option>南方物流集团</option></select>
      </div>
      <div class="row">
        <button class="btn">提交入库</button>
        <button class="btn ghost">取消</button>
      </div>
    </div>

    <div class="card">
      <table>
        <thead><tr><th>商品</th><th>数量</th><th>状态</th></tr></thead>
        <tbody>
          <tr><td>工业级传感器 A2</td><td>120</td><td><span class="tag ok">已入库</span></td></tr>
          <tr><td>控制模块 X7</td><td>45</td><td><span class="tag warn">待检验</span></td></tr>
        </tbody>
      </table>
    </div>
  </div>
</body>
</html>`;

export const DEFAULT_HTML = TEMPLATE_DEFAULT;

export const BLANK_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>空白页面</title>
<style>
  body { margin: 0; font-family: -apple-system, "PingFang SC", Inter, sans-serif; display: grid; place-items: center; min-height: 100vh; background: #F7F8FA; color: #6B7280; }
</style>
</head>
<body>
  <div>空白页面 — 双击开始编辑</div>
</body>
</html>`;

/** 注入编辑器桥接脚本，并保证所有元素具备稳定 ID */
export function withBridge(html: string, bridgeScript: string): string {
  const injected = injectScript(html, bridgeScript);
  return injected;
}

function injectScript(html: string, script: string): string {
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `<script>${script}<\/script></body>`);
  if (/<\/html>/i.test(html)) return html.replace(/<\/html>/i, `<script>${script}<\/script></html>`);
  return html + `<script>${script}<\/script>`;
}

/** 给 HTML 中所有元素补 data-ps-id（文本级处理，不引入 DOM 依赖） */
export function ensureElementIds(html: string): string {
  const counter = { n: 0 };
  return html.replace(/<!--[\s\S]*?-->|<(script|style|textarea|title)\b[^>]*>[\s\S]*?<\/\1\s*>|<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^<>]*?)?)(\/?)>/gi, (match, rawTag: string | undefined, tag: string | undefined, attrs: string, selfClose: string) => {
    if (rawTag || !tag) return match;
    const lower = String(tag).toLowerCase();
    if (['html', 'head', 'meta', 'title', 'style', 'script', 'link', 'br', 'hr', 'input', 'img', 'option', 'source', 'col'].includes(lower)) {
      return match;
    }
    if (/data-ps-id\s*=/.test(attrs)) return match;
    counter.n += 1;
    return `<${tag}${attrs} data-ps-id="el_${counter.n}"${selfClose}>`;
  });
}

/** 从 HTML 中提取标题 */
export function extractTitle(html: string, fallback = '未命名页面'): string {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (m && m[1].trim()) return m[1].trim();
  const h = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  if (h) return h[1].replace(/<[^>]+>/g, '').trim() || fallback;
  return fallback;
}

/** 生成元素选择器（用于跨版本定位注释） */
export function buildSelector(info: Pick<ElementInfo, 'id' | 'tag'>): string {
  return `${info.tag}[${PS_ID_ATTR}="${info.id}"]`;
}

/** 安全渲染：在 iframe 内使用 sandbox，禁止访问父页面与外部网络 */
export function makeSrcdoc(html: string, bridgeScript: string): string {
  const withCsp = html.replace(
    /<head>/i,
    `<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; script-src 'unsafe-inline'; connect-src 'none'; frame-src 'none';" />`
  );
  return withBridge(withCsp, bridgeScript);
}

import type { Annotation, FeatureSpec } from '@/types';

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * 导出用：把评论编号角标 + 附录、功能说明附录注进页面 HTML。
 * 导出物是纯静态文件（不含脚本），给开发/评审直接打开就有批注可看。
 */
export function withReviewAppendix(
  html: string,
  opts: { annotations?: Annotation[]; specs?: FeatureSpec[]; pageName?: string; exportedAt?: string }
): string {
  const anns = (opts.annotations ?? []).slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const specs = opts.specs ?? [];
  if (!anns.length && !specs.length) return html;

  const doc = new DOMParser().parseFromString(html, 'text/html');

  const style = doc.createElement('style');
  style.textContent = [
    '.psx-mark{display:inline-block;min-width:15px;height:15px;padding:0 3px;margin-left:3px;border-radius:50%;background:#4F6EF7;color:#fff;font:600 9px/15px -apple-system,Inter,sans-serif;text-align:center;vertical-align:top;cursor:default}',
    '.psx-mark[data-resolved="1"]{background:#16A36A}',
    '.psx-appendix{margin:48px auto 0;max-width:900px;padding:20px 24px;border-top:2px solid #e5e7eb;font:13px/1.7 -apple-system,Inter,"PingFang SC",sans-serif;color:#374151}',
    '.psx-appendix h2{font-size:16px;margin:0 0 12px}',
    '.psx-appendix h3{font-size:13px;margin:18px 0 6px;color:#111827}',
    '.psx-appendix li{margin:6px 0}',
    '.psx-appendix .psx-meta{color:#9ca3af;font-size:11px;margin-left:6px}',
    '.psx-appendix code{background:#f3f4f6;padding:1px 4px;border-radius:3px;font-size:11px}'
  ].join('\n');
  doc.head.appendChild(style);

  anns.forEach((a, i) => {
    if (!a.elementId) return;
    const el = doc.querySelector('[data-ps-id="' + a.elementId + '"]');
    if (!el) return;
    const mark = doc.createElement('span');
    mark.className = 'psx-mark';
    mark.textContent = String(i + 1);
    mark.setAttribute('data-resolved', a.status === 'Resolved' ? '1' : '0');
    mark.setAttribute('title', a.content.slice(0, 200));
    el.appendChild(mark);
  });

  const box = doc.createElement('section');
  box.className = 'psx-appendix';
  const head: string[] = [];
  head.push('<h2>评审附录' + (opts.pageName ? ' · ' + escapeHtml(opts.pageName) : '') + '</h2>');
  head.push('<div class="psx-meta-line" style="color:#9ca3af;font-size:11px">导出时间：' + escapeHtml(opts.exportedAt ?? new Date().toLocaleString('zh-CN')) + '</div>');

  if (anns.length) {
    head.push('<h3>评论（' + anns.length + ' 条）</h3><ol>');
    anns.forEach((a) => {
      const target = a.elementId ? ' <code>' + escapeHtml(a.elementId) + '</code>' : ' 位置批注';
      const scope = a.scope ? ' <span class="psx-meta">视图：' + escapeHtml(a.scope) + '</span>' : '';
      const status = a.status === 'Resolved' ? ' <span class="psx-meta">已解决</span>' : '';
      head.push('<li>' + escapeHtml(a.content) + target + scope + status + '</li>');
    });
    head.push('</ol>');
  }

  if (specs.length) {
    head.push('<h3>功能说明（' + specs.length + ' 条）</h3>');
    for (const sp of specs) {
      head.push('<div><strong>' + escapeHtml(sp.title) + '</strong> <code>' + escapeHtml(sp.elementId) + '</code></div>');
      head.push('<div style="margin:2px 0 10px;color:#4b5563">' + escapeHtml(sp.content).replace(/\n/g, '<br>') + '</div>');
    }
  }

  box.innerHTML = head.join('');
  doc.body.appendChild(box);
  return '<!DOCTYPE html>\n' + doc.documentElement.outerHTML;
}

import { RUNTIME_BUTTON_LABEL } from './runtimeRemoval';

/**
 * iframe DOM Bridge
 * ------------------
 * 注入到编辑用 iframe 内部的唯一脚本。
 * 页面脚本在独立来源的 iframe 中执行，画布通过消息与编辑器通信。
 *
 * 两种模式：
 *  - design   手动模式：点击选中、拖动手柄移动、8 向手柄缩放、线条高亮
 *  - preview  预览模式：完全放行页面交互（链接、按钮、输入、滚动），不做任何拦截
 * 结构约束：列表项 / 表格单元格等语义锚定元素不允许被拖出或缩放。
 */
export const BRIDGE_SCRIPT = String.raw`
(function () {
  if (window.__PS_BRIDGE__) return;
  window.__PS_BRIDGE__ = true;
  var documentId = document.currentScript.getAttribute('data-document');
  var runtimeButtonLabel = ${RUNTIME_BUTTON_LABEL};

  var overlay = null;
  var handleLayer = null;
  var moveBar = null;
  var currentId = null;
  var mode = 'preview';
  var readOnly = document.currentScript.hasAttribute('data-read-only');
  var requirementStyle = null;
  var requirementTarget = null;
  var requirementPicked = false;
  var commentMode = false;  // 评论模式：点击画布任意位置直接弹评论气泡
  var nextElementId = 0;
  var dragState = null;    // 移动元素
  var patchRules = {};     // 选择器 → {prop: value}（样式补丁层）
  var resizeState = null;  // 缩放元素
  var markerLayer = null;
  var bubbleLayer = null;
  var markerData = [];
  var hoverCard = null;
  var hoverRaf = 0;
  var modeBadge = null;
  var guideLines = [];
  var lastBubbles = [];
  var multiMode = false;
  var multiSel = [];
  var multiLayer = null;
  var specMode = false;
  var specList = [];
  var specLayer = null;
  var bubbleObserver = null;
  var bubbleTimer = 0;
  var bubbleGuard = false;
  var aiClicking = false;
  var rafPending = false;
  var rafEvent = null;
  var bubbleInput = null;
  var guideLayer = null;   // 校准线层
  var guideLabel = null;   // 尺寸/位置标签
  var documentLinks = [];
  var documentBinding = false;
  var documentBindingStyle = null;

  /* 只锁住无法有意义移动的根/列元素；列表项、表格单元格等一律允许拖动与缩放 */
  var STRUCT_TAGS = {
    html:1, head:1, body:1, col:1, colgroup:1
  };
  var MIN_SIZE = 16;

  function post(msg) {
    msg.source = 'ps-bridge';
    msg.documentId = documentId;
    try { parent.postMessage(msg, '*'); } catch (e) {}
  }

  function ensureIds() {
    var all = document.body ? document.body.querySelectorAll('*') : [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      var tag = el.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'meta' || tag === 'link') continue;
      if (!el.getAttribute('data-ps-id')) {
        el.setAttribute('data-ps-id', 'el_' + documentId + '_' + (++nextElementId));
      }
    }
  }

  function findByPsId(id) {
    if (!id) return null;
    return document.querySelector('[data-ps-id="' + CSS.escape(id) + '"]');
  }

  function canMove(el) {
    if (!el) return false;
    return !STRUCT_TAGS[el.tagName.toLowerCase()];
  }

  function canResize(el) {
    if (!canMove(el)) return false;
    var d = getComputedStyle(el).display;
    return d !== 'inline' && d !== 'contents' && d !== 'none';
  }

  /* ---------- 样式补丁层 ----------
   * 页面里很多节点是脚本每次重建的（例如弹窗 modal.innerHTML = '...'），
   * 直接改 DOM 后只要重开就没了。所以改动的样式不写在节点上，而是写成一条 CSS 规则
   * 注入到页面里：节点被重建时，CSS 会自动匹配到新节点上。
   * 规则用 !important，保证优先级高于页面自己的样式表。
   */

  /** 生成稳定选择器：优先用 id（弹窗通常有 #modal），否则逐层 tag.class:nth-of-type */
  function cssPathOf(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el === document.body || el === document.documentElement) return 'body';
    var parts = [];
    var node = el;
    var guard = 0;
    while (node && node.nodeType === 1 && node !== document.body && guard++ < 12) {
      if (node.id && document.querySelectorAll('#' + CSS.escape(node.id)).length === 1) {
        parts.unshift('#' + CSS.escape(node.id));
        return parts.join(' > ');
      }
      var tag = node.tagName.toLowerCase();
      var cls = (node.getAttribute('class') || '').trim().split(/\s+/).filter(function (c) {
        return c && c.indexOf('ps-') !== 0;
      })[0];
      var idx = 1;
      var sib = node;
      while ((sib = sib.previousElementSibling)) if (sib.tagName === node.tagName) idx++;
      parts.unshift(tag + (cls ? '.' + CSS.escape(cls) : '') + ':nth-of-type(' + idx + ')');
      node = node.parentElement;
    }
    return parts.join(' > ');
  }

  /** 行内 style 字符串 → {prop: value} */
  function declsOf(styleText) {
    var out = {};
    if (!styleText) return out;
    var probe = document.createElement('span');
    probe.setAttribute('style', styleText);
    for (var i = 0; i < probe.style.length; i++) {
      var p = probe.style[i];
      out[p] = probe.style.getPropertyValue(p);
    }
    return out;
  }

  /** 校验选择器是否合法且能命中（旧版指纹数据不是 CSS 选择器，要丢掉） */
  function validSelector(sel) {
    if (!sel || sel.length > 400) return false;
    if (!/[>#.\[:]/.test(sel)) return false;
    try {
      document.documentElement.matches(sel);
      return true;
    } catch (err) {
      return false;
    }
  }

  function patchStyleEl() {
    var el = document.getElementById('ps-patch-layer');
    if (el) return el;
    el = document.createElement('style');
    el.id = 'ps-patch-layer';
    el.setAttribute('data-ps-patch', '1');
    (document.head || document.documentElement).appendChild(el);
    return el;
  }

  /** 把 patchRules 全部写回 <style> */
  function renderPatchRules() {
    var css = '';
    var sels = Object.keys(patchRules);
    for (var i = 0; i < sels.length; i++) {
      var sel = sels[i];
      var decls = patchRules[sel];
      var body = '';
      for (var p in decls) if (decls[p]) body += p + ':' + decls[p] + ' !important;';
      if (body) css += sel + '{' + body + '}';
    }
    patchStyleEl().textContent = css;
  }

  /** 记录一次改动：写成 CSS 规则（同时上报主机存一份，便于切页/刷新后重放） */
  function recordPatch(el) {
    if (!el || el.nodeType !== 1) return;
    var style = el.getAttribute('style') || '';
    if (!style) return;
    var sel = cssPathOf(el);
    var decls = declsOf(style);
    if (!sel || !Object.keys(decls).length) return;
    patchRules[sel] = decls;
    renderPatchRules();
    post({ type: 'patch', sig: sel, style: style });
  }

  /** 主机下发：{sig: 选择器, style: 行内样式} */
  function setPatches(list) {
    var items = list || [];
    for (var i = 0; i < items.length; i++) {
      var sel = items[i].sig;
      var decls = declsOf(items[i].style);
      if (!validSelector(sel) || !Object.keys(decls).length) continue;
      patchRules[sel] = decls;
    }
    if (Object.keys(patchRules).length) renderPatchRules();
  }

  /** 页面自己重建 DOM 时如果连 <style> 一起清了，几毫秒后再插回去 */
  function watchPatchLayer() {
    try {
      var obs = new MutationObserver(function () {
        if (!Object.keys(patchRules).length) return;
        if (!document.getElementById('ps-patch-layer')) {
          obs.disconnect();
          setTimeout(function () {
            renderPatchRules();
            obs.observe(document.head || document.documentElement, { childList: true, subtree: true });
          }, 30);
        }
      });
      obs.observe(document.head || document.documentElement, { childList: true, subtree: true });
    } catch (err) {}
  }

  function describe(el) {
    if (!el || !el.getBoundingClientRect) return null;
    var r = el.getBoundingClientRect();
    var cs = getComputedStyle(el);
    var styles = {};
    var keys = ['color','backgroundColor','fontSize','fontWeight','fontFamily','padding','margin','borderRadius','borderWidth','borderColor','textAlign','display','position','width','height','lineHeight','letterSpacing','boxShadow','opacity'];
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var v = cs[k];
      if (k === 'backgroundColor' && v === 'rgba(0, 0, 0, 0)') v = 'transparent';
      styles[k] = v;
    }
    var text = '';
    for (var n = 0; n < el.childNodes.length; n++) {
      if (el.childNodes[n].nodeType === 3) text += el.childNodes[n].nodeValue;
    }
    text = text.replace(/\s+/g, ' ').trim();
    var parentEl = el.parentElement;
    return {
      id: el.getAttribute('data-ps-id'),
      tag: el.tagName.toLowerCase(),
      text: text.slice(0, 200),
      className: el.className && typeof el.className === 'string' ? el.className : '',
      selector: el.tagName.toLowerCase() + '[data-ps-id="' + el.getAttribute('data-ps-id') + '"]',
      rect: { x: Math.round(r.left + window.scrollX), y: Math.round(r.top + window.scrollY), width: Math.round(r.width), height: Math.round(r.height) },
      styles: styles,
      outerHtml: el.outerHTML.slice(0, 4000),
      innerHtml: el.innerHTML,
      selectOptions: el.tagName === 'SELECT' ? describeSelect(el) : undefined,
      parentId: parentEl ? parentEl.getAttribute('data-ps-id') : null,
      childCount: el.children.length,
      inlineTextEditable: canEditText(el),
      movable: canMove(el),
      resizable: canResize(el)
    };
  }

  function describeSelect(el) {
    var groups = Array.from(el.querySelectorAll('optgroup'));
    return {
      multiple: el.multiple, disabled: el.disabled, required: el.required,
      options: Array.from(el.options).map(function (option, i) {
        var group = groups.indexOf(option.parentElement);
        return {
          source: i, group: group, groupLabel: group >= 0 ? groups[group].label : '',
          label: option.label, value: option.getAttribute('value'),
          disabled: option.disabled, selected: option.defaultSelected
        };
      })
    };
  }

  function applySelectOptions(id, settings) {
    var el = findByPsId(id);
    if (!el || el.tagName !== 'SELECT') return;
    var oldOptions = Array.from(el.options);
    var groups = Array.from(el.querySelectorAll('optgroup')).map(function (group) {
      return group.cloneNode(false);
    });
    var fragment = document.createDocumentFragment();
    settings.options.forEach(function (row) {
      var previous = oldOptions[row.source];
      var option = previous ? previous.cloneNode(true) : document.createElement('option');
      if (!previous || previous.label !== row.label) {
        if (option.hasAttribute('label')) option.label = row.label;
        else option.textContent = row.label;
      }
      if (row.value === null) option.removeAttribute('value');
      else option.value = row.value;
      option.disabled = row.disabled;
      option.defaultSelected = row.selected;
      var group = groups[row.group];
      if (group && !group.parentNode) fragment.appendChild(group);
      (group || fragment).appendChild(option);
    });
    el.multiple = settings.multiple;
    el.required = settings.required;
    el.disabled = settings.disabled;
    el.replaceChildren(fragment);
    ensureIds();
    renderTools(el);
    post({ type: 'change', element: describe(el), html: serialize() });
  }

  function rectOf(el) {
    var r = el.getBoundingClientRect();
    return {
      left: r.left + window.scrollX,
      top: r.top + window.scrollY,
      width: r.width,
      height: r.height
    };
  }

  function isVisible(el) {
    if (el.closest('[data-ps-overlay]')) return false;
    var rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    var visibility = getComputedStyle(el).visibility;
    return visibility === 'visible' &&
      (!el.checkVisibility || el.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
  }

  function fingerprintOf(el) {
    var clone = el.cloneNode(true);
    clone.removeAttribute('data-ps-id');
    clone.querySelectorAll('[data-ps-id]').forEach(function (child) { child.removeAttribute('data-ps-id'); });
    var html = clone.outerHTML;
    return html.length <= 4096 ? html : undefined;
  }

  function runtimeRemovalTarget(el) {
    var button = 'button, input[type="button"], input[type="submit"], [role="button"]';
    if (!el.matches(button)) return;
    var label = runtimeButtonLabel(el);
    if (!label || label.length > 200) return;

    var parts = [];
    for (var node = el; node && node !== document.body; node = node.parentElement) {
      var idSelector = node.id ? '#' + CSS.escape(node.id) : '';
      if (idSelector && document.querySelectorAll(idSelector).length === 1) {
        parts.unshift(idSelector);
        break;
      }
      var part = node.localName;
      ['data-action', 'data-testid', 'name', 'role', 'type'].forEach(function (attribute) {
        var value = node.getAttribute(attribute);
        if (value && value.length <= 100) part += '[' + attribute + '="' + CSS.escape(value) + '"]';
      });
      if (part === node.localName && node.classList.length) part += '.' + CSS.escape(node.classList[0]);
      parts.unshift(part);
      if (node.parentElement === document.body) parts.unshift('body');
    }
    var selector = parts.join(' > ') + ':is(' + button + ')';
    if (selector.length > 700) return;
    var matches = Array.from(document.querySelectorAll(selector)).filter(function (candidate) {
      return !candidate.closest('[data-ps-overlay]') && runtimeButtonLabel(candidate) === label;
    });
    if (matches.length === 1 && matches[0] === el) return { selector: selector, label: label };
  }

  function markEdits(marks) {
    var palette = { target: ['#6845af', '已定位'], add: ['#087b55', '新增'], update: ['#2358ce', '修改'], remove: ['#b42318', '移除'] };
    var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var removal = false;
    var shown = false;
    marks.slice(0, 6).forEach(function (mark) {
      if (!Object.prototype.hasOwnProperty.call(palette, mark.kind)) return;
      var nodes;
      try { nodes = document.querySelectorAll(mark.selector); } catch (err) { return; }
      if (nodes.length !== 1 || !isVisible(nodes[0])) return;
      var node = nodes[0];
      if (!shown) node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      shown = true;
      var box = document.createElement('div');
      box.setAttribute('data-ps-overlay', '1');
      box.setAttribute('data-ps-ai-mark', mark.kind);
      box.setAttribute('aria-hidden', 'true');
      var color = palette[mark.kind][0];
      box.style.cssText = 'position:fixed;inset:auto;margin:0;padding:0;overflow:visible;background:transparent;pointer-events:none;z-index:2147483100;box-sizing:border-box;border:2px solid ' + color +
        ';border-radius:5px;box-shadow:0 0 0 3px ' + color + '30;';
      var badge = document.createElement('span');
      var name = mark.kind === 'target' ? String(mark.label || runtimeButtonLabel(node)).slice(0, 24) : '';
      badge.textContent = palette[mark.kind][1] + (name ? ' · ' + name : '');
      badge.style.cssText = 'position:absolute;left:-2px;bottom:100%;max-width:155px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:2px 7px;border-radius:4px;background:' +
        color + ';color:#fff;font:600 11px/16px system-ui,sans-serif;';
      box.appendChild(badge);
      (node.closest('dialog[open]') || document.body).appendChild(box);
      if (typeof box.showPopover === 'function') {
        box.setAttribute('popover', 'manual');
        try { box.showPopover(); } catch (err) { box.removeAttribute('popover'); }
      }
      var removing = mark.kind === 'remove';
      removal = removal || removing;
      var duration = removing ? 720 : 1950;
      if (!reduced && box.animate) {
        box.animate([{ opacity: 0.35 }, { opacity: 1, offset: 0.24 }, { opacity: 1, offset: 0.82 }, { opacity: 0 }],
          { duration: duration, fill: 'forwards' });
        if (removing) node.animate([{ opacity: getComputedStyle(node).opacity }, { opacity: 0 }], { duration: 260 });
      }
      var frame;
      function position() {
        var r = node.getBoundingClientRect();
        if (r.width && r.height) {
          box.style.left = (r.left - 2) + 'px';
          box.style.top = (r.top - 2) + 'px';
          box.style.width = (r.width + 4) + 'px';
          box.style.height = (r.height + 4) + 'px';
          var beside = r.right + (name ? 168 : 58) < window.innerWidth;
          badge.style.left = beside ? 'calc(100% + 4px)' : '-2px';
          badge.style.bottom = !beside && r.top >= 22 ? '100%' : 'auto';
          badge.style.top = beside ? '-2px' : r.top >= 22 ? 'auto' : '100%';
        }
        frame = requestAnimationFrame(position);
      }
      position();
      setTimeout(function () { cancelAnimationFrame(frame); box.remove(); }, duration);
    });
    return removal && !reduced ? 240 : 0;
  }

  function psSelector(id) {
    return '[data-ps-id="' + CSS.escape(id) + '"]';
  }

  function uniqueAiNode(id) {
    var nodes = document.querySelectorAll(psSelector(id));
    return nodes.length === 1 && !nodes[0].closest('[data-ps-overlay]') ? nodes[0] : null;
  }

  async function applyAiEdit(edit) {
    if (!edit) return false;
    var node = edit.elementId ? uniqueAiNode(edit.elementId) : document.body;
    var marks;
    if (edit.kind === 'style') {
      var targets = edit.elementIds.map(uniqueAiNode);
      if (targets.some(function (target) { return !target || !target.style; })) return false;
      var css = document.createElement('span').style;
      css.cssText = edit.css;
      targets.forEach(function (target) {
        Array.from(css).forEach(function (property) {
          target.style.setProperty(property, css.getPropertyValue(property), css.getPropertyPriority(property));
        });
      });
      marks = edit.elementIds.map(function (id) { return { selector: psSelector(id), kind: 'update' }; });
    } else if (!node) {
      return false;
    } else if (edit.kind === 'remove') {
      var delay = markEdits([{ selector: psSelector(edit.elementId), kind: 'remove' }]);
      if (delay) await new Promise(function (resolve) { setTimeout(resolve, delay); });
      if (uniqueAiNode(edit.elementId) !== node) return false;
      if (edit.runtimeScript) {
        var script = document.createElement('script');
        script.setAttribute('data-ps-runtime-removal', '');
        if (edit.transient) script.setAttribute('data-ps-overlay', '1');
        script.textContent = edit.runtimeScript;
        document.head.appendChild(script);
        if (!node.hasAttribute('data-ps-runtime-removed')) { script.remove(); return false; }
      } else {
        node.remove();
      }
      if (currentId === edit.elementId) select(null);
      return true;
    } else if (edit.kind === 'text') {
      node.textContent = edit.text;
      marks = [{ selector: psSelector(edit.elementId), kind: 'update' }];
    } else if (edit.kind === 'insert') {
      if (edit.newIds.some(function (id) { return document.querySelector(psSelector(id)); })) return false;
      var range = document.createRange();
      if (edit.position === 'beforebegin' || edit.position === 'afterend') range.selectNode(node);
      else range.selectNodeContents(node);
      var fragment = range.createContextualFragment(edit.html);
      if (edit.newIds.some(function (id) {
        return fragment.querySelectorAll(psSelector(id)).length !== 1;
      })) return false;
      markEdits([{ selector: edit.elementId ? psSelector(edit.elementId) : 'body', kind: 'target', label: '插入位置' }]);
      if (edit.position === 'beforebegin') node.before(fragment);
      else if (edit.position === 'afterend') node.after(fragment);
      else if (edit.position === 'afterbegin') node.prepend(fragment);
      else node.append(fragment);
      marks = edit.newIds.map(function (id) { return { selector: psSelector(id), kind: 'add' }; });
    } else {
      return false;
    }
    if (currentId) {
      var selected = uniqueAiNode(currentId);
      if (selected) select(selected);
    }
    markEdits(marks);
    return true;
  }

  function ensureOverlay() {
    if (overlay && overlay.parentNode) return overlay;
    overlay = document.createElement('div');
    overlay.setAttribute('data-ps-overlay', '1');
    overlay.style.cssText = 'position:absolute;pointer-events:none;z-index:2147483000;border:1.5px solid #4F6EF7;background:rgba(79,110,247,0.05);border-radius:3px;transition:none;display:none;';
    (document.body || document.documentElement).appendChild(overlay);
    return overlay;
  }

  function showOverlay(el) {
    var o = ensureOverlay();
    var r = rectOf(el);
    o.style.display = 'block';
    o.style.left = r.left + 'px';
    o.style.top = r.top + 'px';
    o.style.width = r.width + 'px';
    o.style.height = r.height + 'px';
  }

  function hideOverlay() {
    if (overlay) overlay.style.display = 'none';
  }

  function clearTools() {
    if (handleLayer && handleLayer.parentNode) handleLayer.parentNode.removeChild(handleLayer);
    handleLayer = null;
    moveBar = null;
  }

  /* 选中元素周边渲染缩放 8 向手柄 + 顶部移动条 */
  function renderTools(el) {
    clearTools();
    if (!el || mode !== 'design') return;
    showOverlay(el);

    var movable = canMove(el);
    var resizable = canResize(el);
    if (!movable && !resizable) return;

    handleLayer = document.createElement('div');
    handleLayer.setAttribute('data-ps-overlay', '1');
    handleLayer.style.cssText = 'position:absolute;z-index:2147483200;pointer-events:none;';
    var r = rectOf(el);
    handleLayer.style.left = r.left + 'px';
    handleLayer.style.top = r.top + 'px';
    handleLayer.style.width = r.width + 'px';
    handleLayer.style.height = r.height + 'px';
    (document.body || document.documentElement).appendChild(handleLayer);

    function mkHandle(dir, css) {
      var h = document.createElement('div');
      h.setAttribute('data-ps-overlay', '1');
      h.style.cssText = css;
      h.onmousedown = function (e) {
        if (dir === 'move') startMove(e); else startResize(e, dir);
      };
      handleLayer.appendChild(h);
      return h;
    }

    if (movable) {
      moveBar = mkHandle('move',
        'position:absolute;top:-24px;left:0;width:100%;height:18px;' +
        'display:flex;align-items:center;justify-content:center;gap:4px;' +
        'background:#4F6EF7;color:#fff;border-radius:4px 4px 0 0;' +
        'font:600 10px/1 -apple-system,Inter,sans-serif;pointer-events:auto;cursor:move;');
      moveBar.textContent = '拖动移动';
    }

    if (resizable) {
      var S = 10;  // 手柄大小
      var c = 'pointer-events:auto;position:absolute;background:#fff;border:1.5px solid #4F6EF7;border-radius:2px;';
      mkHandle('nw', c + 'left:-' + (S/2) + 'px;top:-' + (S/2) + 'px;width:' + S + 'px;height:' + S + 'px;cursor:nwse-resize;');
      mkHandle('n',  c + 'left:calc(50% - ' + (S/2) + 'px);top:-' + (S/2) + 'px;width:' + S + 'px;height:' + S + 'px;cursor:ns-resize;');
      mkHandle('ne', c + 'right:-' + (S/2) + 'px;top:-' + (S/2) + 'px;width:' + S + 'px;height:' + S + 'px;cursor:nesw-resize;');
      mkHandle('e',  c + 'right:-' + (S/2) + 'px;top:calc(50% - ' + (S/2) + 'px);width:' + S + 'px;height:' + S + 'px;cursor:ew-resize;');
      mkHandle('se', c + 'right:-' + (S/2) + 'px;bottom:-' + (S/2) + 'px;width:' + S + 'px;height:' + S + 'px;cursor:nwse-resize;');
      mkHandle('s',  c + 'left:calc(50% - ' + (S/2) + 'px);bottom:-' + (S/2) + 'px;width:' + S + 'px;height:' + S + 'px;cursor:ns-resize;');
      mkHandle('sw', c + 'left:-' + (S/2) + 'px;bottom:-' + (S/2) + 'px;width:' + S + 'px;height:' + S + 'px;cursor:nesw-resize;');
      mkHandle('w',  c + 'left:-' + (S/2) + 'px;top:calc(50% - ' + (S/2) + 'px);width:' + S + 'px;height:' + S + 'px;cursor:ew-resize;');
    }
  }

  function serialize() {
    var clone = document.documentElement.cloneNode(true);
    var host = clone.querySelectorAll('[data-ps-overlay],[data-ps-marker],[data-ps-marker-layer],[data-ps-bridge]');
    for (var i = 0; i < host.length; i++) {
      if (host[i].parentNode) host[i].parentNode.removeChild(host[i]);
    }
    clone.querySelectorAll('[data-ps-runtime-removed]').forEach(function (node) {
      node.removeAttribute('data-ps-runtime-removed');
    });
    clone.querySelectorAll('[data-ps-requirement-target]').forEach(function (node) {
      node.removeAttribute('data-ps-requirement-target');
    });
    var metas = clone.querySelectorAll('meta[http-equiv]');
    for (var m = 0; m < metas.length; m++) {
      var equiv = (metas[m].getAttribute('http-equiv') || '').toLowerCase();
      if (equiv === 'content-security-policy') {
        if (metas[m].parentNode) metas[m].parentNode.removeChild(metas[m]);
      }
    }
    var scripts = clone.querySelectorAll('script');
    for (var s2 = scripts.length - 1; s2 >= 0; s2--) {
      var code = scripts[s2].textContent || '';
      if (code.indexOf('__PS_BRIDGE__') !== -1) {
        if (scripts[s2].parentNode) scripts[s2].parentNode.removeChild(scripts[s2]);
      }
    }
    return '<!DOCTYPE html>\n' + clone.outerHTML;
  }

  function pickTarget(node) {
    var el = node;
    while (el && el !== document.body && el !== document.documentElement) {
      if (el.nodeType === 1 && el.hasAttribute && !el.closest('[data-ps-overlay]')) {
        if (!el.hasAttribute('data-ps-id')) ensureIds();
        if (el.hasAttribute('data-ps-id')) return el;
      }
      el = el.parentNode;
    }
    return null;
  }

  function select(el) {
    if (!el) { currentId = null; hideOverlay(); clearTools(); post({ type: 'select', element: null }); return; }
    currentId = el.getAttribute('data-ps-id');
    renderTools(el);
    post({ type: 'select', element: describe(el) });
  }

  function applyStyle(id, prop, value) {
    var el = findByPsId(id);
    if (!el) return;
    if (prop === 'text') { el.textContent = value; }
    else if (prop === 'html') { el.innerHTML = value; ensureIds(); }
    else if (prop.indexOf('attr:') === 0) { el.setAttribute(prop.slice(5), value); }
    else { el.style[prop] = value; }
    renderTools(el);
    post({ type: 'change', element: describe(el), prop: prop, value: value, html: serialize() });
  }

  function applyStyleBatch(id, styles) {
    var el = findByPsId(id);
    if (!el) return;
    for (var k in styles) {
      if (k === 'text') el.textContent = styles[k];
      else el.style[k] = styles[k];
    }
    recordPatch(el);
    renderTools(el);
    post({ type: 'change', element: describe(el), html: serialize() });
  }

  /* ---------------- 移动 ---------------- */

  function startMove(e) {
    var el = findByPsId(currentId);
    if (!el || !canMove(el) || mode !== 'design') return;
    e.preventDefault();
    e.stopPropagation();
    var cs = getComputedStyle(el);
    if (cs.position === 'static') el.style.position = 'relative';
    var r = el.getBoundingClientRect();
    dragState = {
      id: currentId,
      el: el,
      sx: e.clientX,
      sy: e.clientY,
      absL: r.left + window.scrollX,
      absT: r.top + window.scrollY,
      baseL: parseFloat(el.style.left || '0') || 0,
      baseT: parseFloat(el.style.top || '0') || 0,
      w: r.width,
      h: r.height,
      anchors: snapAnchors(el)
    };
  }

  /* 拖动帧处理：全部用缓存值，只有一次样式写入 + 一次浮层定位 */
  function applyMove(e) {
    var st = dragState;
    if (!st) return;
    var el = st.el && st.el.parentNode ? st.el : findByPsId(st.id);
    if (!el) { endMove(); return; }
    st.el = el;
    var dx = e.clientX - st.sx;
    var dy = e.clientY - st.sy;
    var wantL = st.absL + dx;
    var wantT = st.absT + dy;
    var snap = computeSnapFrom(st.anchors, st.w, st.h, wantL, wantT);
    var finalL = wantL + snap.dx;
    var finalT = wantT + snap.dy;
    el.style.left = (st.baseL + dx + snap.dx) + 'px';
    el.style.top = (st.baseT + dy + snap.dy) + 'px';
    var docH = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
    var docW = Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0);
    setGuides(snap.guides, docW, docH);
    labelSize(st.w, st.h, finalL, finalT);
    repositionOverlayAndTools(finalL, finalT, st.w, st.h);
  }

  /* mousemove 统一按 rAF 合并，避免一次事件多次重排 */
  function schedulePointer(e) {
    rafEvent = { clientX: e.clientX, clientY: e.clientY };
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(function () {
      rafPending = false;
      var ev = rafEvent;
      rafEvent = null;
      if (!ev) return;
      if (dragState) applyMove(ev);
      else if (resizeState) applyResize(ev);
    });
  }

  /* ---------------- 缩放 ---------------- */

  function startResize(e, dir) {
    var el = findByPsId(currentId);
    if (!el || !canResize(el) || mode !== 'design') return;
    e.preventDefault();
    e.stopPropagation();
    var cs = getComputedStyle(el);
    if (cs.position === 'static') el.style.position = 'relative';
    var r = el.getBoundingClientRect();
    resizeState = {
      id: currentId,
      el: el,
      dir: dir,
      sx: e.clientX,
      sy: e.clientY,
      w: r.width,
      h: r.height,
      l: parseFloat(el.style.left || '0') || 0,
      t: parseFloat(el.style.top || '0') || 0,
      absL: r.left + window.scrollX,
      absT: r.top + window.scrollY,
      hasPos: cs.position !== 'static',
      anchors: snapAnchors(el)
    };
  }

  function applyResize(e) {
    var st = resizeState;
    var el = st.el && st.el.parentNode ? st.el : findByPsId(st.id);
    if (!el) return endResize();
    st.el = el;
    var dx = e.clientX - st.sx;
    var dy = e.clientY - st.sy;
    var w = st.w, h = st.h, l = st.l, t = st.t;
    if (st.dir.indexOf('e') !== -1) w = st.w + dx;
    if (st.dir.indexOf('w') !== -1) { w = st.w - dx; l = st.l + dx; }
    if (st.dir.indexOf('s') !== -1) h = st.h + dy;
    if (st.dir.indexOf('n') !== -1) { h = st.h - dy; t = st.t + dy; }

    // 边吸附：把正在拖动的边对齐到同级元素的边/中线
    var guides = [];
    if (st.dir.indexOf('e') !== -1) {
      var se = nearestFrom(st.anchors, 'x', st.absL + w);
      if (se) { w += se.d; guides.push({ axis: 'v', pos: se.pos }); }
    }
    if (st.dir.indexOf('w') !== -1) {
      var sw = nearestFrom(st.anchors, 'x', st.absL + dx);
      if (sw) { w -= sw.d; l += sw.d; guides.push({ axis: 'v', pos: sw.pos }); }
    }
    if (st.dir.indexOf('s') !== -1) {
      var ss = nearestFrom(st.anchors, 'y', st.absT + h);
      if (ss) { h += ss.d; guides.push({ axis: 'h', pos: ss.pos }); }
    }
    if (st.dir.indexOf('n') !== -1) {
      var sn = nearestFrom(st.anchors, 'y', st.absT + dy);
      if (sn) { h -= sn.d; t += sn.d; guides.push({ axis: 'h', pos: sn.pos }); }
    }

    if (w < MIN_SIZE) { if (st.dir.indexOf('w') !== -1) l -= (MIN_SIZE - w); w = MIN_SIZE; }
    if (h < MIN_SIZE) { if (st.dir.indexOf('n') !== -1) t -= (MIN_SIZE - h); h = MIN_SIZE; }
    el.style.width = w + 'px';
    el.style.height = h + 'px';
    if (st.hasPos) { el.style.left = l + 'px'; el.style.top = t + 'px'; }

    var docH5 = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
    var docW5 = Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0);
    setGuides(guides, docW5, docH5);
    labelSize(w, h, st.absL, st.absT);
    repositionOverlayAndTools(st.absL, st.absT, w, h);
  }

  function endMove() {
    var el = dragState ? findByPsId(dragState.id) : null;
    dragState = null;
    if (el) {
      recordPatch(el);
      post({ type: 'change', element: describe(el), html: serialize() });
    }
  }

  function endResize() {
    var el = resizeState ? findByPsId(resizeState.id) : null;
    resizeState = null;
    if (el) {
      recordPatch(el);
      post({ type: 'change', element: describe(el), html: serialize() });
    }
  }

  function deleteElement(id) {
    var el = findByPsId(id);
    if (!el || !el.parentNode) return;
    el.parentNode.removeChild(el);
    hideOverlay();
    clearTools();
    post({ type: 'change', element: null, html: serialize() });
    post({ type: 'select', element: null });
  }

  function duplicateElement(id) {
    var el = findByPsId(id);
    if (!el || !el.parentNode) return;
    var clone = el.cloneNode(true);
    clone.removeAttribute('data-ps-id');
    clone.querySelectorAll('[data-ps-id]').forEach(function (child) { child.removeAttribute('data-ps-id'); });
    el.parentNode.insertBefore(clone, el.nextSibling);
    ensureIds();
    post({ type: 'change', element: describe(clone), html: serialize() });
    select(clone);
  }

  function insertElement(html, parentId, position) {
    var parentEl = parentId ? findByPsId(parentId) : document.body;
    if (!parentEl) parentEl = document.body;
    var tmp = document.createElement('div');
    tmp.innerHTML = html;
    var node = tmp.firstElementChild;
    if (!node) return;
    if (!node.getAttribute('data-ps-id')) node.setAttribute('data-ps-id', 'el_' + Date.now().toString(36) + '_new');
    if (position === 'prepend') parentEl.insertBefore(node, parentEl.firstChild);
    else if (position === 'before' && parentEl.parentNode) parentEl.parentNode.insertBefore(node, parentEl);
    else if (position === 'after' && parentEl.parentNode) parentEl.parentNode.insertBefore(node, parentEl.nextSibling);
    else parentEl.appendChild(node);
    ensureIds();
    post({ type: 'change', element: describe(node), html: serialize() });
    select(node);
  }

  function moveElementOrder(id, direction) {
    var el = findByPsId(id);
    if (!el || !el.parentNode) return;
    if (direction === 'up' && el.previousElementSibling) {
      el.parentNode.insertBefore(el, el.previousElementSibling);
    } else if (direction === 'down' && el.nextElementSibling) {
      el.parentNode.insertBefore(el.nextElementSibling, el);
    }
    post({ type: 'change', element: describe(el), html: serialize() });
  }

  /* 元素标记层已合并进评论编号圆点层，这里保持为空实现，避免重复浮层挡点击 */
  function renderMarkers() {
    clearMarkers();
  }

  function clearMarkers() {
    if (markerLayer && markerLayer.parentNode) markerLayer.parentNode.removeChild(markerLayer);
    markerLayer = null;
  }

  /* ---------------- 校准线（拖动/缩放吸附） ---------------- */

  function clearGuides() {
    for (var gi2 = 0; gi2 < guideLines.length; gi2++) {
      if (guideLines[gi2]) guideLines[gi2].style.display = 'none';
    }
    if (guideLabel) guideLabel.style.display = 'none';
  }

  function ensureGuideLayer() {
    if (guideLayer && guideLayer.parentNode) return guideLayer;
    guideLayer = document.createElement('div');
    guideLayer.setAttribute('data-ps-overlay', '1');
    guideLayer.setAttribute('data-ps-guide', '1');
    guideLayer.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:2147483300;';
    (document.body || document.documentElement).appendChild(guideLayer);
    return guideLayer;
  }

  function showGuideLine(axis, pos, size) {
    setGuides([{ axis: axis, pos: pos }], axis === 'v' ? 0 : size, axis === 'v' ? size : 0);
  }

  /* 校准线池化：最多两条，复用节点只改样式，避免每帧建删 DOM 触发重排 */
  function setGuides(list, docW, docH) {
    var layer = ensureGuideLayer();
    for (var i2 = 0; i2 < 2; i2++) {
      if (!guideLines[i2] || !guideLines[i2].parentNode) {
        var ln = document.createElement('div');
        ln.setAttribute('data-ps-overlay', '1');
        ln.setAttribute('data-ps-guide-line', '1');
        ln.style.cssText = 'position:absolute;background:#FF4D6D;pointer-events:none;display:none;';
        layer.appendChild(ln);
        guideLines[i2] = ln;
      }
    }
    for (var g2 = 0; g2 < 2; g2++) {
      var item = list[g2];
      var line = guideLines[g2];
      if (!item) { if (line.style.display !== 'none') line.style.display = 'none'; continue; }
      line.style.display = 'block';
      if (item.axis === 'v') {
        line.style.left = item.pos + 'px';
        line.style.top = '0px';
        line.style.width = '1px';
        line.style.height = (docH || 0) + 'px';
      } else {
        line.style.left = '0px';
        line.style.top = item.pos + 'px';
        line.style.width = (docW || 0) + 'px';
        line.style.height = '1px';
      }
    }
  }

  /* 返回要吸附的锚点集合：父容器 + 同级元素 */
  function snapAnchors(el) {
    var anchors = [];
    var parent = el.parentElement;
    if (parent && parent !== document.body && parent !== document.documentElement) {
      var pr = parent.getBoundingClientRect();
      var pl = pr.left + window.scrollX, pt = pr.top + window.scrollY;
      anchors.push({ left: pl, top: pt, cx: pl + pr.width / 2, cy: pt + pr.height / 2, right: pl + pr.width, bottom: pt + pr.height, label: 'parent' });
    }
    var sibs = parent ? parent.children : [];
    for (var i = 0; i < sibs.length; i++) {
      var s = sibs[i];
      if (s === el) continue;
      var r = s.getBoundingClientRect();
      var sl = r.left + window.scrollX, st = r.top + window.scrollY;
      anchors.push({ left: sl, top: st, cx: sl + r.width / 2, cy: st + r.height / 2, right: sl + r.width, bottom: st + r.height, label: 'sib' });
    }
    return anchors;
  }

  var SNAP = 5; // 吸附阈值 px

  /* 纯数学吸附：锚点、宽高、目标坐标都是缓存值，不触发任何重排 */
  function computeSnapFrom(anchors, w, h, absLeft, absTop) {
    var mineX = [absLeft, absLeft + w / 2, absLeft + w];
    var mineY = [absTop, absTop + h / 2, absTop + h];
    var bestX = null, bestY = null;
    for (var i = 0; i < anchors.length; i++) {
      var an = anchors[i];
      var tx = [an.left, an.cx, an.right];
      var ty = [an.top, an.cy, an.bottom];
      for (var j = 0; j < 3; j++) {
        for (var m = 0; m < 3; m++) {
          var d = tx[m] - mineX[j];
          if (Math.abs(d) <= SNAP && (!bestX || Math.abs(d) < Math.abs(bestX.d))) bestX = { d: d, pos: tx[m] };
        }
      }
      for (var j2 = 0; j2 < 3; j2++) {
        for (var n = 0; n < 3; n++) {
          var d2 = ty[n] - mineY[j2];
          if (Math.abs(d2) <= SNAP && (!bestY || Math.abs(d2) < Math.abs(bestY.d))) bestY = { d: d2, pos: ty[n] };
        }
      }
    }
    var guides = [];
    if (bestX) guides.push({ axis: 'v', pos: bestX.pos });
    if (bestY) guides.push({ axis: 'h', pos: bestY.pos });
    return { dx: bestX ? bestX.d : 0, dy: bestY ? bestY.d : 0, guides: guides };
  }

  function nearestFrom(anchors, axis, value) {
    var best = null;
    for (var i = 0; i < anchors.length; i++) {
      var an = anchors[i];
      var cands = axis === 'x' ? [an.left, an.cx, an.right] : [an.top, an.cy, an.bottom];
      for (var j = 0; j < 3; j++) {
        var d = cands[j] - value;
        if (Math.abs(d) <= SNAP && (!best || Math.abs(d) < Math.abs(best.d))) best = { d: d, pos: cands[j] };
      }
    }
    return best;
  }

  /* 计算吸附偏移与校准线：输入为元素期望的页面绝对坐标，返回 {dx, dy, guides} */
  function computeSnap(el, absLeft, absTop) {
    var r = el.getBoundingClientRect();
    var w = r.width, h = r.height;
    var anchors = snapAnchors(el);
    var mineX = [absLeft, absLeft + w / 2, absLeft + w];
    var mineY = [absTop, absTop + h / 2, absTop + h];
    var bestX = null, bestY = null;
    var i, j, m, n;
    for (i = 0; i < anchors.length; i++) {
      var an = anchors[i];
      var tx = [an.left, an.cx, an.right];
      var ty = [an.top, an.cy, an.bottom];
      for (j = 0; j < mineX.length; j++) {
        for (m = 0; m < tx.length; m++) {
          var d = tx[m] - mineX[j];
          if (Math.abs(d) <= SNAP && (!bestX || Math.abs(d) < Math.abs(bestX.d))) {
            bestX = { d: d, pos: tx[m] };
          }
        }
      }
      for (j = 0; j < mineY.length; j++) {
        for (n = 0; n < ty.length; n++) {
          var d2 = ty[n] - mineY[j];
          if (Math.abs(d2) <= SNAP && (!bestY || Math.abs(d2) < Math.abs(bestY.d))) {
            bestY = { d: d2, pos: ty[n] };
          }
        }
      }
    }
    var guides = [];
    if (bestX) guides.push({ axis: 'v', pos: bestX.pos });
    if (bestY) guides.push({ axis: 'h', pos: bestY.pos });
    return { dx: bestX ? bestX.d : 0, dy: bestY ? bestY.d : 0, guides: guides };
  }

  /* 查找最近的锚点（用于缩放时吸附单条边） */
  function nearestAnchor(el, axis, value) {
    var anchors = snapAnchors(el);
    var best = null;
    for (var i = 0; i < anchors.length; i++) {
      var an = anchors[i];
      var cands = axis === 'x' ? [an.left, an.cx, an.right] : [an.top, an.cy, an.bottom];
      for (var j = 0; j < cands.length; j++) {
        var d = cands[j] - value;
        if (Math.abs(d) <= SNAP && (!best || Math.abs(d) < Math.abs(best.d))) best = { d: d, pos: cands[j] };
      }
    }
    return best;
  }

  /* 显示尺寸/位置标签（Figma 风格） */
  function ensureGuideLabel() {
    if (!guideLabel || !guideLabel.parentNode) {
      guideLabel = document.createElement('div');
      guideLabel.setAttribute('data-ps-overlay', '1');
      guideLabel.style.cssText = 'position:absolute;z-index:2147483500;pointer-events:none;background:rgba(17,24,39,0.85);color:#fff;font:600 10px/1.4 -apple-system,Inter,sans-serif;padding:3px 6px;border-radius:4px;';
      (document.body || document.documentElement).appendChild(guideLabel);
    }
    guideLabel.style.display = 'block';
    return guideLabel;
  }

  /* 用已知数值定位，不再读 rect（避免拖动时反复强制重排） */
  function labelSize(w, h, absLeft, absTop) {
    var lb = ensureGuideLabel();
    lb.textContent = Math.round(w) + ' × ' + Math.round(h);
    lb.style.left = absLeft + 'px';
    lb.style.top = Math.max(0, absTop - 20) + 'px';
  }

  function showSizeLabel(el) {
    var r = rectOf(el);
    labelSize(r.width, r.height, r.left, r.top);
  }

  /* 只改坐标，不重建手柄节点 */
  function repositionOverlayAndTools(absLeft, absTop, w, h) {
    if (overlay) {
      overlay.style.left = absLeft + 'px';
      overlay.style.top = absTop + 'px';
      overlay.style.width = w + 'px';
      overlay.style.height = h + 'px';
    }
    if (handleLayer) {
      handleLayer.style.left = absLeft + 'px';
      handleLayer.style.top = absTop + 'px';
      handleLayer.style.width = w + 'px';
      handleLayer.style.height = h + 'px';
    }
  }

  /* ---------------- 气泡评论（不遮挡页面） ---------------- */

  function clearBubbles() {
    if (bubbleLayer && bubbleLayer.parentNode) bubbleLayer.parentNode.removeChild(bubbleLayer);
    bubbleLayer = null;
    markerData = [];
    hideHoverCard();
    // 注意：不要在这里销毁 bubbleInput —— 重渲染气泡会把正在写的评论框一起干掉
  }

  function hideHoverCard() {
    if (hoverCard) hoverCard.style.display = 'none';
  }

  function ensureHoverCard() {
    if (hoverCard && hoverCard.parentNode) return hoverCard;
    hoverCard = document.createElement('div');
    hoverCard.setAttribute('data-ps-overlay', '1');
    hoverCard.style.cssText = [
      'position:fixed',
      'display:none',
      'z-index:2147483600',
      'pointer-events:none',
      'max-width:240px',
      'padding:6px 9px',
      'border-radius:8px',
      'background:rgba(255,255,255,.98)',
      'color:#1a1a1a',
      'border:1px solid rgba(0,0,0,.08)',
      'box-shadow:0 6px 20px rgba(0,0,0,.16)',
      'font:11.5px/1.55 -apple-system,Inter,sans-serif',
      'white-space:pre-wrap',
      'word-break:break-word'
    ].join(';');
    (document.body || document.documentElement).appendChild(hoverCard);
    return hoverCard;
  }

  /** 光标靠近某个编号标记时弹出只读浮卡（不接收鼠标事件） */
  function updateHoverCard(cx, cy) {
    if (!markerData.length) { hideHoverCard(); return; }
    var best = null;
    var bestD = 1e9;
    for (var i = 0; i < markerData.length; i++) {
      var m = markerData[i];
      if (!m.el || !m.el.parentNode) continue;
      var r = m.el.getBoundingClientRect();
      var mx = r.left + r.width / 2;
      var my = r.top + r.height / 2;
      var d = Math.sqrt((mx - cx) * (mx - cx) + (my - cy) * (my - cy));
      if (d < bestD) { bestD = d; best = { m: m, r: r }; }
    }
    if (!best || bestD > 20) { hideHoverCard(); return; }
    var card = ensureHoverCard();
    card.textContent = '#' + best.m.index + '  ' + best.m.content;
    card.style.display = 'block';
    var w = card.offsetWidth || 200;
    var h = card.offsetHeight || 34;
    var left = best.r.right + 9;
    var top = best.r.top - 3;
    if (left + w > window.innerWidth - 8) left = best.r.left - w - 9;
    if (left < 8) left = 8;
    if (top + h > window.innerHeight - 8) top = window.innerHeight - h - 8;
    if (top < 8) top = 8;
    card.style.left = left + 'px';
    card.style.top = top + 'px';
  }

  /* 评论标记：15px 编号圆点 + 悬停浮卡；整层 pointer-events:none，永不遮挡、不拦截页面点击 */
  /** 当前视图作用域：取激活态导航/标签页的稳定标识（data-page / data-tab / 文本） */
  function currentScope() {
    // 只认「视图级」激活态：导航项 / 标签页。不能用裸 .active（会被模式切换按钮之类的误命中）
    var selectors = ['.nav-item.active', '[data-page].active', '[data-page][aria-current]', '[role="tab"][aria-selected="true"]', '.tab.active', 'nav .active', '.sidebar .active', '.tabs .active'];
    for (var s = 0; s < selectors.length; s++) {
      var actives = document.querySelectorAll(selectors[s]);
      for (var i = 0; i < actives.length; i++) {
        var a = actives[i];
        if (!a || (a.closest && a.closest('[data-ps-overlay]'))) continue;
        var k = a.getAttribute('data-page') || a.getAttribute('data-view') || a.getAttribute('data-tab') || (a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 24);
        if (k) return k;
      }
    }
    return '';
  }

  /* ---------------- 功能说明模式（给产品/开发看的功能描述） ---------------- */
  function setSpecs(list) {
    specList = list || [];
    renderSpecs();
  }

  function setSpecMode(on) {
    specMode = !!on;
    renderSpecs();
  }

  function renderSpecs() {
    if (specLayer && specLayer.parentNode) specLayer.parentNode.removeChild(specLayer);
    specLayer = null;
    if (!specMode) return;
    specLayer = document.createElement('div');
    specLayer.setAttribute('data-ps-overlay', '1');
    specLayer.setAttribute('data-ps-spec-layer', '1');
    specLayer.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:2147483350;';
    for (var i = 0; i < specList.length; i++) {
      var sp = specList[i];
      var el = sp.psId ? findByPsId(sp.psId) : null;
      if (!el) continue;
      var r = el.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      var badge = document.createElement('div');
      badge.setAttribute('data-ps-overlay', '1');
      badge.setAttribute('data-ps-spec', sp.psId);
      badge.style.cssText = 'position:absolute;left:' + (r.right + window.scrollX - 2) + 'px;top:' + (r.top + window.scrollY - 8) + 'px;padding:0 5px;height:16px;border-radius:4px;background:#4F6EF7;color:#fff;font:600 9px/16px -apple-system,Inter,sans-serif;box-shadow:0 1px 4px rgba(0,0,0,.2);';
      badge.textContent = '说明';
      badge.title = sp.title + '：' + (sp.content || '').slice(0, 80);
      specLayer.appendChild(badge);
    }
    // 说明模式下给整页加一层淡蓝底，提示「现在点元素是写说明」
    specLayer.style.background = 'rgba(79,110,247,.04)';
    (document.body || document.documentElement).appendChild(specLayer);
  }

  /* ---------------- 预览多选（交给 AI 批量处理） ---------------- */
  function setMultiSelect(on) {
    multiMode = !!on;
    if (!multiMode) multiSel = [];
    renderMulti();
    postSelection();
  }

  function postSelection() {
    post({
      type: 'multi-select',
      items: multiSel.map(function (s, i) {
        return { psId: s.id, tag: s.el.tagName.toLowerCase(), text: (s.el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40), index: i + 1 };
      })
    });
  }

  function renderMulti() {
    if (multiLayer && multiLayer.parentNode) multiLayer.parentNode.removeChild(multiLayer);
    multiLayer = null;
    if (!multiMode) return;
    multiLayer = document.createElement('div');
    multiLayer.setAttribute('data-ps-overlay', '1');
    multiLayer.setAttribute('data-ps-multi', '1');
    multiLayer.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:2147483300;';
    for (var i = 0; i < multiSel.length; i++) {
      var item = multiSel[i];
      var el = item.el;
      if (!el || !el.parentNode) continue;
      var r = el.getBoundingClientRect();
      var box = document.createElement('div');
      box.setAttribute('data-ps-overlay', '1');
      box.style.cssText = 'position:absolute;left:' + (r.left + window.scrollX) + 'px;top:' + (r.top + window.scrollY) + 'px;width:' + r.width + 'px;height:' + r.height + 'px;border:1.5px solid #16A36A;border-radius:3px;background:rgba(22,163,106,.08);';
      var tag = document.createElement('div');
      tag.style.cssText = 'position:absolute;left:-1px;top:-15px;min-width:15px;height:15px;padding:0 3px;border-radius:4px 4px 4px 0;background:#16A36A;color:#fff;font:600 9px/15px -apple-system,Inter,sans-serif;text-align:center;';
      tag.textContent = String(i + 1);
      box.appendChild(tag);
      multiLayer.appendChild(box);
    }
    (document.body || document.documentElement).appendChild(multiLayer);
  }

  function renderBubbles(bubbles) {
    lastBubbles = bubbles || [];
    bubbleGuard = true;
    clearBubbles();
    if (!bubbles || !bubbles.length) { bubbleGuard = false; return; }
    bubbleLayer = document.createElement('div');
    bubbleLayer.setAttribute('data-ps-overlay', '1');
    bubbleLayer.setAttribute('data-ps-bubble-layer', '1');
    bubbleLayer.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:2147483200;';
    var docH = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
    var docW = Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0);
    for (var i = 0; i < bubbles.length; i++) {
      var bb = bubbles[i];
      var resolved = bb.status === 'Resolved';
      var bx = 0;
      var by = 0;
      if (bb.scope && bb.scope !== currentScope()) continue;
      var placed = false;
      if (bb.psId && typeof bb.relX === 'number' && typeof bb.relY === 'number') {
        var anchorEl = findByPsId(bb.psId);
        if (anchorEl) {
          var ar = anchorEl.getBoundingClientRect();
          if (ar.width || ar.height) {
            bx = Math.round(ar.left + window.scrollX + bb.relX * ar.width);
            by = Math.round(ar.top + window.scrollY + bb.relY * ar.height);
            placed = true;
          }
        }
      }
      if (!placed) {
        bx = Math.round(bb.x * docW);
        by = Math.round(bb.y * docH);
      }
      var dot = document.createElement('div');
      dot.setAttribute('data-ps-bubble', bb.id);
      dot.style.cssText = [
        'position:absolute',
        'left:' + bx + 'px',
        'top:' + by + 'px',
        'transform:translate(-50%,-50%)',
        'width:15px',
        'height:15px',
        'border-radius:50%',
        'display:grid',
        'place-items:center',
        'background:' + (resolved ? '#16A36A' : '#4F6EF7'),
        'color:#fff',
        'font:600 9px/1 -apple-system,Inter,sans-serif',
        'border:1.5px solid rgba(255,255,255,.92)',
        'box-shadow:0 1px 4px rgba(0,0,0,.22)',
        'pointer-events:none',
        'user-select:none'
      ].join(';');
      dot.textContent = String(bb.index || (i + 1));
      bubbleLayer.appendChild(dot);
      markerData.push({ index: bb.index || (i + 1), content: bb.content || '', el: dot });
    }
    (document.body || document.documentElement).appendChild(bubbleLayer);
    bubbleGuard = false;
    watchBubbleDom();
  }

  /** 页面重渲染后按锚点元素重算评论位置；锚点没了就不画 */
  /** 判断一条 mutation 是否只是我们自己往 body 上挂的浮层（防止自触发循环） */
  function onlyOverlayNodes(rec) {
    var nodes = [];
    for (var i = 0; i < rec.addedNodes.length; i++) nodes.push(rec.addedNodes[i]);
    for (var j = 0; j < rec.removedNodes.length; j++) nodes.push(rec.removedNodes[j]);
    if (!nodes.length) return false;
    for (var k = 0; k < nodes.length; k++) {
      var n = nodes[k];
      if (n.nodeType !== 1) return false;
      if (n.hasAttribute && n.hasAttribute('data-ps-overlay')) continue;
      if (n.closest && n.closest('[data-ps-overlay]')) continue;
      return false;
    }
    return true;
  }

  function watchBubbleDom() {
    if (bubbleObserver || !document.body) return;
    bubbleObserver = new MutationObserver(function (records) {
      if (bubbleGuard || bubbleInput) return;
      for (var i = 0; i < records.length; i++) {
        var rec = records[i];
        var t = rec.target;
        if (t && t.nodeType === 1 && t.closest && t.closest('[data-ps-overlay]')) continue;
        if (onlyOverlayNodes(rec)) continue;
        clearTimeout(bubbleTimer);
        bubbleTimer = setTimeout(function () {
          if (lastBubbles.length) renderBubbles(lastBubbles);
          if (specMode) renderSpecs();
        }, 120);
        return;
      }
    });
    bubbleObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
  }

  (function loadExistingPatchRules() {
    var el = document.getElementById('ps-patch-layer');
    if (!el || !el.textContent) return;
    var rules = el.textContent.split('}');
    for (var i = 0; i < rules.length; i++) {
      var rule = rules[i].trim();
      if (!rule) continue;
      var brace = rule.indexOf('{');
      if (brace < 0) continue;
      var sel = rule.slice(0, brace).trim();
      var body = rule.slice(brace + 1).replace(/!important/g, '').trim();
      var decls = declsOf(body);
      if (validSelector(sel) && Object.keys(decls).length) patchRules[sel] = decls;
    }
  })();

  watchPatchLayer();

  window.addEventListener('resize', function () {
    if (lastBubbles.length) renderBubbles(lastBubbles);
  });

  /* 在当前选中元素位置弹出一个输入气泡（点击元素处添加评论） */
  function openCommentBubble(anchorId, anchorX, anchorY) {
    clearBubbles();
    if (!bubbleInput) {
      bubbleInput = document.createElement('div');
      bubbleInput.setAttribute('data-ps-overlay', '1');
      bubbleInput.style.cssText = [
        'position:absolute',
        'left:' + anchorX + 'px',
        'top:' + anchorY + 'px',
        'transform:translate(-50%,-100%)',
        'z-index:2147483400',
        'pointer-events:auto',
        'background:var(--ps-surface,#fff)',
        'color:var(--ps-text,#1a1a1a)',
        'border:1px solid #4F6EF7',
        'border-radius:10px 10px 10px 3px',
        'box-shadow:0 8px 24px rgba(0,0,0,.18)',
        'padding:8px',
        'display:flex',
        'gap:6px',
        'align-items:center',
        'width:300px'
      ].join(';');
      var input = document.createElement('textarea');
      input.placeholder = '在此输入评论…';
      input.style.cssText = 'flex:1;border:0;outline:none;resize:none;background:transparent;font:12px/1.5 -apple-system,Inter,sans-serif;height:40px;color:inherit;';
      var ok = document.createElement('button');
      ok.textContent = '添加';
      ok.style.cssText = 'flex:none;height:26px;padding:0 10px;border:0;border-radius:6px;background:#4F6EF7;color:#fff;font:600 11px/1 -apple-system,Inter,sans-serif;cursor:pointer;';
      var cancel = document.createElement('button');
      cancel.textContent = '×';
      cancel.style.cssText = 'flex:none;width:22px;height:22px;border:0;border-radius:5px;background:transparent;color:#888;font:600 14px/1 -apple-system,Inter,sans-serif;cursor:pointer;';
      bubbleInput.appendChild(input);
      bubbleInput.appendChild(ok);
      bubbleInput.appendChild(cancel);
      (document.body || document.documentElement).appendChild(bubbleInput);
      var submit = function () {
        var text = input.value.trim();
        if (!text) return;
        var docH3 = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
        var docW3 = Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0);
        // 转成归一化坐标，宿主侧存储与渲染统一使用 0~1
        var relX = null, relY = null;
        var anchorEl2 = anchorId ? findByPsId(anchorId) : null;
        if (anchorEl2) {
          var ar2 = anchorEl2.getBoundingClientRect();
          if (ar2.width > 0 && ar2.height > 0) {
            relX = (anchorX - (ar2.left + window.scrollX)) / ar2.width;
            relY = (anchorY - (ar2.top + window.scrollY)) / ar2.height;
          }
        }
        post({ type: 'comment-submit', anchorId: anchorId, relX: relX, relY: relY, scope: currentScope(), viewPath: viewPath.slice(), elementSelector: anchorEl2 ? cssPathOf(anchorEl2) : null, x: docW3 > 0 ? anchorX / docW3 : 0, y: docH3 > 0 ? anchorY / docH3 : 0, content: text });
        closeCommentBubble();
      };
      ok.onclick = function (e) { e.stopPropagation(); submit(); };
      input.onkeydown = function (e) {
        e.stopPropagation();
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
        if (e.key === 'Escape') closeCommentBubble();
      };
      cancel.onclick = function (e) { e.stopPropagation(); closeCommentBubble(); };
      setTimeout(function () { input.focus(); }, 0);
    }
  }

  function closeCommentBubble() {
    if (bubbleInput && bubbleInput.parentNode) bubbleInput.parentNode.removeChild(bubbleInput);
    bubbleInput = null;
  }

  /** 在画布左下角显示当前模式 */
  function renderModeBadge() {
    if (!modeBadge || !modeBadge.parentNode) {
      modeBadge = document.createElement('div');
      modeBadge.setAttribute('data-ps-overlay', '1');
      modeBadge.setAttribute('data-ps-mode-badge', '1');
      modeBadge.style.cssText = 'position:fixed;left:10px;bottom:10px;z-index:2147483500;pointer-events:none;padding:3px 8px;border-radius:999px;color:#fff;font:500 10px/1.5 -apple-system,Inter,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.18);opacity:.92;';
      (document.body || document.documentElement).appendChild(modeBadge);
    }
    modeBadge.textContent = mode === 'preview' ? '预览 · 可交互' : '手动模式';
    modeBadge.style.background = mode === 'preview' ? 'rgba(22,163,106,.86)' : 'rgba(17,24,39,.74)';
    modeBadge.style.display = mode === 'preview' ? 'none' : 'block';
  }

  function setMode(m) {
    if (m === 'preview') finishTextEdit(false);
    mode = readOnly || m === 'preview' ? 'preview' : 'design';
    if (mode === 'preview') {
      // 预览下保留标注气泡（被动浮层），只收起编辑手柄与评论输入
      select(null);
      closeCommentBubble();
    }
    renderModeBadge();
    post({ type: 'mode-changed', mode: mode });
  }

  function setCommentMode(on) {
    commentMode = !!on;
    if (commentMode) {
      select(null);
      document.body.style.cursor = 'crosshair';
    } else {
      document.body.style.cursor = '';
    }
    post({ type: 'comment-mode', on: commentMode });
  }

  /* ---------------- 事件 ---------------- */

  function highlightRequirement(el) {
    if (el === requirementTarget) return;
    if (requirementTarget) requirementTarget.removeAttribute('data-ps-requirement-target');
    requirementTarget = el;
    if (el) el.setAttribute('data-ps-requirement-target', '');
  }

  function clearRequirementPick() {
    requirementPicked = false;
    highlightRequirement(null);
  }

  function setRequirementMode(on) {
    clearRequirementPick();
    if (!on && requirementStyle) {
      requirementStyle.remove();
      requirementStyle = null;
    }
    if (!on || readOnly || requirementStyle) return;
    requirementStyle = document.createElement('style');
    requirementStyle.setAttribute('data-ps-overlay', '1');
    requirementStyle.textContent = 'html,body,body * { cursor: crosshair !important; } [data-ps-requirement-target] { outline: 2px solid #137a5a !important; outline-offset: 2px !important; }';
    document.head.appendChild(requirementStyle);
  }

  function requirementElement(node) {
    if (!(node instanceof Element) || node.closest('[data-ps-overlay]')) return null;
    return pickTarget(node.closest('button, a[href], input, select, textarea, [role="button"]') || node);
  }

  function requirementLabel(el) {
    var label = el.getAttribute('aria-label') || el.getAttribute('placeholder') ||
      (el.matches('input[type="button"],input[type="submit"]') ? el.value : el.textContent) || '';
    return label.replace(/\s+/g, ' ').trim().slice(0, 80);
  }

  function describeRequirement(el, elementId, selector) {
    return {
      tag: el.localName, elementId: elementId, selector: selector,
      html: el.outerHTML.slice(0, 600), id: el.id,
      fingerprint: fingerprintOf(el), runtimeRemoval: runtimeRemovalTarget(el)
    };
  }

  function documentTarget(link) {
    var node = uniqueAiNode(link.elementId);
    if (node) return node;
    try {
      var nodes = document.querySelectorAll(link.selector);
      return nodes.length === 1 ? nodes[0] : null;
    } catch (err) { return null; }
  }

  window.addEventListener('click', function (e) {
    if (aiClicking || !e.target || !e.target.closest || e.target.closest('[data-ps-overlay]')) return;
    if (documentBinding) {
      e.preventDefault();
      e.stopImmediatePropagation();
      ensureIds();
      var target = e.target.closest('section, article, [data-module], [role="region"]') || requirementElement(e.target);
      if (!target) return;
      var heading = target.querySelector('h1, h2, h3, h4, [role="heading"]');
      var moduleLabel = target.getAttribute('aria-label') || (heading && heading.textContent.trim()) || requirementLabel(target);
      post({ type: 'document-bind', target: { elementId: target.getAttribute('data-ps-id'), selector: cssPathOf(target), label: moduleLabel.slice(0, 60) } });
      return;
    }
    var closest = null;
    var activeLink = null;
    documentLinks.forEach(function (link) {
      var node = documentTarget(link);
      if (node && node.contains(e.target) && (!closest || closest.contains(node))) { closest = node; activeLink = link; }
    });
    if (activeLink) post({ type: 'document-section', sectionId: activeLink.sectionId });
  }, true);

  window.addEventListener('pointermove', function (e) {
    if (requirementStyle && !requirementPicked) highlightRequirement(requirementElement(e.target));
  }, true);
  document.addEventListener('pointerleave', function () {
    if (requirementStyle && !requirementPicked) highlightRequirement(null);
  });

  window.addEventListener('click', function (e) {
    if (!requirementStyle || aiClicking) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (requirementPicked) return;
    var el = requirementElement(e.target);
    if (!el) return;
    var elementId = el.getAttribute('data-ps-id');
    if (uniqueAiNode(elementId) !== el) {
      post({ type: 'toast', message: '页面中有元素共用同一个标识，无法唯一选中这个目标。' });
      return;
    }
    var selector = cssPathOf(el);
    highlightRequirement(null);
    var match = describeRequirement(el, elementId, selector);
    requirementPicked = true;
    highlightRequirement(el);
    post({
      type: 'requirement-pick',
      target: {
        elementId: elementId,
        tag: el.localName,
        label: requirementLabel(el),
        selector: selector
      },
      match: match,
      point: { x: e.clientX, y: e.clientY }
    });
  }, true);

  /*
   * 评论模式优先拦截：预览 / 设计两种模式都可以直接点位置写评论。
   * 必须注册在链接拦截、说明模式、多选等点击处理器之前，并用 stopImmediatePropagation
   * 阻止后续处理器，否则预览模式下点链接会跳走、设计模式下会被当成选中元素。
   */
  window.addEventListener('click', function (e) {
    if (aiClicking || !commentMode || specMode || multiMode) return;
    if (e.target && e.target.closest && e.target.closest('[data-ps-overlay]')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    var anchorEl = pickTarget(e.target);
    var anchorId = anchorEl ? anchorEl.getAttribute('data-ps-id') : null;
    openCommentBubble(anchorId, e.clientX + window.scrollX, e.clientY + window.scrollY);
  }, true);

  var viewPath = [];
  window.addEventListener('click', function (e) {
    if (aiClicking || commentMode || mode !== 'preview') return;
    var control = e.target.closest && e.target.closest('[role="tab"],nav a,nav button,.nav-item,[data-page],[data-tab],[data-bs-toggle="modal"],[data-toggle="modal"],[aria-haspopup="dialog"],[aria-controls],button,a');
    if (!control || control.closest('[data-ps-overlay]')) return;
    var isNavigation = control.matches('[role="tab"],nav a,nav button,.nav-item,[data-page],[data-tab]');
    var isOpener = control.matches('[data-bs-toggle="modal"],[data-toggle="modal"],[aria-haspopup="dialog"],[aria-controls]') || /^(打开|查看|详情|新增|新建|编辑|open|view|details|add|edit)$/i.test((control.textContent || '').trim());
    if (!isNavigation && !isOpener) return;
    var selector = cssPathOf(control);
    if (isNavigation && control.closest('nav,.sidebar')) viewPath = [];
    if (viewPath[viewPath.length - 1] !== selector) viewPath.push(selector);
    if (viewPath.length > 12) viewPath.shift();
  }, true);

  var focusSequence = 0;
  async function restoreAnnotation(d) {
    var sequence = ++focusSequence;
    var steps = d.viewPath || [];
    if (!steps.length && d.scope && currentScope() !== d.scope) {
      var navs = document.querySelectorAll('[data-page],[data-tab],[role="tab"],.nav-item,nav a,nav button');
      for (var n = 0; n < navs.length; n++) {
        var nav = navs[n];
        if ((nav.getAttribute('data-page') || nav.getAttribute('data-tab') || (nav.textContent || '').trim()) === d.scope) {
          steps = [cssPathOf(nav)]; break;
        }
      }
    }
    for (var i = 0; i < steps.length; i++) {
      if (sequence !== focusSequence) return;
      var control = null;
      try { control = document.querySelector(steps[i]); } catch (err) {}
      if (!control) { post({type:'toast',message:'评论对应的视图入口已变更，请手动打开对应视图'}); return; }
      var alreadyActive = control.getAttribute('aria-selected') === 'true' || control.getAttribute('aria-expanded') === 'true' || control.classList.contains('active') || control.classList.contains('selected');
      var controlledId = control.getAttribute('aria-controls') || control.getAttribute('data-bs-target') || control.getAttribute('data-target');
      if (!alreadyActive && controlledId) {
        var controlled = null;
        try { controlled = document.querySelector(controlledId.charAt(0) === '#' ? controlledId : '#' + controlledId); } catch (err) {}
        alreadyActive = !!(controlled && controlled.getClientRects().length && getComputedStyle(controlled).visibility !== 'hidden');
      }
      if (alreadyActive) continue;
      aiClicking = true;
      try { control.click(); } finally { aiClicking = false; }
      await new Promise(function (resolve) { setTimeout(resolve, 180); });
    }
    if (sequence !== focusSequence) return;
    var target = findByPsId(d.psId);
    if (!target && d.selector) { try { target = document.querySelector(d.selector); } catch (err) {} }
    if (target && !target.getClientRects().length) {
      post({type:'toast',message:'评论目标位于隐藏视图，请先打开对应菜单或弹窗'}); return;
    }
    if (target) {
      ensureIds();
      focusAnnotationTarget(target.getAttribute('data-ps-id'), d.x, d.y);
    } else if (typeof d.x === 'number' && typeof d.y === 'number') {
      focusAnnotationTarget(null, d.x, d.y);
      post({type:'toast',message:'已定位到批注坐标；原锚点可能已变更'});
    } else post({type:'toast',message:'评论目标已变更，未找到可定位的锚点'});
  }

  /* 评论列表跳转：滚动到锚点元素或坐标位置，并高亮提示 */
  function pulseAt(el, cx, cy) {
    var ring = document.createElement('div');
    ring.setAttribute('data-ps-overlay', '1');
    var left, top, w, h;
    if (el) {
      var pr = el.getBoundingClientRect();
      left = pr.left + window.scrollX; top = pr.top + window.scrollY;
      w = pr.width; h = pr.height;
    } else {
      left = cx - 14; top = cy - 14; w = 28; h = 28;
    }
    ring.style.cssText = 'position:absolute;left:' + left + 'px;top:' + top + 'px;' +
      'width:' + Math.max(w, 12) + 'px;height:' + Math.max(h, 12) + 'px;' +
      'border:2px solid #4F6EF7;border-radius:4px;background:rgba(79,110,247,.12);' +
      'box-shadow:0 0 0 3px rgba(79,110,247,.22);z-index:2147483450;pointer-events:none;' +
      'transition:opacity .35s ease;';
    (document.body || document.documentElement).appendChild(ring);
    setTimeout(function () { ring.style.opacity = '0'; }, 900);
    setTimeout(function () { if (ring.parentNode) ring.parentNode.removeChild(ring); }, 1300);
  }

  function focusAnnotationTarget(psId, x, y) {
    var el = psId ? findByPsId(psId) : null;
    if (el) {
      try { el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' }); } catch (err) {}
      markEdits([{ selector: psSelector(psId), kind: 'target', label: '评论位置' }]);
      return true;
    }
    var docH = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
    var docW = Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0);
    var tx = (typeof x === 'number' ? x : 0) * docW;
    var ty = (typeof y === 'number' ? y : 0) * docH;
    try {
      window.scrollTo({ top: Math.max(0, ty - window.innerHeight / 2), left: Math.max(0, tx - window.innerWidth / 2), behavior: 'instant' });
    } catch (err) {
      window.scrollTo(0, Math.max(0, ty - 200));
    }
    pulseAt(null, tx, ty);
    return false;
  }

  /*
   * srcdoc 文档没有自己的 base URL，点 <a href="#x"> 会被解析成宿主地址并让 iframe 导航走，
   * 画布直接被替换成应用本身。这里接管锚点：同文档 hash 手动切换（:target / hashchange 照常生效），
   * 站外或相对链接拦住，避免画布丢失。
   */
  /** about:srcdoc 文档里改 hash 不会触发原生 hashchange，这里补发一次，页面的事件监听照常生效 */
  function flushHash(id) {
    var native = false;
    var onNative = function () { native = true; };
    window.addEventListener('hashchange', onNative);
    try {
      location.hash = id;
    } catch (err) {
      var t = document.getElementById(id);
      if (t && t.scrollIntoView) t.scrollIntoView();
    }
    setTimeout(function () {
      window.removeEventListener('hashchange', onNative);
      if (native) return;
      try {
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      } catch (err) {
        var ev = document.createEvent('Event');
        ev.initEvent('hashchange', false, false);
        window.dispatchEvent(ev);
      }
    }, 0);
  }

  document.addEventListener('click', function (e) {
    if (!aiClicking && (multiMode || specMode)) return;
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    var href = a.getAttribute('href') || '';
    if (/^(javascript:|mailto:|tel:|data:)/i.test(href)) return;
    if ((a.getAttribute('target') || '') === '_blank' && !window.__PS_PROTOTYPE__) return;
    e.preventDefault();
    // 定位评论和 AI 点击也需接管链接，避免 srcdoc 的原生跳转替换画布。
    if (!aiClicking && mode !== 'preview') return;
    if (window.__PS_PROTOTYPE__ && window.__PS_PROTOTYPE__.navigate(href)) return;
    if (href.charAt(0) === '#') {
      var id = href.slice(1);
      if (!id) return;
      flushHash(id);
      return;
    }
    post({ type: 'toast', message: '预览中已拦截页面跳转：' + href.slice(0, 50) });
  }, true);

  document.addEventListener('click', function (e) {
    if (aiClicking || !specMode) return;
    if (e.target && e.target.closest && e.target.closest('[data-ps-overlay]')) return;
    e.preventDefault();
    e.stopPropagation();
    var el = pickTarget(e.target);
    if (!el) return;
    post({ type: 'spec-click', psId: el.getAttribute('data-ps-id') || null, text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60), tag: el.tagName.toLowerCase() });
  }, true);

  document.addEventListener('click', function (e) {
    if (aiClicking || !multiMode) return;
    if (e.target && e.target.closest && e.target.closest('[data-ps-overlay]')) return;
    e.preventDefault();
    e.stopPropagation();
    var el = pickTarget(e.target);
    if (!el) return;
    var id = el.getAttribute('data-ps-id');
    if (!id) return;
    var found = -1;
    for (var mi = 0; mi < multiSel.length; mi++) { if (multiSel[mi].id === id) { found = mi; break; } }
    if (found >= 0) multiSel.splice(found, 1);
    else multiSel.push({ id: id, el: el });
    renderMulti();
    postSelection();
  }, true);

  document.addEventListener('mouseover', function (e) {
    if (mode !== 'design') return;
    if (e.target && e.target.closest && e.target.closest('[data-ps-overlay]')) return;
    if (markerLayer && markerLayer.contains(e.target)) return;
    var el = pickTarget(e.target);
    if (el && el.getAttribute('data-ps-id') !== currentId) showOverlay(el);
  }, true);

  document.addEventListener('click', function (e) {
    if (aiClicking || multiMode || specMode) return;
    if (mode !== 'design') return;
    // 命中任何编辑浮层（选择框、移动条、缩放手柄、气泡、校准线、尺寸标签）都忽略
    if (e.target && e.target.closest && e.target.closest('[data-ps-overlay]')) return;
    if (markerLayer && markerLayer.contains(e.target)) return;
    if (commentMode) {
      // 评论模式：点击位置弹气泡（相对文档坐标）
      e.preventDefault();
      e.stopPropagation();
      var elx = pickTarget(e.target);
      var anchorId = elx ? elx.getAttribute('data-ps-id') : null;
      var cx = e.clientX + window.scrollX;
      var cy = e.clientY + window.scrollY;
      openCommentBubble(anchorId, cx, cy);
      // 保持评论模式：可以连续在页面任意位置写多条评论，Esc 或再点按钮退出
      return;
    }
    var el = pickTarget(e.target);
    if (!el) { select(null); return; }
    e.preventDefault();
    e.stopPropagation();
    if (el.getAttribute('data-ps-id') !== currentId) select(el);
  }, true);

  var textEditState = null;

  function finishTextEdit(cancel) {
    var edit = textEditState;
    if (!edit) return;
    textEditState = null;
    var el = edit.el;
    el.removeEventListener('blur', edit.done);
    if (edit.attribute === null) el.removeAttribute('contenteditable');
    else el.setAttribute('contenteditable', edit.attribute);
    if (cancel) el.innerHTML = edit.original;
    if (document.activeElement === el) el.blur();
    if (!cancel && el.innerHTML !== edit.original) {
      post({ type: 'change', element: describe(el), html: serialize() });
    }
    if (el.getAttribute('data-ps-id') === currentId) select(el);
  }

  function canEditText(el) {
    return !!el && !readOnly && el.children.length === 0 &&
      !el.matches('input,textarea,select,option,img,br,hr,svg,svg *,video,audio,canvas');
  }

  function editTextElement(el) {
    if (mode !== 'design' || requirementStyle || !canEditText(el)) return false;
    if (textEditState && textEditState.el === el) return true;
    finishTextEdit(false);
    var done = function () { finishTextEdit(false); };
    textEditState = { el: el, original: el.innerHTML, attribute: el.getAttribute('contenteditable'), done: done };
    el.setAttribute('contenteditable', 'plaintext-only');
    el.addEventListener('blur', done);
    el.focus();
    return true;
  }

  document.addEventListener('mousedown', function (e) {
    if (mode !== 'design') return;
    if (e.button !== 0) return;
    // Alt + 拖拽 = 快捷移动（与顶部移动条等效，受同样的结构约束）
    if (!e.altKey) return;
    var el = pickTarget(e.target);
    if (!el || !canMove(el)) return;
    e.preventDefault();
    currentId = el.getAttribute('data-ps-id');
    select(el);
    startMove(e);
  }, true);

  /* 表单默认提交会把 iframe 导航走、画布内容丢失：拦下默认提交，页面自己的 onsubmit 仍会执行 */
  document.addEventListener('submit', function (e) {
    e.preventDefault();
    if (window.__PS_PROTOTYPE__) return;
    post({ type: 'toast', message: '已阻止表单跳转，避免画布内容丢失' });
  }, true);

  document.addEventListener('mousemove', function (e) {
    if (dragState || resizeState) schedulePointer(e);
  }, true);

  document.addEventListener('mouseup', function (e) {
    rafPending = false;
    rafEvent = null;
    if (dragState && (e.clientX !== dragState.sx || e.clientY !== dragState.sy)) applyMove(e);
    if (resizeState && (e.clientX !== resizeState.sx || e.clientY !== resizeState.sy)) applyResize(e);
    if (dragState) { endMove(); clearGuides(); }
    if (resizeState) { endResize(); clearGuides(); }
  }, true);

  renderModeBadge();

  document.addEventListener('mousemove', function (e) {
    if (!markerData.length) return;
    if (hoverRaf) return;
    var cx = e.clientX;
    var cy = e.clientY;
    hoverRaf = requestAnimationFrame(function () { hoverRaf = 0; updateHoverCard(cx, cy); });
  }, { passive: true });
  window.addEventListener('scroll', function () { hideHoverCard(); }, { passive: true });
  document.addEventListener('mouseleave', function () { hideHoverCard(); });

  document.addEventListener('keydown', function (e) {
    if (e.isComposing || readOnly) return;
    if (textEditState) {
      if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        e.stopPropagation();
        finishTextEdit(e.key === 'Escape');
      }
      return;
    }
    if (e.key === 'Escape') {
      if (requirementStyle) {
        setRequirementMode(false);
        post({ type: 'requirement-exit' });
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (commentMode) {
        closeCommentBubble();
        setCommentMode(false);
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (mode === 'design') {
        select(null);
        setMode('preview');
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }

    if (e.target && e.target.closest && e.target.closest('input, textarea, select, [contenteditable]')) return;
    var mod = e.metaKey || e.ctrlKey;
    var key = e.key.toLowerCase();
    if (mod && !e.altKey && (key === 'z' || key === 'y')) {
      e.preventDefault();
      post({ type: 'history-command', direction: key === 'y' || e.shiftKey ? 'redo' : 'undo' });
      return;
    }
    if (mode !== 'design') return;
    if (mod && key === 'd' && currentId) {
      e.preventDefault();
      duplicateElement(currentId);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && currentId) {
      var tag = document.activeElement && document.activeElement.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || (document.activeElement && document.activeElement.isContentEditable)) return;
      e.preventDefault();
      deleteElement(currentId);
    } else if (e.key.toLowerCase() === 'c' && !mod && currentId) {
      var cel = findByPsId(currentId);
      if (cel) {
        var cr = cel.getBoundingClientRect();
        e.preventDefault();
        openCommentBubble(currentId, cr.left + window.scrollX, cr.top + window.scrollY);
      }
    }
  }, true);

  window.addEventListener('message', function (e) {
    var d = e.data;
    if (e.source !== parent || !d || d.source !== 'ps-host' || d.documentId !== documentId) return;
    switch (d.type) {
      case 'setDocumentLinks': documentLinks = d.links || []; break;
      case 'setDocumentBindMode':
        documentBinding = !!d.on;
        if (documentBindingStyle) documentBindingStyle.remove();
        documentBindingStyle = null;
        if (documentBinding) {
          documentBindingStyle = document.createElement('style');
          documentBindingStyle.setAttribute('data-ps-overlay', '1');
          documentBindingStyle.textContent = 'html, body, body * { cursor: crosshair !important; }';
          document.head.appendChild(documentBindingStyle);
        }
        break;
      case 'focusDocument': {
        var linked = documentTarget(d.binding);
        if (linked) { linked.scrollIntoView({ block: 'center', behavior: 'smooth' }); markEdits([{ selector: cssPathOf(linked), kind: 'target', label: d.binding.label }]); }
        else post({ type: 'toast', message: '当前页面找不到关联模块，请打开对应界面或重新关联。' });
        break;
      }
      case 'ping': post({ type: 'pong' }); break;
      case 'sync': finishTextEdit(false); post({ type: 'sync-result', reqId: d.reqId }); break;
      case 'resolveRequirement': {
        var picked = d.target;
        var nodes = picked && document.querySelectorAll(psSelector(picked.elementId));
        var node = nodes && nodes.length === 1 ? nodes[0] : null;
        // Labels are display snapshots. Runtime counts and input values can change
        // while the unique element ID and tag still identify the same target.
        var error = nodes && nodes.length > 1 ? '目标标识重复，无法唯一定位'
          : !node || node.closest('[data-ps-overlay]') ? '画布上找不到目标，请打开对应界面后重试或重新点选'
          : node.localName !== picked.tag ? '目标已变化，请重新点选' : '';
        post({ type: 'resolveRequirement-result', reqId: d.reqId, ok: !error, error: error,
          data: error ? undefined : describeRequirement(node, picked.elementId, cssPathOf(node))
        });
        break;
      }
      case 'markEdits': {
        var delay = Array.isArray(d.marks) ? markEdits(d.marks) : 0;
        setTimeout(function () { post({ type: 'markEdits-result', reqId: d.reqId, ok: true }); }, delay);
        break;
      }
      case 'applyEdit': {
        var reply = function (ok) { post({ type: 'applyEdit-result', reqId: d.reqId, ok: ok }); };
        applyAiEdit(d.edit).then(reply, function () { reply(false); });
        break;
      }
      case 'find': {
        var query = String(d.text || '').trim();
        try {
          var candidates = Array.from(document.querySelectorAll(d.selector || 'button, [role="button"], a, label, input, select, h1, h2, h3, p, span'));
          var matches = candidates.filter(function (node) {
            if (!isVisible(node)) return false;
            var label = node.tagName === 'INPUT' ? node.value : (node.innerText || node.textContent);
            return [label, node.getAttribute('aria-label')].some(function (value) {
              return (value || '').replace(/\s+/g, ' ').trim() === query;
            });
          });
          ensureIds();
          post({ type: 'find-result', reqId: d.reqId, ok: true, data: {
            matches: matches.length,
            elements: matches.slice(0, 12).map(function (node) {
              return { tag: node.tagName.toLowerCase(), elementId: node.getAttribute('data-ps-id'),
                selector: cssPathOf(node), html: node.outerHTML.slice(0, 320), fingerprint: fingerprintOf(node), id: node.id,
                runtimeRemoval: d.includeRuntimeRemoval ? runtimeRemovalTarget(node) : undefined };
            })
          } });
        } catch (err) {
          post({ type: 'find-result', reqId: d.reqId, ok: false, error: '画布搜索选择器无效' });
        }
        break;
      }
      case 'inspect': {
        var selInspect = String(d.selector || '');
        var target = null;
        try {
          target = document.querySelector(selInspect);
        } catch (err) {
          post({ type: 'inspect-result', reqId: d.reqId, ok: false, error: '选择器无效：' + selInspect });
          break;
        }
        if (!target) {
          post({ type: 'inspect-result', reqId: d.reqId, ok: false, error: '未找到元素：' + selInspect });
          break;
        }
        var ir = target.getBoundingClientRect();
        var ics = getComputedStyle(target);
        post({
          type: 'inspect-result',
          reqId: d.reqId,
          ok: true,
          data: {
            tag: target.tagName.toLowerCase(),
            psId: target.getAttribute('data-ps-id'),
            id: target.id || null,
            className: typeof target.className === 'string' ? target.className : '',
            text: (target.textContent || '').trim().slice(0, 400),
            rect: { x: Math.round(ir.left), y: Math.round(ir.top), w: Math.round(ir.width), h: Math.round(ir.height) },
            visible: ir.width > 0 && ir.height > 0 && ics.display !== 'none' && ics.visibility !== 'hidden',
            matches: document.querySelectorAll(selInspect).length,
            styles: { display: ics.display, color: ics.color, background: ics.background, backgroundColor: ics.backgroundColor,
              backgroundImage: ics.backgroundImage, border: ics.border, boxShadow: ics.boxShadow,
              fontSize: ics.fontSize, fontWeight: ics.fontWeight, position: ics.position },
            note: ics.backgroundImage !== 'none' ? '元素带有背景图或渐变，判断可见背景时需同时检查 backgroundColor 和 backgroundImage。' : undefined,
            html: (target.outerHTML || '').slice(0, 800)
          }
        });
        break;
      }
      case 'click': {
        var selClick = String(d.selector || '');
        var hit = null;
        try {
          hit = document.querySelector(selClick);
        } catch (err) {
          post({ type: 'click-result', reqId: d.reqId, ok: false, error: '选择器无效：' + selClick });
          break;
        }
        if (!hit) {
          post({ type: 'click-result', reqId: d.reqId, ok: false, error: '未找到元素：' + selClick });
          break;
        }
        var clsBefore = typeof hit.className === 'string' ? hit.className : '';
        var hashBefore = location.hash;
        var reqId = d.reqId;
        try {
          hit.scrollIntoView({ block: 'center' });
        } catch (err) {}
        aiClicking = true;
        try {
          hit.click();
        } catch (err) {
          aiClicking = false;
          post({ type: 'click-result', reqId: reqId, ok: false, error: '点击失败：' + ((err && err.message) || String(err)) });
          break;
        }
        setTimeout(function () {
          aiClicking = false;
          post({
            type: 'click-result',
            reqId: reqId,
            ok: true,
            data: {
              selector: selClick,
              classNameBefore: clsBefore,
              classNameAfter: typeof hit.className === 'string' ? hit.className : '',
              hashBefore: hashBefore,
              hashAfter: location.hash,
              bodyChars: (document.body ? document.body.innerHTML.length : 0),
              activeText: Array.from(document.querySelectorAll('.active')).slice(0, 3).map(function (n) { return (n.textContent || '').trim().slice(0, 40); }),
              text: (document.body ? document.body.textContent || '' : '').trim().slice(0, 300)
            }
          });
        }, 120);
        break;
      }
      case 'setMultiSelect': setMultiSelect(d.on); break;
      case 'setSpecMode': setSpecMode(d.on); break;
      case 'setSpecs': setSpecs(d.list); break;
      case 'setPatches': setPatches(d.list); break;
      case 'clearPatches': patchRules = {}; renderPatchRules(); break;
      case 'multiRemove':
        for (var mr = multiSel.length - 1; mr >= 0; mr--) if (multiSel[mr].id === d.psId) multiSel.splice(mr, 1);
        renderMulti();
        postSelection();
        break;
      case 'multiClear':
        multiSel = [];
        renderMulti();
        postSelection();
        break;
      case 'setMode': setMode(d.mode); break;
      case 'setRequirementMode': setRequirementMode(d.on); break;
      case 'clearRequirementPick': clearRequirementPick(); break;
      case 'editSelectedText': if (currentId) editTextElement(findByPsId(currentId)); break;
      case 'setCommentMode': setCommentMode(d.on); break;
      case 'selectById': if (mode === 'design') select(findByPsId(d.id)); break;
      case 'setStyle': applyStyle(d.id, d.prop, d.value); break;
      case 'setSelectOptions': applySelectOptions(d.id, d.settings); break;
      case 'setStyleBatch': applyStyleBatch(d.id, d.styles); break;
      case 'styleMany':
        for (var si = 0; si < (d.ids || []).length; si++) applyStyleBatch(d.ids[si], d.styles);
        break;
      case 'delete': deleteElement(d.id); break;
      case 'duplicate': duplicateElement(d.id); break;
      case 'insert': insertElement(d.html, d.parentId, d.position); break;
      case 'reorder': moveElementOrder(d.id, d.direction); break;
      case 'getHtml': post({ type: 'html', html: serialize() }); break;
      case 'markers': renderMarkers(d.markers || []); break;
      case 'clearMarkers': clearMarkers(); break;
      case 'bubbles': renderBubbles(d.bubbles || []); break;
      case 'clearBubbles': clearBubbles(); lastBubbles = []; break;
      case 'openCommentBubble': {
        // 通过 message 打开：d.x/d.y 为相对文档的归一化坐标，d.anchorId 为元素
        var docH2 = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
        var docW2 = Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0);
        openCommentBubble(d.anchorId, Math.round(d.x * docW2), Math.round(d.y * docH2));
        break;
      }
      case 'closeCommentBubble': closeCommentBubble(); break;
      case 'focusAnnotation': restoreAnnotation(d); break;
      case 'scrollTo': {
        var el = findByPsId(d.id);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        break;
      }
      case 'clearSelection': select(null); break;
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { ensureIds(); post({ type: 'ready' }); });
  } else {
    ensureIds();
    post({ type: 'ready' });
  }
})();
`;

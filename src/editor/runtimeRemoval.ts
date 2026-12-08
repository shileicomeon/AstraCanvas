export interface RuntimeRemovalTarget {
  selector: string;
  label: string;
}

export const RUNTIME_BUTTON_LABEL = String.raw`function (node) {
  var text = String(node.tagName === 'INPUT' ? node.value : node.textContent || '').replace(/\s+/g, ' ').trim();
  return text || (node.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
}`;

export function runtimeRemovalScript(target: RuntimeRemovalTarget, key: string): string {
  const rule = JSON.stringify({ ...target, key }).replace(/</g, '\\u003c');
  return String.raw`(function (rule, labelOf) {
    var attribute = 'data-ps-runtime-removed';
    var markerSelector = '[' + attribute + '~="' + rule.key + '"]';
    var marker = document.createElement('style');
    marker.setAttribute('data-ps-overlay', '1');
    marker.textContent = markerSelector + markerSelector + ' { display: none !important; }';
    document.head.appendChild(marker);

    function update(node, hide) {
      if (!node) return;
      var keys = (node.getAttribute(attribute) || '').split(/\s+/).filter(function (key) {
        return key && key !== rule.key;
      });
      if (hide) keys.push(rule.key);
      if (keys.length) node.setAttribute(attribute, keys.join(' '));
      else node.removeAttribute(attribute);
    }

    function reconcile() {
      var matches = Array.from(document.querySelectorAll(rule.selector)).filter(function (node) {
        return !node.closest('[data-ps-overlay]') && labelOf(node) === rule.label;
      });
      var next = matches.length === 1 ? matches[0] : null;
      document.querySelectorAll(markerSelector).forEach(function (node) {
        if (node !== next) update(node, false);
      });
      if (next && !next.matches(markerSelector)) update(next, true);
    }

    var observer = new MutationObserver(reconcile);
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['id', 'class', 'data-action', 'data-testid', 'name', 'role', 'type', 'aria-label', 'value']
    });
    reconcile();
  })(${rule}, ${RUNTIME_BUTTON_LABEL});`;
}

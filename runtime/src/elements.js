/* Trusted declarative deck elements. No author scripts or remote assets. */
(() => {
  const catalog = window.__phosphorCatalog;
  delete window.__phosphorCatalog;
  const types = new Set(['underline', 'box', 'circle', 'highlight', 'strike-through', 'crossed-off', 'bracket']);
  const number = (node, name, fallback, min, max) => {
    const value = node.hasAttribute(name) ? Number(node.getAttribute(name)) : fallback;
    return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
  };
  function warning(node, message) {
    node.dataset.elementWarning = message;
    node.title = message;
    console.warn(message);
  }
  class PhIcon extends HTMLElement {
    static observedAttributes = ['name', 'size', 'label', 'aria-label'];
    connectedCallback() { this.render(); }
    attributeChangedCallback() { if (this.isConnected) this.render(); }
    render() {
      const name = this.getAttribute('name') || '';
      const svg = Object.hasOwn(catalog, name) ? catalog[name] : null;
      this.replaceChildren();
      delete this.dataset.elementWarning;
      this.removeAttribute('title');
      this.style.display = 'inline-block';
      this.style.verticalAlign = 'middle';
      this.style.lineHeight = '0';
      this.style.width = `${number(this, 'size', 48, 1, 1280)}px`;
      this.style.height = `${number(this, 'size', 48, 1, 1280)}px`;
      if (!svg) {
        this.textContent = '?';
        this.style.lineHeight = '1';
        warning(this, `Unknown Phosphor icon: ${name}. Use search_icons.`);
        return;
      }
      this.innerHTML = svg; // Exact trusted package asset, never model-authored markup.
      const image = this.firstElementChild;
      image.setAttribute('width', '100%');
      image.setAttribute('height', '100%');
      image.style.display = 'block';
      image.setAttribute('focusable', 'false');
      const label = this.getAttribute('label') || this.getAttribute('aria-label');
      if (label) { image.setAttribute('role', 'img'); image.setAttribute('aria-label', label); }
      else image.setAttribute('aria-hidden', 'true');
    }
  }
  customElements.define('ph-icon', PhIcon);

  // Draw in unscaled browser layout coordinates. The deck and thumbnails apply
  // their own transforms afterwards. Remove library observers with the original
  // SVG so they cannot redraw in scaled coordinates on a later resize.
  const drawings = new WeakMap();
  let fontRevision = 0;
  function drawingKey(node, content) {
    const style = getComputedStyle(content);
    // Layout sizes do not include slide scaling or reveal transforms. Movement
    // alone must not generate a new random set of annotation strokes.
    return JSON.stringify([
      content.innerHTML, content.offsetWidth, content.offsetHeight,
      node.offsetWidth, node.offsetHeight, fontRevision,
      ...RoughElement.observedAttributes.map(name => node.getAttribute(name)),
      ...['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight',
        'letterSpacing', 'wordSpacing', 'whiteSpace', 'textAlign', 'textTransform']
        .map(name => style[name]),
    ]);
  }
  function draw(node) {
    let content = node.querySelector(':scope > [data-rough-content]');
    if (!content) {
      content = document.createElement('span');
      content.dataset.roughContent = '';
      content.append(...node.childNodes);
      node.append(content);
    }
    const key = drawingKey(node, content);
    const previous = drawings.get(node);
    if (previous?.key === key && previous.svg.parentElement === node) return;
    node.querySelectorAll(':scope > svg.rough-annotation').forEach(svg => svg.remove());
    node.style.position = 'relative';
    const type = node.getAttribute('type') || 'underline';
    if (!types.has(type)) { warning(node, `Unknown Rough Notation type: ${type}`); return; }
    const transforms = [];
    for (let parent = node; parent; parent = parent.parentElement) {
      if (getComputedStyle(parent).transform !== 'none') {
        transforms.push([parent, parent.style.getPropertyValue('transform'), parent.style.getPropertyPriority('transform')]);
        parent.style.setProperty('transform', 'none', 'important');
      }
    }
    let annotation;
    try {
      const color = node.getAttribute('color') || 'currentColor';
      annotation = RoughNotation.annotate(content, {
        type, animate: false,
        color: CSS.supports('color', color) ? color : 'currentColor',
        padding: number(node, 'padding', 5, 0, 100),
        strokeWidth: number(node, 'stroke-width', 2, 0.1, 20),
        iterations: number(node, 'iterations', 2, 1, 5),
        multiline: node.getAttribute('multiline') !== 'false',
        brackets: (node.getAttribute('brackets') || 'right').split(/[ ,]+/).filter(value => ['left', 'right', 'top', 'bottom'].includes(value)),
      });
      annotation.show();
      const original = node.querySelector(':scope > svg.rough-annotation');
      const bounds = original?.getBBox();
      const svg = original?.cloneNode(true);
      annotation.remove();
      annotation = null;
      if (svg && bounds) {
        // Give export screenshots a real box containing every stroke.
        const margin = 12;
        const x = bounds.x - margin, y = bounds.y - margin;
        const width = bounds.width + margin * 2, height = bounds.height + margin * 2;
        svg.setAttribute('viewBox', `${x} ${y} ${width} ${height}`);
        Object.assign(svg.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` });
        svg.setAttribute('aria-hidden', 'true');
        if (type === 'highlight') node.prepend(svg);
        else node.append(svg);
        drawings.set(node, { key, svg });
      }
    } finally {
      annotation?.remove();
      for (const [element, value, priority] of transforms) {
        if (value) element.style.setProperty('transform', value, priority);
        else element.style.removeProperty('transform');
      }
    }
  }
  let pending;
  let requested = false;
  async function refreshNow() {
    await document.fonts.ready;
    await window.DeckDiagrams.refresh();
    await window.DeckCharts.refresh();
    await window.DeckAudience.refresh();
    await new Promise(resolve => requestAnimationFrame(resolve));
    for (const node of document.querySelectorAll('rough-notation')) {
      if (node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden') draw(node);
    }
  }
  function refresh() {
    requested = true;
    if (!pending) pending = (async () => {
      do {
        requested = false;
        await refreshNow();
      } while (requested);
    })().finally(() => { pending = null; });
    return pending;
  }
  class RoughElement extends HTMLElement {
    static observedAttributes = ['type', 'color', 'padding', 'stroke-width', 'iterations', 'multiline', 'brackets'];
    connectedCallback() { refresh(); }
    attributeChangedCallback() { if (this.isConnected) refresh(); }
  }
  customElements.define('rough-notation', RoughElement);
  window.DeckElements = { refresh, ready: async () => { await pending; await refresh(); } };
  document.fonts.addEventListener('loadingdone', () => { fontRevision += 1; refresh(); });
  document.addEventListener('load', event => { if (event.target instanceof HTMLImageElement) refresh(); }, true);
  window.addEventListener('resize', refresh);
})();

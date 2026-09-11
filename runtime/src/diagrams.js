/* Local-only Mermaid. Author definitions cannot change platform configuration. */
(() => {
  const engine = window.mermaid;
  const safe = { startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true,
    htmlLabels: false, flowchart: { htmlLabels: false }, maxTextSize: 20000, maxEdges: 200 };
  engine.initialize(safe);
  let sequence = 0;
  let queue = Promise.resolve();
  const keys = new WeakMap();
  function hex(color, fallback) {
    const values = color.match(/[\d.]+/g)?.map(Number);
    if (!values || values.length < 3 || (values.length > 3 && values[3] === 0)) return fallback;
    return '#' + values.slice(0, 3).map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  }
  function palette(node) {
    const style = getComputedStyle(node);
    let background = '#ffffff';
    for (let parent = node; parent; parent = parent.parentElement) {
      const color = getComputedStyle(parent).backgroundColor;
      if (color !== 'transparent' && color !== 'rgba(0, 0, 0, 0)') { background = hex(color, background); break; }
    }
    const luminance = color => {
      const channels = color.slice(1).match(/../g).map(v => parseInt(v, 16) / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
    };
    let text = hex(style.color, '#111827');
    const bg = luminance(background), fg = luminance(text);
    if ((Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05) < 4.5) text = bg > 0.179 ? '#111827' : '#f9fafb';
    return { font: style.fontFamily, text, background };
  }
  async function render(node) {
    if (!node.isConnected || !node.getClientRects().length) return;
    // The attribute preserves original syntax when the runtime clones slides.
    const source = node.getAttribute('data-diagram-source') ?? node.textContent.trim();
    node.setAttribute('data-diagram-source', source);
    const theme = node.getAttribute('theme') || 'auto';
    const colors = palette(node);
    const key = JSON.stringify([source, theme, colors]);
    if (keys.get(node) === key) return;
    keys.set(node, key);
    const container = document.createElement('div');
    Object.assign(container.style, { position: 'fixed', left: '-10000px', top: '0', width: '1280px', pointerEvents: 'none' });
    container.setAttribute('aria-hidden', 'true');
    try {
      if (!source || source.length > 20000) throw new Error('Use between 1 and 20,000 characters.');
      if (/^\s*---|%%\s*\{|<\s*[a-z!/]|\b(?:click|links?|classDef|style)\s|\b(?:img|image|icon)\s*:|https?:|data:|javascript:|url\s*\(|@import|\\|\$\$/i.test(source)) throw new Error('Links, HTML, images, external resources, custom styles, math, and configuration directives are disabled. Use plain Mermaid syntax and the theme attribute.');
      if (!['auto', 'light', 'dark'].includes(theme)) throw new Error('Use theme auto, light, or dark.');
      engine.initialize({ ...safe, theme: theme === 'auto' ? 'base' : theme === 'light' ? 'neutral' : 'dark', fontFamily: colors.font,
        ...(theme === 'auto' ? { themeVariables: { fontFamily: colors.font, primaryColor: colors.background, primaryTextColor: colors.text, primaryBorderColor: colors.text, lineColor: colors.text, textColor: colors.text, secondaryColor: colors.background, tertiaryColor: colors.background, mainBkg: colors.background, nodeTextColor: colors.text, edgeLabelBackground: colors.background } } : {}),
      });
      document.body.append(container);
      const { svg } = await engine.render(`deck-diagram-${++sequence}`, source, container);
      if (!node.isConnected || node.getAttribute('data-diagram-source') !== source) return;
      const image = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
      if (image.localName !== 'svg') throw new Error('Invalid SVG output.');
      // Never bind diagram callbacks; remove active content as defense in depth.
      image.querySelectorAll('script, foreignObject, image, iframe, object, embed, animate, animateTransform, set').forEach(e => e.remove());
      image.querySelectorAll('a').forEach(e => e.replaceWith(...e.childNodes));
      for (const element of [image, ...image.querySelectorAll('*')]) {
        for (const attr of [...element.attributes]) {
          if (/^on/i.test(attr.name) || (/(?:^|:)href$/i.test(attr.name) && !attr.value.startsWith('#'))) element.removeAttribute(attr.name);
        }
      }
      image.setAttribute('role', 'img');
      image.setAttribute('aria-label', node.getAttribute('label') || 'Diagram');
      Object.assign(image.style, { width: '100%', height: '100%', maxWidth: '100%', backgroundColor: theme === 'auto' ? colors.background : theme === 'dark' ? '#1f2020' : '#ffffff' });
      node.replaceChildren(document.importNode(image, true));
      delete node.dataset.elementWarning;
      node.dataset.diagramState = 'ready';
    } catch (error) {
      const message = `Diagram error: ${String(error?.message || error).slice(0, 700)}`;
      const notice = document.createElement('pre');
      notice.textContent = message;
      notice.setAttribute('role', 'alert');
      Object.assign(notice.style, { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', padding: '16px', fontSize: '16px' });
      node.replaceChildren(notice);
      node.dataset.elementWarning = message;
      node.dataset.diagramState = 'error';
      console.warn(message);
    } finally { container.remove(); }
  }
  function refresh() {
    queue = queue.then(async () => {
      await document.fonts.ready;
      for (const node of document.querySelectorAll('deck-diagram')) await render(node);
    });
    return queue;
  }
  class DeckDiagram extends HTMLElement {
    static observedAttributes = ['theme', 'label'];
    connectedCallback() { refresh(); }
    attributeChangedCallback() { keys.delete(this); if (this.isConnected) refresh(); }
  }
  customElements.define('deck-diagram', DeckDiagram);
  window.DeckDiagrams = { refresh };
})();

/* Trusted, local ECharts SVG rendering. Author input is JSON, never JavaScript. */
(() => {
  const engine = window.echarts;
  const records = new WeakMap();
  const types = new Set(['bar', 'line', 'pie', 'scatter', 'radar', 'heatmap', 'funnel', 'gauge', 'sankey', 'treemap']);
  const options = new Set(['title', 'legend', 'grid', 'xAxis', 'yAxis', 'radar', 'series', 'color', 'backgroundColor', 'textStyle', 'visualMap']);
  const forbidden = new Set(['__proto__', 'prototype', 'constructor', 'formatter', 'renderItem', 'image', 'link', 'sublink', 'url', 'transform', 'animation', 'animationDuration', 'animationDelay']);
  let queue = Promise.resolve();
  let fontRevision = 0;

  function validate(value, depth = 0, budget = { nodes: 0 }) {
    if (++budget.nodes > 20000 || depth > 24) throw new Error('Chart options are too large or deeply nested.');
    if (typeof value === 'string' && /(?:https?:|data:|javascript:|image:\/\/|url\s*\(|<\s*[a-z!/])/i.test(value)) throw new Error('Use plain text, without HTML, URLs, or images.');
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Use finite numbers.');
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (forbidden.has(key)) throw new Error(`Chart option "${key}" is disabled.`);
      validate(item, depth + 1, budget);
    }
  }

  function render(node) {
    if (!node.isConnected || !node.getClientRects().length || getComputedStyle(node).visibility === 'hidden') return;
    const source = node.getAttribute('data-chart-source') ?? node.textContent.trim();
    // Preserve the definition when the runtime clones rendered slides.
    node.setAttribute('data-chart-source', source);
    const style = getComputedStyle(node);
    const width = node.clientWidth, height = node.clientHeight;
    if (!width || !height) return;
    const key = JSON.stringify([source, width, height, style.color, style.fontFamily, fontRevision, node.getAttribute('label')]);
    if (records.get(node) === key) return;
    records.set(node, key);
    let chart;
    try {
      if (!source || source.length > 100000) throw new Error('Use between 1 and 100,000 characters of JSON.');
      const input = JSON.parse(source);
      if (!input || Array.isArray(input) || typeof input !== 'object') throw new Error('Use a JSON options object.');
      validate(input);
      for (const name of Object.keys(input)) if (!options.has(name)) throw new Error(`Unsupported chart option: ${name}.`);
      if (!Array.isArray(input.series) || !input.series.length || input.series.length > 20) throw new Error('Use 1 to 20 series.');
      let points = 0;
      for (const series of input.series) {
        if (!series || !types.has(series.type)) throw new Error('Unsupported series type. Use bar, line, pie, scatter, radar, heatmap, funnel, gauge, sankey, or treemap.');
        if (series.coordinateSystem && !['cartesian2d', 'radar', 'view'].includes(series.coordinateSystem)) throw new Error('Unsupported coordinate system.');
        if (!Array.isArray(series.data)) throw new Error('Each series needs a data array.');
        points += series.data.length;
      }
      if (points > 2000) throw new Error('Use at most 2,000 data points.');
      const component = (value, defaults) => {
        if (value === undefined) return undefined;
        const apply = item => ({ ...item, ...Object.fromEntries(Object.entries(defaults).map(([name, fallback]) => [name, { ...fallback, ...item[name] }])) });
        return Array.isArray(value) ? value.map(apply) : apply(value);
      };
      const axes = value => {
        if (value === undefined) return undefined;
        const axis = item => ({
          ...item,
          axisLabel: { fontSize: 18, color: style.color, ...item.axisLabel },
          nameTextStyle: { fontSize: 18, color: style.color, ...item.nameTextStyle },
          splitLine: { lineStyle: { color: style.color, opacity: 0.12 }, ...item.splitLine },
        });
        return Array.isArray(value) ? value.map(axis) : axis(value);
      };
      chart = engine.init(null, null, { renderer: 'svg', ssr: true, width, height });
      chart.setOption({
        color: ['#16799f', '#e49b35', '#6c65b5', '#399b83', '#d66f87', '#6e8aa6'],
        backgroundColor: 'transparent',
        grid: { left: 24, right: 24, top: 48, bottom: 24, containLabel: true },
        ...input,
        xAxis: axes(input.xAxis), yAxis: axes(input.yAxis),
        title: component(input.title, { textStyle: { fontSize: 24, color: style.color }, subtextStyle: { fontSize: 16, color: style.color } }),
        legend: component(input.legend, { textStyle: { fontSize: 18, color: style.color } }),
        radar: component(input.radar, { axisName: { fontSize: 18, color: style.color } }),
        textStyle: { fontFamily: style.fontFamily, fontSize: 18, color: style.color, ...input.textStyle },
        animation: false,
        series: input.series.map(series => ({ ...series, animation: false, silent: true })),
      });
      const svg = new DOMParser().parseFromString(chart.renderToSVGString(), 'image/svg+xml').documentElement;
      if (svg.localName !== 'svg') throw new Error('Invalid chart SVG.');
      svg.querySelectorAll('script, foreignObject, image, iframe, object, embed, style, animate, animateTransform, set').forEach(element => element.remove());
      svg.querySelectorAll('a').forEach(element => element.replaceWith(...element.childNodes));
      for (const element of [svg, ...svg.querySelectorAll('*')]) {
        for (const attr of [...element.attributes]) {
          if (/^on/i.test(attr.name) || (/(?:^|:)href$/i.test(attr.name) && !attr.value.startsWith('#'))) element.removeAttribute(attr.name);
        }
      }
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', node.getAttribute('label') || 'Chart');
      svg.style.width = '100%';
      svg.style.height = '100%';
      node.replaceChildren(document.importNode(svg, true));
      node.dataset.chartState = 'ready';
      delete node.dataset.elementWarning;
    } catch (error) {
      const message = `Chart error: ${String(error?.message || error).slice(0, 500)}`;
      const notice = document.createElement('p');
      notice.textContent = message;
      notice.setAttribute('role', 'alert');
      node.replaceChildren(notice);
      node.dataset.chartState = 'error';
      node.dataset.elementWarning = message;
    } finally { chart?.dispose(); }
  }

  function refresh() {
    queue = queue.then(async () => {
      await document.fonts.ready;
      document.querySelectorAll('deck-chart').forEach(render);
    });
    return queue;
  }
  class DeckChart extends HTMLElement {
    static observedAttributes = ['label'];
    connectedCallback() {
      // Default dimensions are runtime layout, not a theme requirement.
      if (!this.style.display) this.style.display = 'block';
      if (!this.style.height) this.style.height = '360px';
      this.resizeObserver = new ResizeObserver(refresh);
      this.resizeObserver.observe(this);
      refresh();
    }
    disconnectedCallback() { this.resizeObserver?.disconnect(); }
    attributeChangedCallback() { if (this.isConnected) refresh(); }
  }
  customElements.define('deck-chart', DeckChart);
  window.DeckCharts = { refresh };
  document.fonts.addEventListener('loadingdone', () => { fontRevision += 1; refresh(); });
})();

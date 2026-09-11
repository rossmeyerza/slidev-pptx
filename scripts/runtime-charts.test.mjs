import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';

test('charts render safe, stable SVG with cloning, scaling and strict history CSP', { timeout: 30000 }, async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const script = [await readFile('node_modules/echarts/dist/echarts.min.js', 'utf8'), await readFile('runtime/src/charts.js', 'utf8')].join('\n').replace(/<\/script/gi, '<\\/script');
  const hash = createHash('sha256').update(script).digest('base64');
  const page = await browser.newPage();
  const errors = [], requests = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => requests.push(r.url()));
  await page.setContent(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline';"><style>body{font-family:Arial;color:#172c42} #stage{width:1280px;transform:scale(.5);transform-origin:top left}</style><main id="stage"><deck-chart label="Revenue" style="width:800px;height:360px">{"xAxis":{"type":"category","data":["Q1","Q2"]},"yAxis":{"type":"value"},"series":[{"type":"bar","data":[20,40]}]}</deck-chart></main><script>${script}</script>`);
  await page.evaluate(() => window.DeckCharts.refresh());
  const chart = page.locator('deck-chart').first();
  assert.equal(await chart.getAttribute('data-chart-state'), 'ready');
  assert.equal(await chart.locator('svg').getAttribute('aria-label'), 'Revenue');
  assert.ok(await chart.locator('svg path').count());
  assert.equal(await chart.locator('svg').evaluate(svg => svg.getBoundingClientRect().width), 400);
  assert.equal(await chart.locator('canvas,foreignObject,image,script').count(), 0);
  const stable = await chart.evaluate(async node => {
    const svg = node.firstElementChild;
    await window.DeckCharts.refresh();
    return svg === node.firstElementChild;
  });
  assert.equal(stable, true);
  await chart.evaluate(async node => {
    const copy = node.cloneNode(true);
    copy.id = 'copy';
    document.querySelector('#stage').append(copy);
    await window.DeckCharts.refresh();
  });
  assert.equal(await page.locator('#copy').getAttribute('data-chart-state'), 'ready');
  await chart.evaluate(async node => { node.style.width = '600px'; await window.DeckCharts.refresh(); });
  assert.equal(await chart.locator('svg').getAttribute('width'), '600');
  await page.screenshot({ path: '/tmp/deckhand-echarts.png' });

  const cases = [
    { series: [{ type: 'pie', radius: ['40%', '70%'], data: [{ name: 'A', value: 3 }, { name: 'B', value: 5 }] }] },
    { xAxis: { type: 'category', data: ['A', 'B'] }, yAxis: {}, series: [{ type: 'line', areaStyle: {}, data: [2, 4] }] },
    { series: [{ type: 'gauge', data: [{ value: 65 }] }] },
    { series: [{ type: 'funnel', data: [{ name: 'A', value: 10 }, { name: 'B', value: 5 }] }] },
    { series: [{ type: 'treemap', data: [{ name: 'A', value: 10 }] }] },
    { series: [{ type: 'sankey', data: [{ name: 'A' }, { name: 'B' }], links: [{ source: 'A', target: 'B', value: 5 }] }] },
    { radar: { indicator: [{ name: 'A', max: 10 }, { name: 'B', max: 10 }, { name: 'C', max: 10 }] }, series: [{ type: 'radar', data: [{ value: [2, 4, 6] }] }] },
    { xAxis: {}, yAxis: {}, series: [{ type: 'scatter', data: [[1, 2], [2, 4]] }] },
    { xAxis: { type: 'category', data: ['A'] }, yAxis: { type: 'category', data: ['B'] }, visualMap: { min: 0, max: 10 }, series: [{ type: 'heatmap', data: [[0, 0, 5]] }] },
  ];
  for (const options of cases) {
    await chart.evaluate(async (node, options) => { node.setAttribute('data-chart-source', JSON.stringify(options)); await window.DeckCharts.refresh(); }, options);
    assert.equal(await chart.getAttribute('data-chart-state'), 'ready', JSON.stringify(options));
    assert.ok(await chart.locator('svg').count());
  }
  for (const source of ['invalid', '{"__proto__":{"polluted":true}}', '{"series":[{"type":"custom","data":[]}]}', '{"series":[{"type":"pie","data":[],"label":{"formatter":"oops"}}]}', '{"series":[{"type":"pie","data":[],"itemStyle":{"color":{"image":"https://example.com/image"}}}]}', '{"title":{"text":"<img src=x>"},"series":[]}', '{"series":[{"type":"bar","data":[1e999]}]}']) {
    await chart.evaluate(async (node, source) => { node.setAttribute('data-chart-source', source); await window.DeckCharts.refresh(); }, source);
    assert.equal(await chart.getAttribute('data-chart-state'), 'error', source);
    assert.equal(await chart.locator('svg').count(), 0);
  }
  await page.evaluate(async () => {
    const node = document.createElement('deck-chart');
    node.id = 'hidden';
    node.style.display = 'none';
    node.textContent = '{"series":[{"type":"pie","data":[1,2]}]}';
    document.body.append(node);
    await window.DeckCharts.refresh();
  });
  assert.equal(await page.locator('#hidden svg').count(), 0);
  await page.locator('#hidden').evaluate(async node => { node.style.display = 'block'; await window.DeckCharts.refresh(); });
  assert.equal(await page.locator('#hidden').getAttribute('data-chart-state'), 'ready');
  assert.deepEqual(errors, []);
  assert.deepEqual(requests, []);
});

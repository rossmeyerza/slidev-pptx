import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';

test('declarative icons and annotations render with scaling, navigation and history CSP', { timeout: 30000 }, async (t) => {
  const runtime = await fs.readFile('runtime/runtime.js', 'utf8');
  const index = await fs.readFile('runtime/index.html', 'utf8');
  const css = await fs.readFile('runtime/runtime.css', 'utf8');
  const html = `<section class="slide"><div style="padding:80px;font-size:48px;color:rgb(37,99,235)"><ph-icon name="chart-bar" size="64" label="Chart"></ph-icon><rough-notation type="underline" color="red">First key point</rough-notation><p><rough-notation type="highlight" color="#fde68a">Highlight</rough-notation></p><ph-icon name="not-an-icon"></ph-icon></div></section>`;
  const diagramHtml = html.replace('</section>', '<deck-diagram label="Workflow" style="position:absolute;left:650px;top:80px;width:550px;height:300px">flowchart LR\n A[Brief] --> B[Draft] --> C[Review]</deck-diagram><deck-chart label="Revenue" style="position:absolute;left:650px;top:400px;width:500px;height:240px">{"xAxis":{"type":"category","data":["Q1","Q2"]},"yAxis":{"type":"value"},"series":[{"type":"bar","data":[20,40]}]}</deck-chart><deck-poll question="Choose a priority" options="Speed,Quality" style="position:absolute;left:40px;top:400px;width:560px;min-height:220px"></deck-poll></section>');
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const files = { '/runtime.js': ['text/javascript', runtime], '/runtime.css': ['text/css', css], '/theme.css': ['text/css', '.slide { width:1280px;height:720px;background:white; }'], '/deck.json': ['application/json', JSON.stringify({ title: 'Elements', slides: ['slides/1.html', 'slides/2.html'] })], '/slides/1.html': ['text/html', html], '/slides/2.html': ['text/html', html.replace('First key point', 'Second key point')] };
    if (url.pathname === '/') {
      res.setHeader('content-type', 'text/html');
      if (url.searchParams.has('history')) {
        res.setHeader('content-security-policy', `default-src 'none'; script-src 'sha256-${createHash('sha256').update(runtime).digest('base64')}'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self' data:`);
        res.end(index.replace('<script src="./runtime.js"></script>', () => `<script>${runtime}</script>`));
      } else res.end(index);
      return;
    }
    if (url.pathname.startsWith('/slides/')) files[url.pathname] = ['text/html', diagramHtml.replace('<section class="slide">', '<section class="slide" xyz="fade duration-2">').replace('</section>', '<div class="xyz-test" xyz="fade duration-4 stagger-4" style="position:absolute;top:600px"><span xyz-nested>First nested item</span><span class="xyz-nested">Second nested item</span></div><p data-click data-transition="rise" class="reveal-test" style="position:absolute;top:500px">Animated reveal</p></section>')];
    const file = files[url.pathname];
    res.writeHead(file ? 200 : 404, { 'content-type': file?.[0] || 'text/plain' });
    res.end(file?.[1] || 'Not found');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  for (const suffix of ['', '?history']) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/${suffix}`);
    await page.waitForFunction(() => window.__deck?.count === 2, null, { timeout: 3000 }).catch(async error => { throw new Error(`${error.message}; browser errors: ${errors.join('; ')}; state: ${await page.evaluate(() => JSON.stringify({deck:window.__deck, elements:!!window.DeckElements, html:document.body.textContent.slice(-500), scripts:[...document.scripts].map(s=>s.src)}))}`); });
    await page.addStyleTag({ content: '.rise-enter-active,.rise-leave-active{transition:opacity 180ms ease,transform 240ms ease}.rise-enter-from,.rise-leave-to{opacity:0;transform:translateY(16px)}.rise-enter-to,.rise-leave-from{opacity:1;transform:translateY(0)}' });
    const reveal = page.locator('.deck-stage .slide.is-active .reveal-test');
    assert.equal(await reveal.getAttribute('data-reveal-state'), 'exited');
    await page.evaluate(async () => {
      await window.DeckElements.ready();
      window.savedAnnotation = document.querySelector('.deck-stage .slide.is-active rough-notation svg');
      window.savedChart = document.querySelector('.deck-stage .slide.is-active deck-chart svg');
      const note = document.createElement('rough-notation');
      note.textContent = 'Revealed annotation';
      document.querySelector('.slide.is-active .reveal-test').append(note);
    });
    await page.keyboard.press('ArrowRight');
    assert.equal(await reveal.getAttribute('data-reveal-state'), 'entering');
    assert.match(await reveal.getAttribute('class'), /rise-enter-active/);
    assert.equal(await reveal.evaluate(node => getComputedStyle(node).transitionDuration), '0.18s, 0.24s');
    await page.waitForFunction(() => document.querySelector('.slide.is-active .reveal-test').dataset.revealState === 'entered');
    assert.doesNotMatch(await reveal.getAttribute('class'), /rise-enter/);
    await page.evaluate(() => window.DeckElements.ready());
    assert.equal(await page.evaluate(() => window.savedAnnotation === document.querySelector('.deck-stage .slide.is-active rough-notation svg')), true, 'click reveals preserve existing SVG nodes');
    assert.equal(await page.evaluate(() => window.savedChart === document.querySelector('.deck-stage .slide.is-active deck-chart svg')), true, 'click reveals preserve existing chart SVG nodes');
    assert.equal(await reveal.locator('rough-notation svg').count(), 1, 'newly revealed annotations are drawn');
    await page.evaluate(async () => {
      const note = document.querySelector('.deck-stage .slide.is-active rough-notation');
      note.setAttribute('color', 'blue');
      await window.DeckElements.ready();
    });
    assert.equal(await page.evaluate(() => window.savedAnnotation === document.querySelector('.deck-stage .slide.is-active rough-notation svg')), false, 'attribute changes redraw annotations');
    const updated = await page.evaluate(async () => {
      const note = document.querySelector('.deck-stage .slide.is-active rough-notation');
      const before = note.querySelector('svg');
      note.querySelector('[data-rough-content]').textContent = 'Updated key point';
      await window.DeckElements.ready();
      const afterText = note.querySelector('svg');
      note.style.fontSize = '36px';
      await window.DeckElements.ready();
      const afterSize = note.querySelector('svg');
      await window.DeckElements.ready();
      return { text: before !== afterText, size: afterText !== afterSize, stable: afterSize === note.querySelector('svg') };
    });
    assert.deepEqual(updated, { text: true, size: true, stable: true });
    await reveal.locator('rough-notation').evaluate(node => node.remove());
    await page.keyboard.press('ArrowLeft');
    assert.equal(await reveal.getAttribute('data-reveal-state'), 'leaving');
    assert.equal(await reveal.evaluate(node => node.classList.contains('click-hidden')), false);
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('.slide.is-active .reveal-test').dataset.revealState === 'entered');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.keyboard.press('ArrowLeft');
    assert.equal(await reveal.getAttribute('data-reveal-state'), 'exited');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.keyboard.press('ArrowRight');
    await page.evaluate(() => window.__deck.go(1));
    assert.equal(await reveal.getAttribute('data-reveal-state'), 'entered');
    assert.doesNotMatch(await reveal.getAttribute('class'), /rise-(enter|leave)/);
    for (const width of [1280, 640, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(async () => { window.__deck.go(2); await window.__deck.ready(); });
      assert.equal(await reveal.getAttribute('data-reveal-state'), 'entered');
      assert.doesNotMatch(await reveal.getAttribute('class'), /rise-(enter|leave)/);
      const result = await page.evaluate(() => {
        const slide = document.querySelector('.deck-stage .slide.is-active');
        const icon = slide.querySelector('ph-icon[name="chart-bar"] svg');
        const note = slide.querySelector('rough-notation');
        const svg = note.querySelector('svg');
        const textBox = note.querySelector('span').getBoundingClientRect();
        const box = svg.getBoundingClientRect();
        return { paths: icon.querySelectorAll('path').length, color: getComputedStyle(icon).color, label: icon.getAttribute('aria-label'), notes: slide.querySelectorAll('svg.rough-annotation').length, ratio: box.width / textBox.width, delta: Math.abs(box.left - textBox.left) / textBox.width, warning: !!slide.querySelector('[data-element-warning]'), highlightBehind: slide.querySelector('rough-notation[type="highlight"]').firstElementChild.tagName.toLowerCase() === 'svg' };
      });
      assert.ok(result.paths > 0);
      assert.equal(result.color, 'rgb(37, 99, 235)');
      assert.equal(result.label, 'Chart');
      assert.equal(result.notes, 2);
      assert.ok(result.ratio > 0.9 && result.ratio < 1.4, JSON.stringify(result));
      assert.ok(result.delta < 0.2, JSON.stringify(result));
      assert.equal(result.warning, true);
      assert.equal(result.highlightBehind, true);
      assert.equal(await page.locator('.deck-stage .slide.is-active deck-diagram').getAttribute('data-diagram-state'), 'ready');
      assert.equal(await page.locator('.deck-stage .slide.is-active deck-chart').getAttribute('data-chart-state'), 'ready');
      assert.ok(await page.locator('.deck-stage .slide.is-active deck-chart svg path').count());
      assert.ok(await page.locator('.deck-stage .slide.is-active deck-diagram svg text').count());
      assert.equal(await page.locator('.deck-stage .slide.is-active deck-diagram foreignObject').count(), 0);
      assert.equal(await page.locator('.deck-stage .slide.is-active deck-poll .deck-audience-heading h2').textContent(), 'Choose a priority');
      assert.equal(await page.locator('.deck-stage .slide.is-active deck-poll .deck-audience-option').count(), 2);
      if (width === 1280 && !suffix && process.env.RUNTIME_ELEMENTS_SCREENSHOT) await page.screenshot({ path: process.env.RUNTIME_ELEMENTS_SCREENSHOT });
    }
    await page.evaluate(() => window.__deck.go(1));
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('.deck-stage .slide.xyz-in').count(), 1);
    assert.equal(await page.locator('.deck-stage .slide.xyz-out').count(), 1);
    const stagger = await page.locator('.deck-stage .slide.xyz-in .xyz-test .xyz-nested').evaluateAll(nodes => nodes.map(node => ({ name: getComputedStyle(node).animationName, delay: parseFloat(getComputedStyle(node).animationDelay) })));
    assert.equal(stagger.length, 2);
    assert.match(stagger[0].name, /xyz/);
    assert.ok(stagger[1].delay > stagger[0].delay);
    await page.waitForTimeout(620);
    assert.equal(await page.locator('.deck-stage .slide.xyz-out').count(), 1, 'outgoing slide stays until last nested stagger completes');
    await page.waitForFunction(() => !document.querySelector('.deck-stage .xyz-in,.deck-stage .xyz-out'));
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.locator('.deck-stage .slide.xyz-in').count(), 1);
    await page.keyboard.press('ArrowRight');
    await page.evaluate(async () => { window.__deck.go(2); await window.__deck.ready(); });
    assert.equal(await page.locator('.deck-stage .xyz-in,.deck-stage .xyz-out').count(), 0);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(() => window.__deck.go(1));
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('.deck-stage .xyz-in,.deck-stage .xyz-out').count(), 0);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    assert.deepEqual(errors, []);
    for (const theme of ['light', 'dark', 'auto']) {
      await page.evaluate(async theme => {
        document.querySelector('.deck-stage .slide.is-active deck-diagram').setAttribute('theme', theme);
        await window.__deck.ready();
      }, theme);
      assert.equal(await page.locator('.deck-stage .slide.is-active deck-diagram').getAttribute('data-diagram-state'), 'ready');
    }
    for (const source of ['not a valid diagram', '%%{init: {securityLevel: "loose"}}%%\nflowchart LR\nA-->B', 'flowchart LR\nA-->B\nclick A "https://example.com"']) {
      await page.evaluate(async source => {
        const node = document.createElement('deck-diagram');
        node.textContent = source;
        document.querySelector('.deck-stage .slide.is-active').append(node);
        await window.__deck.ready();
      }, source);
      assert.equal(await page.locator('.deck-stage .slide.is-active deck-diagram').last().getAttribute('data-diagram-state'), 'error');
    }
    await page.close();
  }
});

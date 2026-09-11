import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { compileTailwind, refreshTailwind, createTailwindTool, TAILWIND_START, TAILWIND_END } from '../apps/server/dist/agent/tailwind.js';

function fixture() {
  const files = new Map([
    ['/deck.json', JSON.stringify({ slides: ['slides/01.html'] })],
    ['/theme.css', '.slide { width: 1280px; height: 720px; }\n'],
    ['/slides/01.html', '<section class="slide"><div id="layout" class="tw:flex tw:gap-[24px] tw:p-[32px] tw:w-[400px] tw:h-[160px] tw:box-border tw:bg-[#123456]"><span>A</span><span>B</span></div></section>'],
  ]);
  return {
    files,
    readFile: async (path) => { assert.ok(files.has(path), `Unexpected read: ${path}`); return Buffer.from(files.get(path)); },
    writeFile: async (path, content) => { assert.equal(path, '/theme.css'); files.set(path, content); return path; },
  };
}

test('Tailwind is opt-in, preserves custom CSS, refreshes classes, and is idempotent', async () => {
  const workspace = fixture();
  const original = workspace.files.get('/theme.css');
  assert.equal(await refreshTailwind(workspace), undefined);
  assert.equal(workspace.files.get('/theme.css'), original);
  const result = await createTailwindTool(workspace).execute('test', {});
  assert.equal(result.details.changed, true);
  assert.ok(workspace.files.get('/theme.css').startsWith(original));
  assert.match(workspace.files.get('/theme.css'), /gap: 24px/);
  assert.equal((await refreshTailwind(workspace)).changed, false);
  workspace.files.set('/slides/01.html', '<section class="tw:grid tw:gap-[48px]">Updated</section>');
  await refreshTailwind(workspace);
  assert.match(workspace.files.get('/theme.css'), /gap: 48px/);
  assert.doesNotMatch(workspace.files.get('/theme.css'), /gap: 24px/);
  assert.equal(workspace.files.get('/theme.css').split(TAILWIND_START).length, 2);
});

test('compiler does not load directives, plugins, imports, or unlisted files', async () => {
  const workspace = fixture();
  workspace.files.set('/slides/not-in-manifest.html', '<div class="tw:gap-[999px]">');
  workspace.files.set('/slides/01.html', '<section class="tw:flex">@import "/etc/passwd"; @plugin "not-installed"; @source "../../";</section>');
  await refreshTailwind(workspace, true);
  const css = workspace.files.get('/theme.css');
  assert.match(css, /display: flex/);
  assert.doesNotMatch(css, /passwd|not-installed|999px|@source|@plugin|@import/);
});

test('invalid manifests, broken markers, oversized input, and cancellation do not change CSS', async () => {
  for (const file of ['../secret.html', '/etc/passwd', 'slides/../secret.html', 'uploads/ref.html']) {
    const workspace = fixture();
    const before = workspace.files.get('/theme.css');
    workspace.files.set('/deck.json', JSON.stringify({ slides: [file] }));
    await assert.rejects(refreshTailwind(workspace, true), /slide paths/);
    assert.equal(workspace.files.get('/theme.css'), before);
  }
  for (const markers of [TAILWIND_START, TAILWIND_END, TAILWIND_END + TAILWIND_START, TAILWIND_START + TAILWIND_START + TAILWIND_END]) {
    const workspace = fixture();
    workspace.files.set('/theme.css', markers);
    await assert.rejects(refreshTailwind(workspace, true), /Invalid managed/);
    assert.equal(workspace.files.get('/theme.css'), markers);
  }
  assert.throws(() => compileTailwind(['x'.repeat(6 * 1024 * 1024)]), /exceeds/);
  const controller = new AbortController();
  const pending = compileTailwind(['<div class="tw:flex">'], controller.signal);
  controller.abort();
  await assert.rejects(pending, /canceled/);
});

test('compiled utilities render with exact geometry and no browser-side Tailwind runtime', async () => {
  const workspace = fixture();
  await refreshTailwind(workspace, true);
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const requests = [];
    page.on('request', (request) => requests.push(request.url()));
    await page.setContent(`<style>${workspace.files.get('/theme.css')}</style>${workspace.files.get('/slides/01.html')}`);
    const geometry = await page.locator('#layout').evaluate((element) => {
      const style = getComputedStyle(element);
      return { display: style.display, gap: style.gap, padding: style.padding, width: element.getBoundingClientRect().width, height: element.getBoundingClientRect().height, background: style.backgroundColor };
    });
    assert.deepEqual(geometry, { display: 'flex', gap: '24px', padding: '32px', width: 400, height: 160, background: 'rgb(18, 52, 86)' });
    assert.equal(await page.locator('script').count(), 0);
    assert.deepEqual(requests, []);
  } finally { await browser.close(); }
});

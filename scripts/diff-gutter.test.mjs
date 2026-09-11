import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Diff, Hunk } from 'react-diff-view';
import { chromium } from 'playwright';
import { diffModel } from '../apps/web/src/components/diffModel.js';

test('unified diffs have one visible gutter with correct old/new numbers; split is unchanged', async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const vendor = await readFile('node_modules/react-diff-view/style/index.css', 'utf8');
  const custom = await readFile('apps/web/src/components/DiffViewer.css', 'utf8');
  const model = diffModel(['@@ -10,3 +20,4 @@', ' before', '-old', '+new', '+extra', ' after']);
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    for (const viewType of ['unified', 'split']) {
      const markup = renderToStaticMarkup(createElement(Diff, {
        className: 'deck-diff', viewType, diffType: 'modify', hunks: model.hunks,
      }, hunks => hunks.map((hunk, key) => createElement(Hunk, { hunk, key }))));
      await page.setContent(`<style>${vendor}\n${custom}</style>${markup}`);
      const rows = await page.locator('.diff-line').evaluateAll(nodes => nodes.map(node => ({
        numbers: [...node.querySelectorAll('.diff-gutter')].filter(cell => getComputedStyle(cell).display !== 'none').map(cell => cell.textContent),
        codeLeft: node.querySelector('.diff-code').getBoundingClientRect().left,
      })));
      if (viewType === 'unified') {
        assert.deepEqual(rows.map(row => row.numbers), [['20'], ['11'], ['21'], ['22'], ['23']]);
        assert.equal(new Set(rows.map(row => row.codeLeft)).size, 1, 'all code rows align');
      } else {
        assert.ok(rows.every(row => row.numbers.length === 2));
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    }
  }
});

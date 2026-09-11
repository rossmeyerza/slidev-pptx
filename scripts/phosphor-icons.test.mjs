import test from 'node:test';
import assert from 'node:assert/strict';
import { icons } from '@phosphor-icons/core';
import { searchIcons, getIconSvg } from '../apps/server/dist/agent/phosphorIcons.js';
import { createWorkspaceTools } from '../apps/server/dist/agent/piAgentRuntime.js';

test('icon search supports names, tags, and bounded results', () => {
  assert.equal(searchIcons('chart-bar').names[0], 'chart-bar');
  assert.ok(searchIcons('security').total > 0);
  assert.equal(searchIcons('').names.length, 40);
  assert.equal(searchIcons('').total, icons.length);
  assert.deepEqual(searchIcons('no-such-phosphor-icon'), { total: 0, names: [] });
});

test('every catalog icon resolves to a self-contained licensed duotone SVG', async () => {
  for (const { name } of icons) {
    const svg = await getIconSvg(name);
    assert.match(svg, /^<svg /, name);
    assert.match(svg, /viewBox="0 0 256 256"/, name);
    assert.match(svg, /Copyright .* Phosphor Icons/, name);
    assert.match(svg, /Permission is hereby granted/, name);
    assert.match(svg, /width="48" height="48"/, name);
    assert.doesNotMatch(svg, /<(script|image|use)\b/, name);
  }
  assert.match(await getIconSvg('chart-bar'), /opacity="0.2"/);
});

test('icon lookup rejects paths and unknown names', async () => {
  for (const name of ['../LICENSE', '../../.env', '/etc/passwd', 'chart-bar.svg', 'ChartBar', 'not-an-icon', '']) {
    await assert.rejects(getIconSvg(name), /Unknown Phosphor icon/);
  }
});

test('deck agents get read-only icon tools without Bash or network access', async () => {
  const tools = createWorkspaceTools('/nonexistent-deck');
  assert.ok(!tools.some((tool) => tool.name === 'bash'));
  const search = tools.find((tool) => tool.name === 'search_icons');
  const get = tools.find((tool) => tool.name === 'get_icon');
  assert.ok(JSON.parse((await search.execute('test', { query: 'chart-bar' })).content[0].text).names.includes('chart-bar'));
  assert.match((await get.execute('test', { name: 'chart-bar' })).content[0].text, /<svg /);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileChangeDiff } from '../apps/server/dist/agent/toolDiff.js';
import { createWorkspaceTools } from '../apps/server/dist/agent/piAgentRuntime.js';
import { toolPresentation, readableToolValue } from '../apps/web/src/features/workbench/toolPresentation.js';

test('file diffs count additions, removals, unchanged lines, and large previews', () => {
  const diff = fileChangeDiff('one\ntwo\n', 'one\nthree\nfour\n');
  assert.equal(diff.added, 2);
  assert.equal(diff.removed, 1);
  assert.ok(diff.lines.includes('-two'));
  assert.ok(diff.lines.includes('+three'));
  assert.equal(fileChangeDiff('same', 'same').added, 0);
  assert.equal(fileChangeDiff('', 'a\nb\n').added, 2);
  assert.equal(fileChangeDiff('x'.repeat(2_000_001), '').available, false);
  assert.equal(fileChangeDiff('', 'a\n'.repeat(600)).truncated, true);
});

test('write and edit tools save actual before-and-after metadata', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'deckhand-tool-display-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const tools = createWorkspaceTools(root);
  const write = tools.find(tool => tool.name === 'write_file');
  const edit = tools.find(tool => tool.name === 'edit_file');
  const created = await write.execute('1', { path: '/theme.css', content: 'a\nb\n' });
  assert.equal(created.details.diff.added, 2);
  const replaced = await write.execute('2', { path: '/theme.css', content: 'a\nc\n' });
  assert.equal(replaced.details.diff.added, 1);
  assert.equal(replaced.details.diff.removed, 1);
  const edited = await edit.execute('3', { path: '/theme.css', oldText: 'c', newText: 'd' });
  assert.ok(edited.details.diff.lines.includes('-c'));
  assert.ok(edited.details.diff.lines.includes('+d'));
  await assert.rejects(edit.execute('4', { path: '/theme.css', oldText: 'missing', newText: 'e' }));
});

test('saved and live results are readable and failed writes do not claim a diff', () => {
  const tool = { name: 'write_file', status: 'complete', input: { path: '/theme.css' }, output: { details: { diff: { available: true, added: 1, removed: 0 } }, content: [{ type: 'text', text: 'Wrote /theme.css' }] } };
  assert.equal(toolPresentation(tool).title, 'Write /theme.css');
  assert.equal(toolPresentation(tool).diff.added, 1);
  assert.equal(toolPresentation({ ...tool, status: 'failed' }).diff, null);
  assert.equal(readableToolValue({ content: [{ type: 'text', text: 'line one\nline two' }] }), 'line one\nline two');
  assert.equal(readableToolValue({ content: [{ type: 'text', text: '{"names":["chart-bar","check"]}' }] }), 'names: chart-bar\ncheck');
});

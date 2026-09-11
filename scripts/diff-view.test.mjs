import test from 'node:test';
import assert from 'node:assert/strict';
import { diffModel } from '../apps/web/src/components/diffModel.js';

test('HTML diff preserves line numbers and provides syntax tokens', () => {
  const model = diffModel(['@@ -4,1 +4,1 @@', '-<h1>Old</h1>', '+<h1>New</h1>'], 'slides/01.html');
  assert.equal(model.hunks[0].changes[0].lineNumber, 4);
  assert.match(JSON.stringify(model.tokens), /"tag"/);
});
test('CSS diff highlights selectors and properties', () => {
  const model = diffModel(['@@ -1,1 +1,1 @@', '-h1 { color: red; }', '+h1 { color: blue; }'], 'theme.css');
  assert.match(JSON.stringify(model.tokens), /"selector"/);
  assert.match(JSON.stringify(model.tokens), /"property"/);
});
test('truncated previews do not fabricate missing lines', () => {
  const model = diffModel(['@@ -0,0 +1,600 @@', '+one', '+two'], 'notes.txt');
  assert.equal(model.hunks[0].changes.length, 2);
});
test('empty changes and no-newline markers are supported', () => {
  assert.equal(diffModel([], 'a.css').hunks.length, 0);
  const model = diffModel(['@@ -1,1 +1,1 @@', '-a', '\\ No newline at end of file', '+b', '\\ No newline at end of file']);
  assert.equal(model.hunks[0].changes.length, 2);
});

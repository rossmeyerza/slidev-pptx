import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChatService } from '../apps/server/dist/decks/chat.js';
import { loadConfig } from '../apps/server/dist/core/config.js';

const user = (text) => ({ role: 'user', content: text, timestamp: 1000 });
const assistant = (content) => ({ role: 'assistant', content, timestamp: 2000, stopReason: 'stop' });
async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'deckhand-chat-display-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const config = loadConfig({ DECKHAND_DATA_DIR: dataDir });
  return { config, chat: new ChatService(config) };
}

test('structured final replies remain visible after saving and reloading', async (t) => {
  const { config, chat } = await fixture(t);
  await chat.appendSessionMessages('deck-test', [user('Improve slide two'), assistant([{ type: 'text', text: JSON.stringify({ summary: 'Improved the layout.', changedFiles: ['/slides/02.html'] }) }])]);
  const messages = await new ChatService(config).list('deck-test');
  assert.equal(messages.length, 2);
  assert.equal(messages[1].content, 'Improved the layout.\n\nChanged: /slides/02.html');
});

test('all tool calls and results, intermediate text, and thinking survive reload', async (t) => {
  const { config, chat } = await fixture(t);
  const entries = [user('Update the deck')];
  for (let index = 0; index < 25; index++) {
    entries.push(assistant([{ type: 'thinking', thinking: 'Check the slide layout.' }, { type: 'text', text: `Step ${index}` }, { type: 'toolCall', id: `call-${index}`, name: 'read_file', arguments: { path: `/slides/${index}.html` } }]));
    entries.push({ role: 'toolResult', toolCallId: `call-${index}`, toolName: 'read_file', content: [{ type: 'text', text: `Output ${index}` }], details: { path: `/slides/${index}.html` }, isError: index === 3, timestamp: 2500 });
  }
  entries.push(assistant([{ type: 'text', text: 'Complete. '.repeat(1000) }]));
  await chat.appendSessionMessages('deck-test', entries);
  const messages = await new ChatService(config).list('deck-test');
  assert.equal(messages.length, 27);
  assert.equal(messages[1].thinking, 'Check the slide layout.');
  assert.equal(messages[4].tools[0].status, 'failed');
  assert.equal(messages[25].tools[0].output.content[0].text, 'Output 24');
  assert.equal(messages.at(-1).content.length, 10000);
});

test('model compaction does not remove visible conversation history', async (t) => {
  const { chat } = await fixture(t);
  await chat.appendSessionMessages('deck-test', [user('Earlier request'), assistant([{ type: 'text', text: 'Earlier response' }])]);
  await chat.appendCompaction('deck-test', 'Model-only summary', 2);
  await chat.appendSessionMessages('deck-test', [user('New request'), assistant([{ type: 'text', text: 'New response' }])]);
  assert.deepEqual((await chat.list('deck-test')).map((message) => message.content), ['Earlier request', 'Earlier response', 'New request', 'New response']);
  const model = await chat.loadSessionMessages('deck-test');
  assert.equal(model.length, 3);
  assert.match(model[0].content, /Model-only summary/);
});

test('ordinary answers containing JSON are not replaced by a summary fragment', async (t) => {
  const { chat } = await fixture(t);
  const text = 'Example: {"summary":"example"}. This is an explanation, not an edit result.';
  await chat.appendSessionMessages('deck-test', [assistant([{ type: 'text', text }])]);
  assert.equal((await chat.list('deck-test'))[0].content, text);
});

test('failed turns stay visible without treating rolled-back tool edits as model state', async (t) => {
  const { chat } = await fixture(t);
  await chat.appendFailedSessionMessages('deck-test', [user('Try this edit'), assistant([{ type: 'toolCall', id: 'failed-tool', name: 'write_file', arguments: { path: '/theme.css', content: 'attempted' } }]), { role: 'toolResult', toolCallId: 'failed-tool', toolName: 'write_file', content: [{ type: 'text', text: 'Wrote /theme.css' }], isError: false, timestamp: 2500 }], 'Provider error; edits were not saved');
  const messages = await chat.list('deck-test');
  assert.equal(messages[0].content, 'Try this edit');
  assert.equal(messages[1].tools[0].output.content[0].text, 'Wrote /theme.css');
  assert.match(messages[2].content, /Run did not complete/);
  assert.deepEqual(await chat.loadSessionMessages('deck-test'), []);
});

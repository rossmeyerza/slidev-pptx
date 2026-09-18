import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { loadConfig } from '../apps/server/dist/core/config.js';
import { ensureDataDirs } from '../apps/server/dist/core/storage.js';
import { DeckStore } from '../apps/server/dist/decks/decks.js';
import { initializeDeckHistory, commitDeckHistory, prepareDeckHistory, listDeckHistory, readHistoryFile, readHistoryContent, restoreDeckHistory } from '../apps/server/dist/decks/history.js';
import { shareVisitorUser } from '../apps/server/dist/api/access.js';
import { createExportInput } from '../apps/server/dist/export/exportInput.js';

const exec = promisify(execFile);
const alice = { id: 'user-alice', name: 'Alice Example', email: 'alice@example.test' };
const bob = { id: 'user-bob', name: 'Bob Example', email: 'bob@example.test' };

test('failed restore commit rolls back working content and leaves history unchanged', async (t) => {
  const { root } = await fixture(t);
  const first = (await listDeckHistory(root)).head;
  await fs.appendFile(path.join(root, 'theme.css'), '\n/* retain this version */');
  await commitDeckHistory(root, bob, 'Current version');
  const state = await listDeckHistory(root);
  const current = await fs.readFile(path.join(root, 'theme.css'));
  await fs.writeFile(path.join(root, '.git', 'refs', 'heads', 'main.lock'), 'simulate failure');
  await assert.rejects(restoreDeckHistory(root, first, state.revision, alice), /Git history failed/);
  assert.deepEqual(await fs.readFile(path.join(root, 'theme.css')), current);
  assert.equal((await listDeckHistory(root)).head, state.head);
  assert.equal((await listDeckHistory(root)).dirty, false);
});

test('version preview is immutable and restore adds history without resetting later commits', async (t) => {
  const { root, decks, deck } = await fixture(t);
  const initial = await listDeckHistory(root);
  const original = await readHistoryFile(root, initial.head, 'theme.css');
  await fs.appendFile(path.join(root, 'theme.css'), '\n/* New version */');
  const later = await commitDeckHistory(root, bob, 'Later design');
  assert.deepEqual(await readHistoryFile(root, initial.head, 'theme.css'), original);
  const current = await listDeckHistory(root);
  assert.equal(current.versions.length, 2);
  await assert.rejects(restoreDeckHistory(root, initial.head, initial.revision, alice), { statusCode: 409 });
  await restoreDeckHistory(root, initial.head, current.revision, alice);
  assert.deepEqual(await fs.readFile(path.join(root, 'theme.css')), original);
  assert.equal(await git(root, 'rev-list', '--count', 'HEAD'), '3');
  assert.equal(await git(root, 'rev-parse', 'HEAD^'), later);
  assert.equal((await listDeckHistory(root)).versions[0].kind, 'restore');
  const copy = await decks.create({ title: 'Version copy', ownerUserId: bob.id, actor: bob, content: await readHistoryContent(root, initial.head) });
  assert.equal(await git(decks.deckPath(copy.meta.id), 'rev-list', '--count', 'HEAD'), '1');
  assert.deepEqual(await fs.readFile(path.join(decks.deckPath(copy.meta.id), 'theme.css')), original);
});

test('unsaved file changes invalidate restore tokens; binary assets retain exact bytes', async (t) => {
  const { root } = await fixture(t);
  await fs.mkdir(path.join(root, 'assets'), { recursive: true });
  const binary = Buffer.from([0, 255, 32, 10, 0, 13]);
  await fs.writeFile(path.join(root, 'assets', 'test.bin'), binary);
  const sha = await commitDeckHistory(root, alice, 'Binary asset');
  assert.deepEqual(await readHistoryFile(root, sha, 'assets/test.bin'), binary);
  const before = await listDeckHistory(root);
  await fs.appendFile(path.join(root, 'theme.css'), '\n/* unsaved */');
  await assert.rejects(restoreDeckHistory(root, sha, before.revision, bob), { statusCode: 409 });
  assert.equal((await listDeckHistory(root)).dirty, true);
  await assert.rejects(readHistoryFile(root, sha, '../meta.json'), { statusCode: 404 });
  await assert.rejects(readHistoryFile(root, 'HEAD', 'theme.css'), { statusCode: 404 });
});
async function git(root, ...args) { return (await exec('git', ['-C', root, ...args])).stdout.trim(); }
async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'deckhand-history-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const config = loadConfig({ DECKHAND_DATA_DIR: dataDir, DEFAULT_SCAFFOLD: 'custom-html' });
  await ensureDataDirs(dataDir);
  const decks = new DeckStore(config);
  const deck = await decks.create({ title: 'History', ownerUserId: alice.id, actor: alice });
  return { config, decks, deck, root: decks.deckPath(deck.meta.id) };
}

test('new decks have an independent repository with an attributed content-only initial commit', async (t) => {
  const { root, config } = await fixture(t);
  assert.equal(await git(root, 'rev-parse', '--show-toplevel'), root);
  assert.equal(await git(root, 'branch', '--show-current'), 'main');
  assert.equal(await git(root, 'rev-list', '--count', 'HEAD'), '1');
  assert.equal(await git(root, 'log', '-1', '--format=%an <%ae>|%cn'), 'Alice Example <alice@example.test>|DeckHand');
  const files = await git(root, 'ls-tree', '-r', '--name-only', 'HEAD');
  assert.match(files, /deck.json/);
  assert.match(files, /theme.css/);
  assert.doesNotMatch(files, /meta.json|package.json|runtime.js|index.html|node_modules|uploads|\.git/);
  assert.equal(await git(root, 'status', '--porcelain'), '');
  const input = await createExportInput(config.dataDir, randomUUID(), root, path.join(config.repoRoot, 'runtime'));
  await assert.rejects(fs.access(path.join(input.deckDir, '.git')));
});

test('commits track changed content, requester identity, stable user ID, and run ID; no-op makes no commit', async (t) => {
  const { root } = await fixture(t);
  assert.equal(await commitDeckHistory(root, bob, 'No change'), undefined);
  await fs.appendFile(path.join(root, 'theme.css'), '\n.slide { color: red; }');
  const first = await commitDeckHistory(root, bob, 'Update colors', { runId: 'run-bob' });
  assert.match(first, /^[a-f0-9]{40}$/);
  assert.equal(await git(root, 'log', '-1', '--format=%an <%ae>'), 'Bob Example <bob@example.test>');
  assert.match(await git(root, 'log', '-1', '--format=%B'), /DeckHand-User-Id: user-bob\nDeckHand-Change: agent\nDeckHand-Run-Id: run-bob/);
  await fs.appendFile(path.join(root, 'theme.css'), '\n.slide { color: blue; }');
  await commitDeckHistory(root, alice, 'Update colors again');
  assert.equal(await git(root, 'log', '-2', '--format=%an'), 'Alice Example\nBob Example');
  assert.equal(await git(root, 'status', '--porcelain'), '');
});

test('shared edits use the captured visitor identity, not the owner', async (t) => {
  const { root } = await fixture(t);
  const visitor = shareVisitorUser({ id: 'visitor-123', name: 'Client Example', email: 'client@example.test', createdAt: new Date().toISOString() });
  await fs.appendFile(path.join(root, 'theme.css'), '\n.slide { color: green; }');
  await commitDeckHistory(root, visitor, 'Client edit');
  assert.equal(await git(root, 'log', '-1', '--format=%an <%ae>'), 'Client Example <client@example.test>');
  assert.match(await git(root, 'log', '-1', '--format=%B'), /DeckHand-User-Id: share:visitor-123/);
});

test('duplicates start fresh history and external changes use the supplied user identity', async (t) => {
  const { root, decks, deck } = await fixture(t);
  await fs.appendFile(path.join(root, 'theme.css'), '\n/* manual change */');
  await prepareDeckHistory(root, bob);
  assert.equal(await git(root, 'log', '-1', '--format=%an'), 'Bob Example');
  assert.match(await git(root, 'log', '-1', '--format=%B'), /DeckHand-Change: external/);
  const copy = await decks.duplicate(deck.meta.id, bob.id, bob);
  const copyRoot = decks.deckPath(copy.meta.id);
  assert.equal(await git(copyRoot, 'rev-list', '--count', 'HEAD'), '1');
  assert.equal(await git(copyRoot, 'log', '-1', '--format=%an'), 'Bob Example');
  assert.notEqual(await git(copyRoot, 'rev-parse', 'HEAD'), await git(root, 'rev-parse', 'HEAD'));
});

test('old workspaces get a baseline without changing an existing unmanaged repository', async (t) => {
  const { root } = await fixture(t);
  const legacy = path.join(root, 'legacy');
  await fs.mkdir(legacy);
  await fs.writeFile(path.join(legacy, 'deck.json'), '{"slides":[]}');
  await prepareDeckHistory(legacy);
  assert.equal(await git(legacy, 'rev-list', '--count', 'HEAD'), '1');
  assert.equal(await git(legacy, 'log', '-1', '--format=%an'), 'DeckHand');
  const unmanaged = path.join(root, 'unmanaged');
  await fs.mkdir(unmanaged);
  await git(unmanaged, 'init');
  await assert.rejects(initializeDeckHistory(unmanaged), /unmanaged/);
});

test('history excludes private files, rejects content symlinks, and never executes hooks or filters', async (t) => {
  const { root } = await fixture(t);
  await fs.mkdir(path.join(root, '.git', 'hooks'), { recursive: true });
  const hook = path.join(root, '.git', 'hooks', 'pre-commit');
  await fs.writeFile(hook, '#!/bin/sh\ntouch HOOK_RAN\n');
  await fs.chmod(hook, 0o755);
  await git(root, 'config', 'filter.danger.clean', 'touch FILTER_RAN');
  await fs.writeFile(path.join(root, '.gitattributes'), '* filter=danger');
  await fs.mkdir(path.join(root, 'uploads'), { recursive: true });
  await fs.writeFile(path.join(root, 'uploads', 'private.txt'), 'private');
  await fs.mkdir(path.join(root, 'assets'), { recursive: true });
  await fs.writeFile(path.join(root, 'assets', '.env'), 'secret');
  await fs.writeFile(path.join(root, 'assets', 'visible.txt'), 'public');
  await commitDeckHistory(root, bob, 'Asset change');
  assert.doesNotMatch(await git(root, 'ls-tree', '-r', '--name-only', 'HEAD'), /private|\.env|gitattributes/);
  await assert.rejects(fs.access(path.join(root, 'HOOK_RAN')));
  await assert.rejects(fs.access(path.join(root, 'FILTER_RAN')));
  await fs.symlink(path.join(root, 'uploads', 'private.txt'), path.join(root, 'assets', 'link.txt'));
  const head = await git(root, 'rev-parse', 'HEAD');
  await assert.rejects(commitDeckHistory(root, bob, 'Unsafe asset'), /symbolic link/);
  assert.equal(await git(root, 'rev-parse', 'HEAD'), head);
});

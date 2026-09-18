import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { chromium } from 'playwright';
import { loadConfig } from '../apps/server/dist/core/config.js';
import { ensureDataDirs } from '../apps/server/dist/core/storage.js';
import { DeckStore } from '../apps/server/dist/decks/decks.js';
import { AuthService } from '../apps/server/dist/auth/auth.js';
import { CollaboratorService } from '../apps/server/dist/decks/collaborators.js';
import { commitDeckHistory, listDeckHistory } from '../apps/server/dist/decks/history.js';
import { createApiRouter } from '../apps/server/dist/api/routes.js';
import { sendError } from '../apps/server/dist/core/http.js';

test('history HTTP access, preview, stale restore, locks, copies, and browser runtime', { timeout: 30000 }, async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'deckhand-history-api-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const config = loadConfig({ DECKHAND_DATA_DIR: dataDir, DEFAULT_SCAFFOLD: 'custom-html', AUTH_DEV_LINK: 'true' });
  await ensureDataDirs(dataDir);
  const auth = new AuthService(config);
  const users = {};
  for (const name of ['owner', 'viewer', 'editor', 'outsider']) {
    const invite = await auth.inviteUser({ email: `${name}@example.test`, name, role: 'employee', createdByUserId: 'test' });
    const login = await auth.consumeToken(new URL(invite.inviteUrl).searchParams.get('token'));
    users[name] = { ...login.user, cookie: `deckhand_session=${login.sessionToken}` };
  }
  const decks = new DeckStore(config);
  const deck = await decks.create({ title: 'History API', ownerUserId: users.owner.id, actor: users.owner });
  const root = decks.deckPath(deck.meta.id);
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'deck.json'), 'utf8'));
  const slidePath = path.join(root, manifest.slides[0]);
  await fs.writeFile(slidePath, (await fs.readFile(slidePath, 'utf8')).replace('</section>', '<div style="position:absolute;top:32px;left:32px"><ph-icon name="chart-bar"></ph-icon><rough-notation>History annotation</rough-notation><deck-diagram style="width:500px;height:200px">flowchart LR\n A --> B</deck-diagram></div></section>'));
  await commitDeckHistory(root, users.owner, 'Add declarative elements');
  const first = (await listDeckHistory(root)).head;
  const original = await fs.readFile(path.join(root, 'theme.css'), 'utf8');
  await fs.appendFile(path.join(root, 'theme.css'), '\n/* current content */');
  await commitDeckHistory(root, users.editor, 'Latest edit');
  const collaborators = new CollaboratorService(config);
  await collaborators.upsert({ deckId: deck.meta.id, userId: users.viewer.id, role: 'viewer' });
  await collaborators.upsert({ deckId: deck.meta.id, userId: users.editor.id, role: 'editor' });
  const router = createApiRouter(config);
  const server = http.createServer(async (req, res) => {
    try { if (!await router.handle(req, res)) { res.writeHead(404); res.end(); } }
    catch (error) { sendError(res, error); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const base = `${origin}/api/decks/${deck.meta.id}/history`;
  const request = (name, suffix = '', body) => fetch(base + suffix, { method: body ? 'POST' : 'GET', headers: { cookie: users[name].cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  assert.equal((await fetch(base)).status, 401);
  assert.equal((await request('outsider')).status, 403);
  const history = await (await request('viewer')).json();
  assert.equal(history.canEdit, false);
  assert.equal(history.versions.length, 3);
  assert.equal((await request('viewer', `/${first}/restore`, { revision: history.revision })).status, 403);
  assert.equal((await request('viewer', `/${first}/copy`, { title: 'Denied' })).status, 403);
  assert.equal((await request('viewer', `/${first}/preview/theme.css`)).status, 200);
  assert.equal(await (await request('viewer', `/${first}/preview/theme.css`)).text(), original);
  assert.equal((await request('outsider', `/${first}/preview/theme.css`)).status, 403);
  assert.equal((await request('viewer', `/HEAD/preview/theme.css`)).status, 404);
  assert.equal((await request('viewer', `/${first}/preview/.git/config`)).status, 404);
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    await context.addCookies([{ name: 'deckhand_session', value: users.viewer.cookie.split('=')[1], url: origin }]);
    const page = await context.newPage();
    const response = await page.goto(`${base}/${first}/preview/index.html`);
    assert.match(response.headers()['content-security-policy'], /script-src 'sha256-/);
    await page.waitForFunction(() => window.__deck?.count > 0);
    await page.evaluate(() => window.__deck.ready());
    assert.ok(await page.locator('[data-stage] .slide.is-active ph-icon svg').count());
    assert.ok(await page.locator('[data-stage] .slide.is-active rough-notation svg').count());
    assert.equal(await page.locator('[data-stage] .slide.is-active deck-diagram').getAttribute('data-diagram-state'), 'ready');
    assert.ok(await page.locator('[data-stage] .slide').count());
  } finally { await browser.close(); }
  const copied = await (await request('editor', `/${first}/copy`, { title: 'Independent version' })).json();
  assert.notEqual(copied.id, deck.meta.id);
  assert.equal(copied.ownerUserId, users.editor.id);
  assert.deepEqual(copied.shares, []);
  assert.deepEqual(await collaborators.list(copied.id), []);
  const copyHead = (await listDeckHistory(decks.deckPath(copied.id))).head;
  assert.equal((await request('editor', `/${copyHead}/preview/theme.css`)).status, 404);
  assert.equal((await request('viewer', '/checkpoint', {})).status, 403);
  const checkpointHead = (await listDeckHistory(root)).head;
  const visualCss = `${await fs.readFile(path.join(root, 'theme.css'), 'utf8')}\n/* visual edit */`;
  const deferredSave = await fetch(`${origin}/api/decks/${deck.meta.id}/files/content`, {
    method: 'PUT',
    headers: { cookie: users.editor.cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ path: 'theme.css', content: visualCss, deferHistory: true }),
  });
  assert.equal(deferredSave.status, 200);
  assert.equal((await listDeckHistory(root)).head, checkpointHead);
  assert.equal((await listDeckHistory(root)).dirty, true);
  const checkpoint = await request('editor', '/checkpoint', {});
  assert.equal(checkpoint.status, 200);
  assert.equal((await checkpoint.json()).committed, true);
  const checkpointHistory = await listDeckHistory(root);
  assert.equal(checkpointHistory.versions[0].author, 'editor');
  assert.equal(checkpointHistory.versions[0].summary, 'Visual edits');
  assert.equal(checkpointHistory.versions[0].kind, 'external');
  assert.equal(checkpointHistory.dirty, false);
  const manualSave = await fetch(`${origin}/api/decks/${deck.meta.id}/files/content`, {
    method: 'PUT',
    headers: { cookie: users.editor.cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ path: 'theme.css', content: `${visualCss}\n/* manual file edit */` }),
  });
  assert.equal(manualSave.status, 200);
  assert.equal((await manualSave.json()).committed, true);
  const manualHistory = await listDeckHistory(root);
  assert.equal(manualHistory.versions[0].author, 'editor');
  assert.equal(manualHistory.versions[0].summary, 'Edited theme.css');
  assert.equal(manualHistory.dirty, false);
  await decks.acquireEditLock(deck.meta.id, users.owner.id);
  assert.equal((await request('editor', `/${first}/restore`, { revision: history.revision })).status, 409);
  await decks.releaseEditLock(deck.meta.id, users.owner.id);
  await fs.appendFile(path.join(root, 'theme.css'), '\n/* unsaved */');
  assert.equal((await request('editor', `/${first}/restore`, { revision: history.revision })).status, 409);
  const latest = await (await request('editor')).json();
  assert.equal((await request('editor', `/${first}/restore`, { revision: latest.revision })).status, 200);
  assert.equal(await fs.readFile(path.join(root, 'theme.css'), 'utf8'), original);
  assert.equal((await listDeckHistory(root)).versions[0].author, 'editor');
});

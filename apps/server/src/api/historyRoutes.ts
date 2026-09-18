import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { contentType, sendJson } from '../core/http.js';
import { listDeckHistory, readHistoryFile, readHistoryContent, restoreDeckHistory, assertHistoryVersion, commitDeckHistory } from '../decks/history.js';
import { canAccessDeck, requireDeckAccess } from './access.js';
import { asObject, requiredString, optionalString } from './validation.js';
import { isAllowedRuntimeAsset, RUNTIME_SHELL_FILES } from './runtimeFiles.js';
import { formatDeck } from './deckResponses.js';
import type { ApiServices } from './services.js';

export function registerHistoryRoutes({ router, auth, decks, collaborators, runtimeShellDir, runtimeEvents, shares, chat }: ApiServices) {
  router.add('GET', '/api/decks/:id/history', async (req, res) => {
    const { user } = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, user, 'view');
    const offset = Number(req.urlObject.searchParams.get('offset') ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000) throw Object.assign(new Error('Invalid history offset'), { statusCode: 400 });
    const deck = await decks.get(req.params.id);
    sendJson(res, 200, {
      ...await listDeckHistory(decks.deckPath(req.params.id), offset),
      canEdit: await canAccessDeck(decks, collaborators, req.params.id, user, 'edit'),
      lockedByOther: Boolean(deck.meta.activeEditorUserId && deck.meta.activeEditorUserId !== user.id),
    });
  });

  router.add('POST', '/api/decks/:id/history/checkpoint', async (req, res) => {
    const { user } = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, user, 'edit');
    await decks.requireEditLock(req.params.id, user.id);
    const sha = await commitDeckHistory(decks.deckPath(req.params.id), user, 'Visual edits', { kind: 'external' });
    sendJson(res, 200, { committed: Boolean(sha), sha });
  });

  router.add('GET', '/api/decks/:id/history/:sha/preview/*file', async (req, res) => {
    const { user } = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, user, 'view');
    const root = decks.deckPath(req.params.id);
    await assertHistoryVersion(root, req.params.sha);
    const file = req.params.file;
    if (!isAllowedRuntimeAsset(file) || file !== path.posix.normalize(file)) throw Object.assign(new Error('Version asset not found'), { statusCode: 404 });
    let data = RUNTIME_SHELL_FILES.has(file) ? await fs.readFile(path.join(runtimeShellDir, file)) : await readHistoryFile(root, req.params.sha, file);
    if (file === 'index.html') {
      const script = await fs.readFile(path.join(runtimeShellDir, 'runtime.js'), 'utf8');
      const hash = createHash('sha256').update(script).digest('base64');
      data = Buffer.from(data.toString('utf8').replace('<script src="./runtime.js"></script>', () => `<script>${script}</script>`));
      // Only the platform runtime can execute. Historical content cannot run
      // inline handlers or load its own scripts, forms, frames, or base URL.
      res.setHeader('content-security-policy', `default-src 'none'; script-src 'sha256-${hash}'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`);
    }
    res.writeHead(200, { 'content-type': contentType(file), 'content-length': data.length, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' });
    res.end(data);
  });

  router.add('POST', '/api/decks/:id/history/:sha/restore', async (req, res) => {
    const { user } = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, user, 'edit');
    await decks.requireEditLock(req.params.id, user.id);
    const body = asObject(req.body);
    await restoreDeckHistory(decks.deckPath(req.params.id), req.params.sha, requiredString(body.revision, 'revision'), user);
    const manifest = JSON.parse(await fs.readFile(path.join(decks.deckPath(req.params.id), 'deck.json'), 'utf8'));
    await decks.updateMeta(req.params.id, { ...(typeof manifest.title === 'string' ? { title: manifest.title } : {}) });
    runtimeEvents.emit(req.params.id);
    sendJson(res, 200, await formatDeck(await decks.get(req.params.id), await shares.sharesForDeck(req.params.id), chat, decks));
  });

  router.add('POST', '/api/decks/:id/history/:sha/copy', async (req, res) => {
    const { user } = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, user, 'edit');
    const source = await decks.get(req.params.id);
    const content = await readHistoryContent(decks.deckPath(req.params.id), req.params.sha);
    const body = asObject(req.body);
    const deck = await decks.create({ title: optionalString(body.title) ?? `Copy of ${source.meta.title}`, scaffold: 'custom-html', ownerUserId: user.id, actor: user, content });
    sendJson(res, 201, await formatDeck(deck, [], chat, decks));
  });
}

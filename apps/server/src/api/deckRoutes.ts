import path from "node:path";
import { sendInlineFile, sendJson } from "../core/http.js";
import { promises as fs } from "node:fs";

import { decksVisibleToUser, requireDeckAccess } from './access.js';
import { formatDeck, runtimePreview, formatShare, normalizeDraftDeckUrl, normalizePublishedDeckUrl, formatCollaborators } from './deckResponses.js';
import { recordInstruction, targetedInstruction } from './instructions.js';
import { sendSse } from './runtimeEvents.js';
import { asObject, resolveCollaboratorUser, optionalString, optionalPositiveInt, requiredString } from './validation.js';
import type { ApiServices } from './services.js';
import { agentRunConfig } from '../agent/agent.js';
import { commitDeckHistory } from '../decks/history.js';

export function registerDeckRoutes(services: ApiServices): void {
  const { config, decks, shares, collaborators, chat, agentRuns, auth, adminTools, runtimeEvents, router } = services;

  router.add('GET', '/api/decks', async (req, res) => {
    const context = await auth.requireUser(req);
    const items = await Promise.all((await decksVisibleToUser(decks, collaborators, context.user)).map(async (deck) => ({
      ...deck,
      previewUrl: normalizeDraftDeckUrl(deck.id, deck.draftUrl),
      thumbnailUrl: `/api/decks/${encodeURIComponent(deck.id)}/thumbnail?v=${encodeURIComponent(deck.updatedAt)}`,
      publishedUrl: normalizePublishedDeckUrl(deck.id, deck.publishUrl),
      shares: (await shares.sharesForDeck(deck.id)).map(formatShare),
    })));
    sendJson(res, 200, { decks: items });
  });

  router.add('GET', '/api/scaffolds', async (req, res) => {
    const context = await auth.requireUser(req);
    sendJson(res, 200, { scaffolds: await decks.listScaffolds({ userRole: context.user.role }) });
  });

  router.add('GET', '/api/scaffolds/:key/thumbnail', async (req, res) => {
    const context = await auth.requireUser(req);
    await decks.assertScaffoldAvailable(req.params.key, context.user.role);
    const file = await decks.scaffoldThumbnail(req.params.key);
    res.setHeader('cache-control', 'public, max-age=300');
    await sendInlineFile(res, file);
  });

  router.add('GET', '/api/scaffolds/:key/layouts/:slide/thumbnail', async (req, res) => {
    const context = await auth.requireUser(req);
    await decks.assertScaffoldAvailable(req.params.key, context.user.role);
    const file = await decks.scaffoldLayoutThumbnail(req.params.key, Number(req.params.slide));
    res.setHeader('cache-control', 'public, max-age=300');
    await sendInlineFile(res, file);
  });

  router.add('GET', '/api/decks/:id/thumbnail', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'view');
    const file = await decks.deckThumbnail(req.params.id);
    const etag = `"${path.basename(file, '.png')}"`;
    res.setHeader('cache-control', 'private, no-cache');
    res.setHeader('etag', etag);
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304);
      res.end();
      return;
    }
    await sendInlineFile(res, file);
  });

  router.add('POST', '/api/decks', async (req, res) => {
    const context = await auth.requireUser(req);
    const body = asObject(req.body);
    await decks.assertScaffoldAvailable(optionalString(body.scaffold) ?? config.scaffoldKey, context.user.role);
    const deck = await decks.create({
      title: optionalString(body.title),
      scaffold: optionalString(body.scaffold),
      ownerUserId: context.user.id,
      actor: context.user,
    });
    sendJson(res, 201, await formatDeck(deck, await shares.sharesForDeck(deck.meta.id), chat, decks));
  });

  router.add('GET', '/api/decks/:id', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'view');
    const deck = await decks.get(req.params.id);
    sendJson(res, 200, await formatDeck(deck, await shares.sharesForDeck(req.params.id), chat, decks));
  });

  router.add('GET', '/api/decks/:id/agent-context', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    const deck = await decks.get(req.params.id);
    const runConfig = agentRunConfig(config, context.user, deck);
    const includeDeck = context.user.role === 'admin' || deck.meta.ownerUserId === context.user.id;
    sendJson(res, 200, {
      model: runConfig.model,
      roleScope: runConfig.roleScope,
      managedByAdmin: true,
      usage: await agentRuns.summarize(deck.meta.id, context.user.id, includeDeck),
    });
  });

  router.add('PUT', '/api/decks/:id', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    await decks.requireEditLock(req.params.id, context.user.id);
    const body = asObject(req.body);
    const deck = await decks.update(req.params.id, {
      title: optionalString(body.title),
    });
    await commitDeckHistory(decks.deckPath(req.params.id), context.user, 'Updated deck details', { kind: 'external' });
    runtimeEvents.emit(deck.meta.id);
    sendJson(res, 200, await formatDeck(deck, await shares.sharesForDeck(req.params.id), chat, decks));
  });

  router.add('POST', '/api/decks/:id/duplicate', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    const deck = await decks.duplicate(req.params.id, context.user.id, context.user);
    sendJson(res, 201, await formatDeck(deck, [], chat, decks));
  });

  router.add('POST', '/api/decks/:id/template', async (req, res) => {
    const context = await auth.requireAdmin(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    const body = asObject(req.body);
    const scaffold = await decks.saveAsTemplate(req.params.id, {
      name: requiredString(body.name, 'name'),
      description: optionalString(body.description),
    });
    sendJson(res, 201, { scaffold });
  });

  router.add('GET', '/api/decks/:id/files', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'view');
    sendJson(res, 200, { files: await decks.deckFiles(req.params.id) });
  });

  router.add('GET', '/api/decks/:id/files/content', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'view');
    const requestedPath = req.urlObject.searchParams.get('path') ?? '';
    sendJson(res, 200, { path: requestedPath, content: await decks.readDeckFile(req.params.id, requestedPath) });
  });

  router.add('PUT', '/api/decks/:id/files/content', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    await decks.requireEditLock(req.params.id, context.user.id);
    const body = asObject(req.body);
    const requestedPath = requiredString(body.path, 'path');
    if (typeof body.content !== 'string') throw Object.assign(new Error('content is required'), { statusCode: 400 });
    await decks.writeEditableFile(req.params.id, requestedPath, body.content);
    let sha: string | undefined;
    if (body.deferHistory !== true) {
      sha = await commitDeckHistory(decks.deckPath(req.params.id), context.user, `Edited ${requestedPath}`, { kind: 'external' });
    }
    runtimeEvents.emit(req.params.id, [requestedPath]);
    sendJson(res, 200, { ok: true, committed: Boolean(sha), sha });
  });

  router.add('POST', '/api/decks/:id/instructions', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    await decks.requireEditLock(req.params.id, context.user.id);
    const deck = await recordInstruction(config, decks, chat, agentRuns, req.params.id, asObject(req.body), context.user);
    runtimeEvents.emit(deck.meta.id);
    sendJson(res, 200, await formatDeck(deck, await shares.sharesForDeck(req.params.id), chat, decks));
  });

  router.add('POST', '/api/decks/:id/revert', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    await decks.requireEditLock(req.params.id, context.user.id);
    const body = asObject(req.body);
    await decks.revertToSnapshot(req.params.id, optionalString(body.snapshotId));
    await commitDeckHistory(decks.deckPath(req.params.id), context.user, 'Reverted the last agent change', { kind: 'external' });
    await chat.append(req.params.id, [{ role: 'agent', content: 'Reverted the last agent change.', createdAt: new Date().toISOString() }]);
    const deck = await decks.get(req.params.id);
    runtimeEvents.emit(req.params.id);
    sendJson(res, 200, await formatDeck(deck, await shares.sharesForDeck(req.params.id), chat, decks));
  });

  router.add('POST', '/api/decks/:id/assets', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    await decks.requireEditLock(req.params.id, context.user.id);
    const body = asObject(req.body);
    const requestedName = requiredString(body.filename, 'filename').replaceAll('\\', '/');
    const filename = path.posix.basename(requestedName);
    const extension = path.extname(filename).slice(1).toLowerCase();
    const videoExtensions = ['mp4', 'webm', 'ogv', 'ogg'];
    if (!['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ttf', 'otf', 'woff', 'woff2', ...videoExtensions].includes(extension)) {
      throw Object.assign(new Error('Unsupported asset type'), { statusCode: 400 });
    }
    const encoded = requiredString(body.contentBase64, 'contentBase64');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
      throw Object.assign(new Error('Invalid base64 asset content'), { statusCode: 400 });
    }
    const data = Buffer.from(encoded, 'base64');
    const limit = videoExtensions.includes(extension) ? 20 * 1024 * 1024 : 8 * 1024 * 1024;
    if (data.length > limit) throw Object.assign(new Error(`Asset exceeds the ${limit / 1024 / 1024} MB limit`), { statusCode: 413 });
    const assetsDir = path.join(decks.deckPath(req.params.id), 'assets');
    await fs.mkdir(assetsDir, { recursive: true });
    const stem = path.basename(filename, path.extname(filename));
    let finalName = filename;
    for (let suffix = 1; await fs.access(path.join(assetsDir, finalName)).then(() => true).catch(() => false); suffix += 1) {
      finalName = `${stem}-${suffix}.${extension}`;
    }
    await fs.writeFile(path.join(assetsDir, finalName), data, { flag: 'wx' });
    const relativePath = `assets/${finalName}`;
    await decks.updateMeta(req.params.id, {});
    if (body.deferHistory !== true) {
      await commitDeckHistory(decks.deckPath(req.params.id), context.user, `Added ${relativePath}`, { kind: 'external' });
    }
    runtimeEvents.emit(req.params.id, [relativePath]);
    sendJson(res, 201, { path: relativePath });
  });

  router.add('POST', '/api/decks/:id/uploads', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    await decks.requireEditLock(req.params.id, context.user.id);
    const body = asObject(req.body);
    const requestedName = requiredString(body.filename, 'filename').replaceAll('\\', '/');
    const filename = path.posix.basename(requestedName);
    if (!filename || filename.includes('\0') || Buffer.byteLength(filename, 'utf8') > 255 || filename.startsWith('.') || filename === '..' || filename === '.') {
      throw Object.assign(new Error('Invalid upload filename'), { statusCode: 400 });
    }
    const encoded = requiredString(body.contentBase64, 'contentBase64');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
      throw Object.assign(new Error('Invalid base64 upload content'), { statusCode: 400 });
    }
    const data = Buffer.from(encoded, 'base64');
    if (data.length > 20 * 1024 * 1024) throw Object.assign(new Error('Upload exceeds the 20 MB limit'), { statusCode: 413 });
    const uploadsDir = path.join(decks.deckPath(req.params.id), 'uploads');
    await fs.mkdir(uploadsDir, { recursive: true });
    const extension = path.extname(filename);
    const stem = path.basename(filename, extension);
    let finalName = filename;
    for (let suffix = 1; await fs.access(path.join(uploadsDir, finalName)).then(() => true).catch(() => false); suffix += 1) {
      finalName = `${stem}-${suffix}${extension}`;
    }
    await fs.writeFile(path.join(uploadsDir, finalName), data, { flag: 'wx' });
    const relativePath = `uploads/${finalName}`;
    sendJson(res, 201, { path: relativePath, size: data.length });
  });

  router.add('POST', '/api/decks/:id/chat', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    await decks.requireEditLock(req.params.id, context.user.id);
    const deck = await recordInstruction(config, decks, chat, agentRuns, req.params.id, asObject(req.body), context.user);
    runtimeEvents.emit(deck.meta.id);
    sendJson(res, 200, await formatDeck(deck, await shares.sharesForDeck(req.params.id), chat, decks));
  });

  router.add('POST', '/api/decks/:id/messages', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    await decks.requireEditLock(req.params.id, context.user.id);
    const body = asObject(req.body);
    const instruction = optionalString(body.instruction) ?? optionalString(body.message) ?? '';
    await targetedInstruction(decks, await decks.get(req.params.id), body.targetSlide, instruction.trim());
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    });
    try {
      sendSse(res, 'status', { status: 'running' });
      const deck = await recordInstruction(config, decks, chat, agentRuns, req.params.id, body, context.user, (event, data) => {
        sendSse(res, event, data);
        if (event === 'file_activity' && data && typeof data === 'object' && typeof (data as { path?: unknown }).path === 'string') {
          runtimeEvents.emit(req.params.id, [(data as { path: string }).path.replace(/^\/+/, '')]);
        }
      });
      runtimeEvents.emit(deck.meta.id);
      sendSse(res, 'done', { deck: await formatDeck(deck, await shares.sharesForDeck(req.params.id), chat, decks) });
    } catch (error) {
      sendSse(res, 'error', { error: error instanceof Error ? error.message : 'Instruction failed' });
    } finally {
      res.end();
    }
  });

  router.add('GET', '/api/decks/:id/runs', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'view');
    const runs = (await agentRuns.list(req.params.id)).map(({ actorId: _actorId, actorName: _actorName, actorType: _actorType, usage: _usage, ...run }) => run);
    sendJson(res, 200, { runs });
  });

  router.add('POST', '/api/decks/:id/runs/:runId/cancel', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    await decks.requireEditLock(req.params.id, context.user.id);
    const run = await agentRuns.cancel(req.params.runId, req.params.id);
    sendJson(res, 200, { run });
  });

  router.add('POST', '/api/decks/:id/lock', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    const meta = await decks.acquireEditLock(req.params.id, context.user.id);
    const deck = await decks.get(meta.id);
    sendJson(res, 200, await formatDeck(deck, await shares.sharesForDeck(req.params.id), chat, decks));
  });

  router.add('DELETE', '/api/decks/:id/lock', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'view');
    const meta = await decks.releaseEditLock(req.params.id, context.user.id);
    const deck = await decks.get(meta.id);
    sendJson(res, 200, await formatDeck(deck, await shares.sharesForDeck(req.params.id), chat, decks));
  });

  router.add('POST', '/api/decks/:id/live', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'view');
    await decks.get(req.params.id);
    sendJson(res, 200, { preview: runtimePreview(req.params.id) });
  });

  router.add('POST', '/api/decks/:id/admin-tools/components', async (req, res) => {
    const context = await auth.requireAdmin(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    const body = asObject(req.body);
    const file = await adminTools.createComponent(req.params.id, {
      name: requiredString(body.name, 'name'),
      source: optionalString(body.source),
    });
    runtimeEvents.emit(req.params.id);
    sendJson(res, 201, { file });
  });

  router.add('POST', '/api/decks/:id/admin-tools/layouts', async (req, res) => {
    const context = await auth.requireAdmin(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    const body = asObject(req.body);
    const file = await adminTools.createLayout(req.params.id, {
      name: requiredString(body.name, 'name'),
      source: optionalString(body.source),
    });
    runtimeEvents.emit(req.params.id);
    sendJson(res, 201, { file });
  });

  router.add('POST', '/api/decks/:id/admin-tools/dependencies', async (req, res) => {
    const context = await auth.requireAdmin(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    const body = asObject(req.body);
    const dependency = await adminTools.addDependency(req.params.id, {
      name: requiredString(body.name, 'name'),
      version: optionalString(body.version),
      install: body.install === true,
    });
    runtimeEvents.emit(req.params.id);
    sendJson(res, 200, { dependency });
  });

  router.add('POST', '/api/decks/:id/admin-tools/restart-preview', async (req, res) => {
    const context = await auth.requireAdmin(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'view');
    runtimeEvents.emit(req.params.id);
    sendJson(res, 200, { ok: true });
  });

  router.add('DELETE', '/api/decks/:id', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    await decks.delete(req.params.id);
    sendJson(res, 200, { ok: true });
  });

  router.add('POST', '/api/decks/:id/share', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    const body = asObject(req.body);
    const enabled = typeof body.enabled === 'boolean' ? body.enabled : true;
    const share = await shares.share(req.params.id, {
      enabled,
      name: optionalString(body.name),
      email: optionalString(body.email),
      permission: body.permission === 'edit' ? 'edit' : 'view',
      password: optionalString(body.password),
      createdByUserId: context.user.id,
      expiresInDays: optionalPositiveInt(body.expiresInDays, 'expiresInDays'),
    });
    sendJson(res, 200, { share: formatShare(share) });
  });

  router.add('POST', '/api/decks/:id/shares', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    const body = asObject(req.body);
    const share = await shares.share(req.params.id, {
      name: optionalString(body.name),
      email: optionalString(body.email),
      permission: body.permission === 'edit' ? 'edit' : 'view',
      password: optionalString(body.password),
      createdByUserId: context.user.id,
      expiresInDays: optionalPositiveInt(body.expiresInDays, 'expiresInDays'),
    });
    sendJson(res, 200, { share: formatShare(share) });
  });

  router.add('DELETE', '/api/decks/:id/shares/:shareId', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    await shares.revoke(req.params.id, req.params.shareId);
    sendJson(res, 200, { ok: true });
  });

  router.add('GET', '/api/decks/:id/shares/:shareId/visitors', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'view');
    const share = await shares.shareForDeckById(req.params.id, req.params.shareId);
    sendJson(res, 200, { visitors: await shares.visitorsForShare(share.token) });
  });

  router.add('GET', '/api/decks/:id/collaborators', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    sendJson(res, 200, { collaborators: await formatCollaborators(auth, await collaborators.list(req.params.id)) });
  });

  router.add('POST', '/api/decks/:id/collaborators', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    const body = asObject(req.body);
    const user = await resolveCollaboratorUser(auth, body);
    if (user.id === context.user.id) {
      throw Object.assign(new Error('You already own or can edit this deck'), { statusCode: 400 });
    }
    const collaborator = await collaborators.upsert({
      deckId: req.params.id,
      userId: user.id,
      role: body.role === 'viewer' ? 'viewer' : 'editor',
    });
    sendJson(res, 200, { collaborator: (await formatCollaborators(auth, [collaborator]))[0] });
  });

  router.add('DELETE', '/api/decks/:id/collaborators/:userId', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    await collaborators.remove(req.params.id, req.params.userId);
    sendJson(res, 200, { ok: true });
  });

  router.add('POST', '/api/decks/:id/publish', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    const body = asObject(req.body);
    const publish = await shares.publish(req.params.id, optionalString(body.channel) ?? 'local');
    const deck = await decks.get(req.params.id);
    sendJson(res, 200, { publish, deck: await formatDeck(deck, await shares.sharesForDeck(req.params.id), chat, decks) });
  });

}

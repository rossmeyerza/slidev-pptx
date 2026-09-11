import path from "node:path";
import { sendInlineFile } from "../core/http.js";

import { requireDeckAccess } from './access.js';
import { sendRuntimeFile, runtimeRequestPath } from './runtimeFiles.js';
import type { ApiServices } from './services.js';

export function registerRuntimeRoutes(services: ApiServices): void {
  const { config, decks, collaborators, auth, runtimeEvents, runtimeShellDir, router } = services;

  router.add('GET', '/vendor/halfmoon/halfmoon.min.css', async (_req, res) => {
    await sendInlineFile(res, path.join(config.repoRoot, 'node_modules', 'halfmoon', 'css', 'halfmoon.min.css'));
  });

  router.add('GET', '/api/decks/:id/runtime/events', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'view');
    runtimeEvents.register(req.params.id, res);
  });

  router.add('GET', '/runtime/:id', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'view');
    res.writeHead(302, { location: `/runtime/${encodeURIComponent(req.params.id)}/#/1` });
    res.end();
  });

  router.add('GET', '/runtime/:id/', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'view');
    await sendRuntimeFile(res, runtimeShellDir, decks.deckPath(req.params.id), 'index.html');
  });

  router.add('GET', '/runtime/:id/*path', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'view');
    await sendRuntimeFile(res, runtimeShellDir, decks.deckPath(req.params.id), runtimeRequestPath(req.params.path));
  });

}

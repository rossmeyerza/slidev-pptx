import { sendFile, sendJson } from "../core/http.js";

import { requireDeckAccess } from './access.js';
import { asObject, optionalString, optionalExportFormat, assertDownloadable } from './validation.js';
import type { ApiServices } from './services.js';

export function registerExportRoutes(services: ApiServices): void {
  const { decks, collaborators, exports, auth, router } = services;

  router.add('POST', '/api/decks/:id/export', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'view');
    const body = asObject(req.body);
    const job = await exports.start(req.params.id, {
      format: optionalExportFormat(body.format),
      mode: optionalString(body.mode),
    });
    sendJson(res, 202, { export: job });
  });

  router.add('POST', '/api/decks/:id/export/pptx', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'view');
    const body = asObject(req.body);
    const job = await exports.start(req.params.id, {
      format: 'pptx',
      mode: optionalString(body.mode),
    });
    sendJson(res, 202, { export: job });
  });

  router.add('GET', '/api/exports/:id', async (req, res) => {
    const context = await auth.requireUser(req);
    const job = await exports.get(req.params.id);
    await requireDeckAccess(decks, collaborators, job.deckId, context.user, 'view');
    sendJson(res, 200, job);
  });

  router.add('GET', '/api/exports/:id/download', async (req, res) => {
    const context = await auth.requireUser(req);
    const job = await exports.get(req.params.id);
    await requireDeckAccess(decks, collaborators, job.deckId, context.user, 'view');
    assertDownloadable(job);
    const extension = job.format === 'markdown' ? 'md' : job.format === 'pptx-native' ? 'pptx' : job.format;
    await sendFile(res, job.outputPath, `deck-${job.id}.${extension}`);
  });

}

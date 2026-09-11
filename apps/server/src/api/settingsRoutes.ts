import { sendJson } from "../core/http.js";
import { formatSettings } from "../decks/settings.js";

import { requireDeckAccess } from './access.js';
import { formatDeckAgentSettings, normalizeDeckAgentSettings, fetchModelProviderModels } from './deckResponses.js';
import { asObject, asOptionalObject, validateScaffoldSettings, optionalString } from './validation.js';
import type { ApiServices } from './services.js';

export function registerSettingsRoutes(services: ApiServices): void {
  const { config, decks, collaborators, auth, settings, router } = services;

  router.add('GET', '/api/agent/runtime', async (req, res) => {
    await auth.requireUser(req);
    sendJson(res, 200, {
      runtime: 'pi-agent-core',
      persistence: 'deckhand-chat-history',
      baseUrl: config.agent.baseUrl,
      memberModel: config.agent.memberModel,
      adminModel: config.agent.adminModel,
      sandbox: config.agent.sandbox,
    });
  });

  router.add('GET', '/api/admin/settings', async (req, res) => {
    await auth.requireAdmin(req);
    sendJson(res, 200, formatSettings(config, await settings.load()));
  });

  router.add('GET', '/api/admin/agent-models', async (req, res) => {
    await auth.requireAdmin(req);
    const baseUrl = optionalString(req.urlObject.searchParams.get('baseUrl') ?? undefined)?.trim().replace(/\/$/, '') || config.agent.baseUrl;
    const models = await fetchModelProviderModels(config, baseUrl);
    sendJson(res, 200, { baseUrl, models });
  });

  router.add('PATCH', '/api/admin/settings', async (req, res) => {
    await auth.requireAdmin(req);
    const body = asObject(req.body);
    const scaffoldSettings = asOptionalObject(body.scaffolds);
    await validateScaffoldSettings(decks, scaffoldSettings);
    const persisted = await settings.update({
      agent: asOptionalObject(body.agent),
      scaffolds: scaffoldSettings,
    });
    sendJson(res, 200, formatSettings(config, persisted));
  });

  router.add('GET', '/api/decks/:id/agent-settings', async (req, res) => {
    const context = await auth.requireAdmin(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'view');
    const deck = await decks.get(req.params.id);
    sendJson(res, 200, { agent: formatDeckAgentSettings(config, deck.meta.agent) });
  });

  router.add('PATCH', '/api/decks/:id/agent-settings', async (req, res) => {
    const context = await auth.requireAdmin(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    const body = asObject(req.body);
    const agent = normalizeDeckAgentSettings(config, asOptionalObject(body.agent));
    const meta = await decks.updateMeta(req.params.id, { agent });
    sendJson(res, 200, { agent: formatDeckAgentSettings(config, meta.agent) });
  });

}

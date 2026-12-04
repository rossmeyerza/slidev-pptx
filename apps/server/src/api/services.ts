import type { AppConfig } from "../core/types.js";
import { DeckStore } from "../decks/decks.js";
import { ExportService } from "../export/exporter.js";
import path from "node:path";
import { Router } from "../core/http.js";
import { ShareService } from "../decks/share.js";
import { AuthService } from "../auth/auth.js";
import { Mailer } from "../auth/mailer.js";
import type { PgPool } from "../db/db.js";
import { CollaboratorService } from "../decks/collaborators.js";
import { ChatService } from "../decks/chat.js";
import { AgentRunService } from "../agent/agentRuns.js";
import { SettingsService } from "../decks/settings.js";
import { AdminToolService } from "../decks/adminTools.js";
import { silentLogger, type ServiceLogger } from "../core/logger.js";
import { RateLimiter } from "../core/rateLimit.js";
import { withDeckOperation } from "../core/operations.js";

import { requireDeckAccess, requireShareEditVisitor, shareVisitorUser } from './access.js';
import { RuntimeEventHub } from './runtimeEvents.js';
import { AudienceInteractionService } from '../decks/audience.js';

export function createApiServices(config: AppConfig, pool: PgPool | null = null, logger: ServiceLogger = silentLogger) {
  const decks = new DeckStore(config, pool);
  const shares = new ShareService(config, decks, pool);
  const collaborators = new CollaboratorService(config, pool);
  const chat = new ChatService(config);
  const agentRuns = new AgentRunService(config, pool);
  const exports = new ExportService(config, decks, logger);
  const auth = new AuthService(config, pool);
  const mailer = new Mailer(config);
  const settings = new SettingsService(config);
  const adminTools = new AdminToolService(decks);
  const runtimeEvents = new RuntimeEventHub();
  const audience = new AudienceInteractionService(config);
  const loginRateLimiter = new RateLimiter(5, 15 * 60_000);
  const sharePasswordRateLimiter = new RateLimiter(10, 15 * 60_000);
  const runtimeShellDir = path.join(config.repoRoot, 'runtime');
  const router = new Router(async (req, res, handler) => {
    const pathname = req.urlObject.pathname;
    if (req.method !== 'GET' && req.params.id && pathname.startsWith('/api/decks/') && !['/cancel', '/live', '/restart-preview', '/audience/session'].some((suffix) => pathname.endsWith(suffix))) {
      const context = await auth.requireUser(req);
      await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'view');
      await withDeckOperation(decks.deckPath(req.params.id), () => Promise.resolve(handler(req, res)));
      return;
    }
    if (req.method === 'POST' && pathname.startsWith('/api/share/') && pathname.endsWith('/instructions')) {
      const { share, visitor } = await requireShareEditVisitor(shares, req);
      await withDeckOperation(decks.deckPath(share.deckId), async () => {
        await decks.requireEditLock(share.deckId, shareVisitorUser(visitor).id);
        await handler(req, res);
      });
      return;
    }
    await handler(req, res);
  });
  return { config, pool, decks, shares, collaborators, chat, agentRuns, exports, auth, mailer, settings, adminTools, runtimeEvents, audience, loginRateLimiter, sharePasswordRateLimiter, runtimeShellDir, router, logger };
}

export type ApiServices = ReturnType<typeof createApiServices>;

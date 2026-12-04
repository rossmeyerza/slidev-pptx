import type { AppConfig } from "../core/types.js";
import { Router } from "../core/http.js";
import type { PgPool } from "../db/db.js";
import { silentLogger, type ServiceLogger } from "../core/logger.js";

import { createApiServices } from './services.js';
import { registerAuthRoutes } from './authRoutes.js';
import { registerSettingsRoutes } from './settingsRoutes.js';
import { registerRuntimeRoutes } from './runtimeRoutes.js';
import { registerDeckRoutes } from './deckRoutes.js';
import { registerShareRoutes } from './shareRoutes.js';
import { registerExportRoutes } from './exportRoutes.js';
import { registerHistoryRoutes } from './historyRoutes.js';
import { registerAudienceRoutes } from './audienceRoutes.js';
import type { ApiServices } from './services.js';

/** Creates the API from domain route modules. */
export function createApiRouter(config: AppConfig, pool: PgPool | null = null, logger: ServiceLogger = silentLogger): Router {
  const services = createApiServices(config, pool, logger);
  return registerApiRoutes(services);
}

/** Registers routes on an existing service collection. */
export function registerApiRoutes(services: ApiServices): Router {
  registerAuthRoutes(services);
  registerSettingsRoutes(services);
  registerRuntimeRoutes(services);
  registerAudienceRoutes(services);
  registerDeckRoutes(services);
  registerHistoryRoutes(services);
  registerShareRoutes(services);
  registerExportRoutes(services);
  return services.router;
}

export { handleDeckHostRequest } from './runtimeFiles.js';

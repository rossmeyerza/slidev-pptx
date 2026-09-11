import type { AppConfig } from "../core/types.js";
import { DeckStore } from "../decks/decks.js";
import http from "node:http";
import type { ServerResponse } from "node:http";
import path from "node:path";
import { sendInlineFile, type JsonRequest } from "../core/http.js";
import { AuthService } from "../auth/auth.js";
import type { PgPool } from "../db/db.js";
import { CollaboratorService } from "../decks/collaborators.js";

import { requireDeckAccess } from './access.js';

export async function handleDeckHostRequest(
  config: AppConfig,
  pool: PgPool | null,
  req: http.IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  const deckId = deckIdFromHost(config, req.headers.host);
  if (!deckId) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;

  const urlObject = new URL(req.url ?? '/', 'http://localhost');
  const jsonReq = req as JsonRequest;
  jsonReq.params = { id: deckId };
  jsonReq.urlObject = urlObject;

  const auth = new AuthService(config, pool);
  const context = await auth.requireUser(jsonReq);
  const decks = new DeckStore(config, pool);
  const collaborators = new CollaboratorService(config, pool);
  await requireDeckAccess(decks, collaborators, deckId, context.user, 'view');

  await decks.get(deckId);
  await sendRuntimeFile(
    res,
    path.join(config.repoRoot, 'runtime'),
    decks.deckPath(deckId),
    urlObject.pathname.replace(/^\//, ''),
  );
  return true;
}

export function deckIdFromHost(config: AppConfig, hostHeader: string | undefined): string | undefined {
  if (!config.decksDomain || !hostHeader) return undefined;
  const host = hostHeader.split(':')[0]?.toLowerCase();
  const suffix = `.${config.decksDomain.toLowerCase()}`;
  if (!host || !host.endsWith(suffix)) return undefined;
  const deckId = host.slice(0, -suffix.length);
  if (!deckId || deckId.includes('.') || !/^[a-z0-9][a-z0-9-]*$/i.test(deckId)) return undefined;
  return deckId;
}

export function safeStaticPath(root: string, requestPath: string): string {
  const resolved = path.resolve(root, requestPath);
  const normalizedRoot = path.resolve(root);
  if (resolved !== normalizedRoot && !resolved.startsWith(`${normalizedRoot}${path.sep}`)) {
    throw Object.assign(new Error('Invalid static path'), { statusCode: 400 });
  }
  return resolved;
}

export const RUNTIME_SHELL_FILES = new Set(['index.html', 'runtime.js', 'runtime.css']);

export async function sendRuntimeFile(res: Parameters<typeof sendInlineFile>[0], shellDir: string, deckDir: string, requestPath: string): Promise<void> {
  const normalized = runtimeRequestPath(requestPath);
  if (!isAllowedRuntimeAsset(normalized)) {
    throw Object.assign(new Error('Runtime asset is not allowed'), { statusCode: 404 });
  }
  if (RUNTIME_SHELL_FILES.has(normalized)) {
    await sendInlineFile(res, path.join(shellDir, normalized));
    return;
  }
  await sendInlineFile(res, safeStaticPath(deckDir, normalized));
}

export function runtimeRequestPath(requestPath: string): string {
  const decoded = decodeURIComponent(requestPath || 'index.html').replace(/^\/+/, '');
  if (!decoded || decoded.endsWith('/')) return 'index.html';
  if (!path.posix.extname(decoded)) return 'index.html';
  return decoded;
}

export function isAllowedRuntimeAsset(requestPath: string): boolean {
  const normalized = path.posix.normalize(requestPath);
  if (normalized.startsWith('../') || normalized === '..' || path.posix.isAbsolute(normalized)) return false;
  const segments = normalized.split('/');
  if (segments.some((segment) => !segment || segment.startsWith('.'))) return false;
  if (segments.includes('node_modules') || segments.includes('dist')) return false;
  if (['meta.json', 'package.json', 'package-lock.json'].includes(path.posix.basename(normalized))) return false;
  return true;
}

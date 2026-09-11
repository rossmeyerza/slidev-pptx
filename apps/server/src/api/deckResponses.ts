import type { AppConfig, DeckAgentSettings, DeckCollaboratorRecord, ShareRecord } from "../core/types.js";
import { DeckStore } from "../decks/decks.js";
import { ShareService } from "../decks/share.js";
import { AuthService } from "../auth/auth.js";
import { agentApiKey, resolveAgentSandbox } from "../agent/agent.js";
import { ChatService } from "../decks/chat.js";
import { normalizeSandboxSettings } from "../decks/settings.js";

import { optionalString, optionalPositiveInt } from './validation.js';

export async function formatDeck(
  deck: Awaited<ReturnType<DeckStore['get']>>,
  deckShares: Awaited<ReturnType<ShareService['sharesForDeck']>>,
  chat: ChatService,
  decks: DeckStore,
) {
  const messages = await chat.list(deck.meta.id);
  return {
    ...deck.meta,
    markdown: deck.markdown,
    previewUrl: normalizeDraftDeckUrl(deck.meta.id, deck.meta.draftUrl),
    publishedUrl: normalizePublishedDeckUrl(deck.meta.id, deck.meta.publishUrl),
    shares: deckShares.map(formatShare),
    messages: messages.length ? messages : deck.meta.messages ?? [],
    agent: formatDeckAgentSettings(undefined, deck.meta.agent),
    pptx: deck.meta.pptx,
    snapshots: await decks.listSnapshots(deck.meta.id),
  };
}

export function runtimePreview(deckId: string) {
  return {
    deckId,
    url: `/runtime/${deckId}/#/1`,
    status: 'running',
    startedAt: new Date().toISOString(),
    lastActivityAt: Date.now(),
    restartAttempts: 0,
  };
}

export function formatDeckAgentSettings(config?: AppConfig, agent?: DeckAgentSettings) {
  const sandbox = resolveAgentSandbox(config?.agent.sandbox, agent?.sandbox);
  return {
    baseUrl: agent?.baseUrl ?? config?.agent.baseUrl ?? '',
    memberModel: agent?.memberModel ?? config?.agent.memberModel ?? '',
    adminModel: agent?.adminModel ?? config?.agent.adminModel ?? '',
    timeoutMs: agent?.timeoutMs ?? config?.agent.timeoutMs ?? undefined,
    sandbox,
    overrides: {
      baseUrl: Boolean(agent?.baseUrl),
      memberModel: Boolean(agent?.memberModel),
      adminModel: Boolean(agent?.adminModel),
      timeoutMs: Boolean(agent?.timeoutMs),
      sandbox: {
        enabled: Boolean(agent?.sandbox && 'enabled' in agent.sandbox),
        network: Boolean(agent?.sandbox && 'network' in agent.sandbox),
        python: Boolean(agent?.sandbox && 'python' in agent.sandbox),
        javascript: Boolean(agent?.sandbox && 'javascript' in agent.sandbox),
      },
    },
  };
}

export function normalizeDeckAgentSettings(config: AppConfig, value: Record<string, unknown> | undefined): DeckAgentSettings | undefined {
  if (!value) return undefined;
  const agent: DeckAgentSettings = {};
  const baseUrl = optionalString(value.baseUrl)?.trim().replace(/\/$/, '');
  if (baseUrl && baseUrl !== config.agent.baseUrl) agent.baseUrl = baseUrl;
  const memberModel = optionalString(value.memberModel)?.trim();
  if (memberModel && memberModel !== config.agent.memberModel) agent.memberModel = memberModel;
  const adminModel = optionalString(value.adminModel)?.trim();
  if (adminModel && adminModel !== config.agent.adminModel) agent.adminModel = adminModel;
  const timeoutMs = optionalPositiveInt(value.timeoutMs, 'timeoutMs');
  if (timeoutMs && timeoutMs !== config.agent.timeoutMs) agent.timeoutMs = timeoutMs;
  const sandbox = normalizeSandboxSettings(value.sandbox);
  if (sandbox) agent.sandbox = sandbox;
  return Object.keys(agent).length ? agent : undefined;
}

export async function fetchModelProviderModels(config: AppConfig, baseUrl: string): Promise<string[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(`${baseUrl.replace(/\/$/, '')}/models`, {
      signal: controller.signal,
      headers: {
        authorization: `Bearer ${agentApiKey(config)}`,
      },
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw Object.assign(new Error(`Model provider returned ${response.status}${text ? `: ${text.slice(0, 300)}` : ''}`), { statusCode: 502 });
    }
    const payload = await response.json() as { data?: Array<{ id?: unknown }>; models?: unknown[] };
    const candidates = Array.isArray(payload.data) ? payload.data : Array.isArray(payload.models) ? payload.models : [];
    return candidates
      .map((item) => (typeof item === 'string' ? item : typeof item === 'object' && item && 'id' in item ? String((item as { id: unknown }).id) : ''))
      .filter(Boolean)
      .sort((left, right) => left.localeCompare(right));
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw Object.assign(new Error('Model provider models request timed out'), { statusCode: 504 });
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export function formatShare(share: ShareRecord): ShareRecord {
  return { ...share, url: `/client/${share.token}` };
}

export function normalizeDraftDeckUrl(id: string, url?: string) {
  if (url?.startsWith('/runtime/') && url.includes('#/')) return url;
  return runtimeDeckUrl(id);
}

export function normalizePublishedDeckUrl(id: string, url?: string) {
  if (!url) return undefined;
  return runtimeDeckUrl(id);
}

export function runtimeDeckUrl(id: string) {
  return `/runtime/${id}/#/1`;
}

export async function formatCollaborators(auth: AuthService, records: DeckCollaboratorRecord[]) {
  const users = await auth.listUsers();
  const usersById = new Map(users.map((user) => [user.id, user]));
  return records.map((record) => {
    const user = usersById.get(record.userId);
    return {
      ...record,
      user: user ? {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        status: user.status,
      } : undefined,
    };
  });
}

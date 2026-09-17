import type { AssistantMessage, Message, Model } from '@earendil-works/pi-ai';
import type { AgentRunUsage } from '../core/types.js';

interface ProviderCost {
  costUsd: number;
  currency: string;
  estimated: boolean;
}

interface CostedCall {
  costUsd: number;
  source: 'provider' | 'catalog';
  estimated: boolean;
}

const providerModelCache = new Map<string, { expiresAt: number; value: { model: Model<'openai-completions'>; hasCatalogPricing: boolean } }>();

/**
 * Captures WPP cost metadata from OpenAI-compatible SSE responses.
 *
 * Pi keeps the standard token counts. WPP adds its chargeback amount under
 * usage.wpp_cost, which the generic OpenAI adapter does not retain.
 */
export class AgentUsageTracker {
  private readonly providerCosts = new Map<string, ProviderCost>();
  private readonly pending: Promise<void>[] = [];

  constructor(private readonly hasCatalogPricing: boolean) {}

  readonly fetch: typeof globalThis.fetch = async (input, init) => {
    const response = await globalThis.fetch(input, init);
    if (response.ok && response.body) {
      this.pending.push(this.capture(response.clone()).catch(() => undefined));
    }
    return response;
  };

  async summarize(messages: Message[]): Promise<AgentRunUsage> {
    await Promise.all(this.pending);
    const assistantMessages = messages.filter((message): message is AssistantMessage => message.role === 'assistant');
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let totalTokens = 0;
    let costUsd = 0;
    let costComplete = true;
    let estimated = false;
    const sources = new Set<'provider' | 'catalog'>();
    const responseModels = new Set<string>();

    for (const message of assistantMessages) {
      inputTokens += finiteNumber(message.usage.input);
      outputTokens += finiteNumber(message.usage.output);
      cacheReadTokens += finiteNumber(message.usage.cacheRead);
      cacheWriteTokens += finiteNumber(message.usage.cacheWrite);
      totalTokens += finiteNumber(message.usage.totalTokens);
      responseModels.add(message.responseModel || message.model);

      const cost = this.costForMessage(message);
      if (!cost) {
        if (message.usage.totalTokens > 0 || message.stopReason === 'error') costComplete = false;
        continue;
      }
      costUsd += cost.costUsd;
      estimated ||= cost.estimated;
      sources.add(cost.source);
    }

    const costSource = !costComplete
      ? 'unavailable'
      : sources.size > 1
        ? 'mixed'
        : sources.has('provider')
          ? 'provider'
          : sources.has('catalog')
            ? 'catalog'
            : 'unavailable';

    return {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      totalTokens,
      costUsd,
      costComplete,
      costSource,
      estimated,
      responseModels: [...responseModels],
    };
  }

  private costForMessage(message: AssistantMessage): CostedCall | undefined {
    const provider = message.responseId ? this.providerCosts.get(message.responseId) : undefined;
    if (provider && provider.currency === 'USD') {
      return { costUsd: provider.costUsd, source: 'provider', estimated: provider.estimated };
    }
    if (!this.hasCatalogPricing || !Number.isFinite(message.usage.cost.total)) return undefined;
    return { costUsd: message.usage.cost.total, source: 'catalog', estimated: true };
  }

  private async capture(response: Response): Promise<void> {
    const reader = response.body?.getReader();
    if (!reader) return;
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = this.consumeLines(buffer);
    }
    buffer += decoder.decode();
    this.consumeLines(`${buffer}\n`);
  }

  private consumeLines(value: string): string {
    const lines = value.split('\n');
    const remainder = lines.pop() ?? '';
    for (const line of lines) {
      const data = line.startsWith('data:') ? line.slice(5).trim() : '';
      if (!data || data === '[DONE]') continue;
      try {
        const payload = JSON.parse(data) as {
          id?: unknown;
          usage?: { wpp_cost?: { currency?: unknown; total_cost_usd?: unknown; actualCostIsEst?: unknown } };
        };
        const responseId = typeof payload.id === 'string' ? payload.id : '';
        const meta = payload.usage?.wpp_cost;
        if (!responseId || !meta || !Number.isFinite(meta.total_cost_usd)) continue;
        this.providerCosts.set(responseId, {
          costUsd: Number(meta.total_cost_usd),
          currency: typeof meta.currency === 'string' ? meta.currency : 'USD',
          estimated: meta.actualCostIsEst === true,
        });
      } catch {
        // Ignore non-JSON SSE lines and provider-specific events.
      }
    }
    return remainder;
  }
}

export function mergeAgentUsage(...values: Array<AgentRunUsage | undefined>): AgentRunUsage {
  const present = values.filter((value): value is AgentRunUsage => Boolean(value));
  const sources = new Set(present.map((value) => value.costSource).filter((source) => source !== 'unavailable'));
  const costComplete = present.every((value) => value.costComplete);
  return {
    inputTokens: sum(present, 'inputTokens'),
    outputTokens: sum(present, 'outputTokens'),
    cacheReadTokens: sum(present, 'cacheReadTokens'),
    cacheWriteTokens: sum(present, 'cacheWriteTokens'),
    totalTokens: sum(present, 'totalTokens'),
    costUsd: sum(present, 'costUsd'),
    costComplete,
    costSource: !costComplete ? 'unavailable' : sources.size > 1 ? 'mixed' : (sources.values().next().value ?? 'unavailable'),
    estimated: present.some((value) => value.estimated),
    responseModels: [...new Set(present.flatMap((value) => value.responseModels))],
  };
}

export async function loadProviderModel(
  id: string,
  baseUrl: string,
  apiKey: string,
): Promise<{ model: Model<'openai-completions'>; hasCatalogPricing: boolean }> {
  const fallback = modelFromMetadata(id, baseUrl);
  const cacheKey = `${baseUrl.replace(/\/$/, '')}:${id}`;
  const cached = providerModelCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    const response = await fetch(`${baseUrl.replace(/\/$/, '')}/models`, {
      signal: controller.signal,
      headers: { authorization: `Bearer ${apiKey}` },
    });
    if (!response.ok) return cacheProviderModel(cacheKey, { model: fallback, hasCatalogPricing: false });
    const payload = await response.json() as { data?: unknown[]; models?: unknown[] };
    const candidates = Array.isArray(payload.data) ? payload.data : Array.isArray(payload.models) ? payload.models : [];
    const metadata = candidates.find((candidate) => candidate && typeof candidate === 'object' && String((candidate as { id?: unknown }).id) === id);
    if (!metadata || typeof metadata !== 'object') return cacheProviderModel(cacheKey, { model: fallback, hasCatalogPricing: false });
    const record = metadata as Record<string, unknown>;
    const cost = normalizeCost(record.cost);
    return cacheProviderModel(cacheKey, {
      model: modelFromMetadata(id, baseUrl, record, cost),
      hasCatalogPricing: Boolean(cost),
    });
  } catch {
    return cacheProviderModel(cacheKey, { model: fallback, hasCatalogPricing: false });
  } finally {
    clearTimeout(timeout);
  }
}

function cacheProviderModel(key: string, value: { model: Model<'openai-completions'>; hasCatalogPricing: boolean }) {
  providerModelCache.set(key, { expiresAt: Date.now() + 5 * 60_000, value });
  return value;
}

function modelFromMetadata(
  id: string,
  baseUrl: string,
  metadata: Record<string, unknown> = {},
  cost?: Model<'openai-completions'>['cost'],
): Model<'openai-completions'> {
  const input = Array.isArray(metadata.input) && metadata.input.includes('image') ? ['text', 'image'] as const : ['text'] as const;
  return {
    id,
    name: typeof metadata.name === 'string' ? metadata.name : id,
    api: 'openai-completions',
    provider: 'deckhand-proxy',
    baseUrl: baseUrl.replace(/\/$/, ''),
    reasoning: metadata.reasoning !== false,
    input: [...input],
    cost: cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: positiveInteger(metadata.context_window) ?? 200_000,
    maxTokens: positiveInteger(metadata.max_tokens) ?? 32_000,
  };
}

function normalizeCost(value: unknown): Model<'openai-completions'>['cost'] | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const input = finiteOptional(record.input);
  const output = finiteOptional(record.output);
  const cacheRead = finiteOptional(record.cacheRead);
  const cacheWrite = finiteOptional(record.cacheWrite);
  if ([input, output, cacheRead, cacheWrite].some((amount) => amount === undefined)) return undefined;
  return { input: input!, output: output!, cacheRead: cacheRead!, cacheWrite: cacheWrite! };
}

function positiveInteger(value: unknown): number | undefined {
  return Number.isInteger(value) && Number(value) > 0 ? Number(value) : undefined;
}

function finiteOptional(value: unknown): number | undefined {
  return Number.isFinite(value) && Number(value) >= 0 ? Number(value) : undefined;
}

function finiteNumber(value: unknown): number {
  return Number.isFinite(value) ? Number(value) : 0;
}

function sum(values: AgentRunUsage[], key: keyof Pick<AgentRunUsage, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'totalTokens' | 'costUsd'>): number {
  return values.reduce((total, value) => total + value[key], 0);
}

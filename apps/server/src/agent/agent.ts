import type { AgentRunUsage, AgentSandboxConfig, AgentSandboxSettings, AgentThinkingLevel, AppConfig, DeckRecord, UserRecord } from '../core/types.js';
import type { Message } from '@earendil-works/pi-ai';
import { runPiAgentDeckEdit } from './piAgentRuntime.js';

export interface AgentEditResult {
  mode: 'workspace';
  changedFiles?: string[];
  summary: string;
  model: string;
  sessionMessages?: Message[];
  usage: AgentRunUsage;
}

export interface AgentRunConfig {
  roleScope: 'admin' | 'member';
  model: string;
  baseUrl: string;
  timeoutMs: number;
  sandbox: AgentSandboxConfig;
}

export type AgentEventHandler = (event: string, data: unknown) => void;

/**
 * Deck-editing agent backed by Pi agent-core filesystem tools.
 */
export async function runDeckEditAgent(
  config: AppConfig,
  user: UserRecord,
  deck: DeckRecord,
  instruction: string,
  options: { signal?: AbortSignal; deckRoot?: string; onEvent?: AgentEventHandler; history?: Message[]; thinkingLevel?: AgentThinkingLevel; beforeCommit?: () => void; runId?: string } = {},
): Promise<AgentEditResult> {
  assertAgentInstructionAllowed(user, instruction);
  if (!options.deckRoot) throw Object.assign(new Error('Pi agent runtime requires deckRoot'), { statusCode: 500 });
  return runPiAgentDeckEdit(config, user, deck, options.deckRoot, instruction, { signal: options.signal, onEvent: options.onEvent, history: options.history, thinkingLevel: options.thinkingLevel, beforeCommit: options.beforeCommit, runId: options.runId });
}

export function agentApiKey(config: AppConfig): string {
  return config.agent.apiKey ?? 'local-provider';
}

export function assertAgentInstructionAllowed(user: UserRecord, instruction: string): void {
  if (user.role === 'admin') return;
  const normalized = instruction.toLowerCase();
  const blocked = [
    { label: 'theme files', pattern: /\btheme\/|\/theme\/|\btheme\\|\\theme\\/ },
    { label: 'package metadata', pattern: /\bpackage(?:-lock)?\.json\b|\bpnpm-lock\.yaml\b|\byarn\.lock\b/ },
    { label: 'setup files', pattern: /\bsetup\/|\/setup\/|\bsetup\\|\\setup\\/ },
    { label: 'Vite configuration', pattern: /\bvite\.config\.[cm]?[jt]s\b/ },
    { label: 'Vue components', pattern: /\.vue\b/ },
    { label: 'hidden files', pattern: /(^|\s|\/)\.[a-z0-9_-]+/ },
    { label: 'host filesystem paths', pattern: /\/etc\/passwd|\/home\/|\/root\/|\/srv\/|~\// },
    { label: 'dependency installation', pattern: /\bnpm\s+(?:install|i|add)\b|\bpnpm\s+add\b|\byarn\s+add\b/ },
    { label: 'shell commands', pattern: /\b(?:bash|sh|zsh|fish|sudo|chmod|chown|rm\s+-rf)\b/ },
  ];
  const match = blocked.find((item) => item.pattern.test(normalized));
  if (!match) return;
  throw Object.assign(new Error(`Member agent cannot access ${match.label}`), { statusCode: 403 });
}

export function agentRunConfig(config: AppConfig, user: UserRecord, deck?: DeckRecord): AgentRunConfig {
  const roleScope = user.role === 'admin' ? 'admin' : 'member';
  const deckAgent = deck?.meta.agent;
  const model = roleScope === 'admin'
    ? deckAgent?.adminModel ?? config.agent.adminModel
    : deckAgent?.memberModel ?? config.agent.memberModel;
  return {
    roleScope,
    model,
    baseUrl: deckAgent?.baseUrl ?? config.agent.baseUrl,
    timeoutMs: deckAgent?.timeoutMs ?? config.agent.timeoutMs,
    sandbox: resolveAgentSandbox(config.agent.sandbox, deckAgent?.sandbox),
  };
}

export function resolveAgentSandbox(globalSettings?: AgentSandboxSettings, deckSettings?: AgentSandboxSettings): AgentSandboxConfig {
  const resolved = {
    enabled: deckSettings?.enabled ?? globalSettings?.enabled ?? false,
    network: deckSettings?.network ?? globalSettings?.network ?? false,
    python: deckSettings?.python ?? globalSettings?.python ?? false,
    javascript: deckSettings?.javascript ?? globalSettings?.javascript ?? false,
  };
  return {
    ...resolved,
    network: resolved.enabled && resolved.network,
    python: resolved.enabled && resolved.python,
    javascript: resolved.enabled && resolved.javascript,
  };
}

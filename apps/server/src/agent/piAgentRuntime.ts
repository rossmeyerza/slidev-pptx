import crypto from 'node:crypto';
import { fileChangeDiff } from './toolDiff.js';
import { createIconTools } from './phosphorIcons.js';
import { createTailwindTool, refreshTailwind } from './tailwind.js';
import { prepareDeckHistory, commitDeckHistory } from '../decks/history.js';
import { withDeckOperation } from '../core/operations.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Agent, type AgentTool, type StreamFn } from '@earendil-works/pi-agent-core';
import { streamSimple as streamOpenAICompletions } from '@earendil-works/pi-ai/compat';
import { Type, type AssistantMessage, type Context, type Model, type Message, type TextContent } from '@earendil-works/pi-ai';
import { Bash, InMemoryFs, type BashExecResult, type CommandName } from 'just-bash';
import type { AgentSandboxConfig, AgentThinkingLevel, AppConfig, DeckRecord, UserRecord } from '../core/types.js';
import { agentApiKey, agentRunConfig } from './agent.js';
import { AgentUsageTracker, loadProviderModel } from './usage.js';
import type { AgentRunUsage } from '../core/types.js';

export interface PiAgentEditResult {
  mode: 'workspace';
  changedFiles?: string[];
  summary: string;
  model: string;
  sessionMessages?: Message[];
  usage: AgentRunUsage;
}

export type PiAgentEventHandler = (event: string, data: unknown) => void;

export interface PiAgentCompaction {
  messages: Message[];
  summary: string;
  coveredMessageCount: number;
  usage: AgentRunUsage;
}

const readFileParameters = Type.Object({
  path: Type.String({ description: 'Virtual path, for example /slides/01-title.html' }),
});
const writeFileParameters = Type.Object({
  path: Type.String({ description: 'Editable virtual path' }),
  content: Type.String({ description: 'Complete file content' }),
});
const editFileParameters = Type.Object({
  path: Type.String({ description: 'Editable virtual path' }),
  oldText: Type.String({ description: 'Exact text to replace' }),
  newText: Type.String({ description: 'Replacement text' }),
});
const directoryParameters = Type.Object({
  path: Type.Optional(Type.String({ description: 'Virtual directory path' })),
});
const globParameters = Type.Object({
  pattern: Type.String({ description: 'Glob pattern, for example /slides/*.html' }),
});
const grepParameters = Type.Object({
  pattern: Type.String({ description: 'Text or regular expression to find' }),
  path: Type.Optional(Type.String({ description: 'Optional virtual file or directory path' })),
});
const bashParameters = Type.Object({
  command: Type.String({ description: 'Bash command to run in the virtual deck workspace' }),
});

const BASH_COMMANDS = [
  'echo', 'cat', 'printf', 'ls', 'mkdir', 'rmdir', 'touch', 'rm', 'cp', 'mv', 'pwd',
  'head', 'tail', 'wc', 'stat', 'grep', 'fgrep', 'egrep', 'rg', 'sed', 'awk', 'sort',
  'uniq', 'comm', 'cut', 'paste', 'tr', 'rev', 'nl', 'fold', 'expand', 'unexpand',
  'strings', 'split', 'column', 'join', 'tee', 'find', 'basename', 'dirname', 'tree',
  'du', 'env', 'printenv', 'xargs', 'true', 'false', 'bash', 'sh', 'jq', 'base64',
  'diff', 'date', 'sleep', 'timeout', 'seq', 'expr', 'md5sum', 'sha1sum', 'sha256sum',
  'file', 'which', 'tac', 'od', 'gzip', 'gunzip', 'zcat', 'tar', 'yq', 'xan', 'time',
  'help',
] as const;

const BASH_MAX_FILE_BYTES = 20 * 1024 * 1024;
const BASH_MAX_WORKSPACE_BYTES = 128 * 1024 * 1024;

class VirtualDeckWorkspace {
  private constructor(
    private readonly root: string,
    private readonly virtualFs: InMemoryFs,
    private readonly initialFiles: Map<string, Buffer>,
    private readonly initialRevision: Map<string, string>,
    private readonly sandbox: AgentSandboxConfig,
    private readonly emit?: PiAgentEventHandler,
  ) {}

  static async create(root: string, sandbox: AgentSandboxConfig, emit?: PiAgentEventHandler): Promise<VirtualDeckWorkspace> {
    const initialRevision = await snapshotWorkspace(root);
    const initialFiles = new Map<string, Buffer>();
    const virtualFiles: Record<string, Uint8Array> = {};
    let totalBytes = 0;
    for (const relativePath of await workspaceFiles(root)) {
      const content = await fs.readFile(path.join(root, relativePath));
      if (content.length > BASH_MAX_FILE_BYTES) continue;
      totalBytes += content.length;
      if (totalBytes > BASH_MAX_WORKSPACE_BYTES) throw new Error('Deck workspace exceeds the Bash sandbox size limit');
      initialFiles.set(relativePath, content);
      virtualFiles[`/workspace/${relativePath}`] = content;
    }
    const virtualFs = new InMemoryFs(virtualFiles, { maxTotalBytes: BASH_MAX_WORKSPACE_BYTES });
    return new VirtualDeckWorkspace(root, virtualFs, initialFiles, initialRevision, sandbox, emit);
  }

  private virtualPath(requested: string): string {
    return `/workspace${normalizeVirtualPath(requested)}`;
  }

  async readFile(requested: string): Promise<Buffer> {
    return Buffer.from(await this.virtualFs.readFileBuffer(this.virtualPath(requested)));
  }

  async writeFile(requested: string, content: string): Promise<string> {
    const virtualPath = assertWritablePath(requested);
    if (Buffer.byteLength(content, 'utf8') > 5 * 1024 * 1024) throw new Error('File exceeds the 5 MB limit');
    await this.virtualFs.writeFile(this.virtualPath(virtualPath), content, 'utf8');
    return virtualPath;
  }

  async editFile(requested: string, oldText: string, newText: string): Promise<string> {
    const virtualPath = assertWritablePath(requested);
    const current = (await this.readFile(virtualPath)).toString('utf8');
    const occurrences = current.split(oldText).length - 1;
    if (!oldText || occurrences !== 1) throw new Error(`${virtualPath}: oldText must match exactly one time`);
    await this.writeFile(virtualPath, current.replace(oldText, newText));
    return virtualPath;
  }

  async listDirectory(requested: string): Promise<string[]> {
    const entries = await this.virtualFs.readdirWithFileTypes(this.virtualPath(requested));
    return entries
      .filter((entry) => !entry.name.startsWith('.'))
      .map((entry) => `${entry.isDirectory ? 'dir' : 'file'} ${entry.name}`)
      .sort();
  }

  async files(): Promise<string[]> {
    const prefix = '/workspace/';
    const paths = this.virtualFs.getAllPaths().filter((candidate) => candidate.startsWith(prefix));
    const files: string[] = [];
    for (const candidate of paths) {
      const stat = await this.virtualFs.stat(candidate).catch(() => undefined);
      if (!stat?.isFile) continue;
      const relativePath = candidate.slice(prefix.length);
      if (relativePath.split('/').some((segment) => segment.startsWith('.')) || relativePath.split('/').some((segment) => ['node_modules', 'dist'].includes(segment))) continue;
      files.push(relativePath);
    }
    return files.sort();
  }

  async grep(pattern: string, requested?: string): Promise<string> {
    const expression = new RegExp(pattern, 'i');
    let files = await this.files();
    if (requested) {
      const requestedPath = normalizeVirtualPath(requested).replace(/^\//, '');
      files = files.filter((file) => file === requestedPath || file.startsWith(`${requestedPath}/`));
    }
    const results: string[] = [];
    for (const file of files) {
      const content = await this.readFile(`/${file}`);
      if (content.length > 5 * 1024 * 1024) continue;
      content.toString('utf8').split('\n').forEach((line, index) => {
        if (expression.test(line)) results.push(`/${file}:${index + 1}:${line}`);
      });
    }
    return results.join('\n') || '(no matches)';
  }

  async runBash(command: string, signal?: AbortSignal): Promise<BashExecResult> {
    if (!this.sandbox.enabled) throw new Error('The sandboxed Bash tool is disabled for this deck');
    const bash = new Bash({
      fs: this.virtualFs,
      cwd: '/workspace',
      env: { HOME: '/home/agent', USER: 'agent', PATH: '/usr/bin:/bin' },
      // just-bash types `commands` as built-ins, but the runtime also accepts
      // the separately registered network, Python, and JavaScript commands.
      commands: [
        ...BASH_COMMANDS,
        ...(this.sandbox.network ? ['curl'] : []),
        ...(this.sandbox.python ? ['python3', 'python'] : []),
        ...(this.sandbox.javascript ? ['js-exec', 'node'] : []),
      ] as unknown as CommandName[],
      ...(this.sandbox.network ? { network: { dangerouslyAllowFullInternetAccess: true, denyPrivateRanges: true } } : {}),
      ...(this.sandbox.python ? { python: true } : {}),
      ...(this.sandbox.javascript ? { javascript: true } : {}),
      executionLimitProfile: 'hardened',
      executionLimits: {
        maxSourceBytes: 1024 * 1024,
        maxCommandCount: 5000,
        maxCallDepth: 50,
        maxExecDepth: 20,
        maxFileSystemBytes: BASH_MAX_WORKSPACE_BYTES,
        maxOutputSize: 1024 * 1024,
        maxExecutionTimeMs: 15_000,
      },
      defenseInDepth: { enabled: 'auto' },
    });
    return bash.exec(command, { cwd: '/workspace', signal });
  }

  async persist(afterSave?: () => Promise<void>): Promise<string[]> {
    const currentFiles = new Map<string, Buffer>();
    for (const relativePath of await this.files()) currentFiles.set(relativePath, await this.readFile(`/${relativePath}`));
    const changed = new Set<string>();
    const rejected: string[] = [];
    for (const relativePath of new Set([...this.initialFiles.keys(), ...currentFiles.keys()])) {
      const before = this.initialFiles.get(relativePath);
      const after = currentFiles.get(relativePath);
      if (before && after && before.equals(after)) continue;
      if (!after) {
        rejected.push(`deleted /${relativePath}`);
        continue;
      }
      if (!isWorkspaceEditablePath(`/${relativePath}`)) {
        rejected.push(`changed /${relativePath}`);
        continue;
      }
      changed.add(relativePath);
    }
    if (rejected.length) throw new Error(`Bash changes were rejected: ${rejected.join(', ')}. Only editable deck files may be changed, and files may not be deleted.`);
    if ((await changedWorkspaceFiles(this.root, this.initialRevision)).length) {
      throw Object.assign(new Error('The deck changed during this run. Retry the edit.'), { statusCode: 409 });
    }
    // Prune old orphan slides as part of the same rollback boundary as saving
    // and recording Git history. Agent-requested deletions remain forbidden.
    if (changed.size) {
      try {
        const manifest = JSON.parse(currentFiles.get('deck.json')?.toString('utf8') ?? '{}');
        if (Array.isArray(manifest.slides) && manifest.slides.length) {
          const referenced = new Set(manifest.slides.filter((value: unknown): value is string => typeof value === 'string').map((value: string) => path.posix.normalize(value.replace(/^\/+/, ''))));
          for (const file of this.initialFiles.keys()) {
            if (/^slides\/[^/]+\.html$/.test(file) && !referenced.has(file)) {
              currentFiles.delete(file);
              changed.add(file);
            }
          }
        }
      } catch { /* Invalid manifests are not pruned. */ }
    }
    const written: string[] = [];
    try {
      for (const relativePath of changed) {
        const content = currentFiles.get(relativePath);
        const absolutePath = resolveDeckPath(this.root, `/${relativePath}`);
        await fs.mkdir(path.dirname(absolutePath), { recursive: true });
        written.push(relativePath);
        if (content) await fs.writeFile(absolutePath, content);
        else await fs.unlink(absolutePath);
      }
      await afterSave?.();
    } catch (error) {
      for (const relativePath of written.reverse()) {
        const original = this.initialFiles.get(relativePath);
        const absolutePath = resolveDeckPath(this.root, `/${relativePath}`);
        if (original) await fs.writeFile(absolutePath, original);
        else await fs.rm(absolutePath, { force: true });
      }
      throw error;
    }
    for (const relativePath of changed) this.emit?.('file_activity', { path: `/${relativePath}` });
    return [...changed].map((relativePath) => `/${relativePath}`).sort();
  }
}

/**
 * Runs the Pi agent with a jailed set of deck workspace tools.
 *
 * Pi owns the model loop and event stream. Deckhand owns the filesystem jail,
 * role policy, workspace diff, and conversation persistence.
 */
export async function runPiAgentDeckEdit(
  config: AppConfig,
  user: UserRecord,
  deck: DeckRecord,
  deckRoot: string,
  instruction: string,
  options: { signal?: AbortSignal; onEvent?: PiAgentEventHandler; history?: Message[]; thinkingLevel?: AgentThinkingLevel; beforeCommit?: () => void; runId?: string } = {},
): Promise<PiAgentEditResult> {
  return withDeckOperation(deckRoot, async () => {
    options.signal?.throwIfAborted();
    await prepareDeckHistory(deckRoot, user);
    const runConfig = agentRunConfig(config, user, deck);
    const resolvedModel = await loadProviderModel(runConfig.model, runConfig.baseUrl, agentApiKey(config));
    const model = resolvedModel.model;
    const usageTracker = new AgentUsageTracker(resolvedModel.hasCatalogPricing);
    const emit = options.onEvent;
    const workspace = await VirtualDeckWorkspace.create(deckRoot, runConfig.sandbox, emit);
    const tools = createWorkspaceTools(deckRoot, emit, workspace, runConfig.sandbox);
    const streamFn: StreamFn = (requestedModel, context, streamOptions) => streamOpenAICompletions(requestedModel as Model<'openai-completions'>, context, {
      ...streamOptions,
      apiKey: agentApiKey(config),
      timeoutMs: runConfig.timeoutMs,
      fetch: usageTracker.fetch,
    });
    const agent = new Agent({
      initialState: {
        systemPrompt: piAgentPrompt(runConfig.roleScope, deck, runConfig.sandbox),
        model,
        thinkingLevel: options.thinkingLevel ?? 'low',
        tools,
        messages: options.history ?? [],
      },
      streamFn,
      toolExecution: 'sequential',
    });

    const abort = () => agent.abort();
    options.signal?.addEventListener('abort', abort, { once: true });
    const unsubscribe = agent.subscribe(async (event) => {
      switch (event.type) {
        case 'agent_start':
          emit?.('status', { status: 'pi_agent_starting' });
          break;
        case 'turn_start':
          emit?.('status', { status: 'calling_model' });
          break;
        case 'message_update':
          if (event.assistantMessageEvent.type === 'text_delta') {
            emit?.('token', { token: event.assistantMessageEvent.delta, source: 'pi-agent-core' });
          }
          if (event.assistantMessageEvent.type === 'thinking_delta') {
            emit?.('thinking', { text: event.assistantMessageEvent.delta, source: 'pi-agent-core' });
          }
          break;
        case 'tool_execution_start':
          emit?.('tool_call', { name: event.toolName, id: event.toolCallId, input: event.args });
          break;
        case 'tool_execution_update':
          emit?.('tool_update', { name: event.toolName, id: event.toolCallId, output: event.partialResult });
          break;
        case 'tool_execution_end':
          emit?.('tool_result', { name: event.toolName, id: event.toolCallId, output: event.result, isError: event.isError });
          break;
        case 'agent_end':
          emit?.('status', { status: 'pi_agent_finished' });
          break;
        default:
          break;
      }
    });

    try {
      options.signal?.throwIfAborted();
      const before = await snapshotWorkspace(deckRoot);
      await agent.prompt(instruction);
      assertAgentCompleted(agent.state.messages.filter(isLlmMessage), options.signal);
      await refreshTailwind(workspace, false, options.signal);
      options.signal?.throwIfAborted();
      options.beforeCommit?.();
      let parsed!: Omit<PiAgentEditResult, 'model' | 'usage' | 'sessionMessages'>;
      await workspace.persist(async () => {
        parsed = await parsePiAgentResult(agent, deckRoot, before);
        if (parsed.changedFiles?.length) {
          await commitDeckHistory(deckRoot, user, parsed.summary, { runId: options.runId ?? crypto.randomUUID() });
        }
      });
      const sessionMessages = agent.state.messages.slice((options.history ?? []).length).filter(isLlmMessage);
      return { ...parsed, model: runConfig.model, sessionMessages, usage: await usageTracker.summarize(sessionMessages) };
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      const failedSessionMessages = agent.state.messages.slice((options.history ?? []).length).filter(isLlmMessage);
      throw Object.assign(failure, {
        failedSessionMessages,
        agentUsage: await usageTracker.summarize(failedSessionMessages),
      });
    } finally {
      unsubscribe();
      options.signal?.removeEventListener('abort', abort);
    }
  });
}

/** Pi records provider errors in messages instead of rejecting prompt(). */
export function assertAgentCompleted(messages: Message[], signal?: AbortSignal): void {
  if (signal?.aborted) throw Object.assign(new Error('Agent run canceled'), { statusCode: 499 });
  const last = [...messages].reverse().find((message): message is AssistantMessage => message.role === 'assistant');
  if (last?.stopReason === 'aborted') throw Object.assign(new Error('Agent run canceled'), { statusCode: 499 });
  if (!last || last.stopReason !== 'stop') {
    throw new Error(last?.errorMessage || `Agent did not finish successfully (${last?.stopReason ?? 'no response'})`);
  }
}

/**
 * Summarizes older transcript turns when the effective session is too large.
 * Pi provides context transformation hooks, but the application owns the
 * summary request and the durable compaction marker.
 */
export async function compactPiAgentHistory(
  config: AppConfig,
  user: UserRecord,
  deck: DeckRecord,
  history: Message[],
  options: { signal?: AbortSignal; onEvent?: PiAgentEventHandler; thinkingLevel?: AgentThinkingLevel } = {},
): Promise<PiAgentCompaction | undefined> {
  if (estimateMessageChars(history) <= config.agent.compactionThresholdChars) return undefined;
  const preserveFrom = compactionBoundary(history);
  if (preserveFrom <= 0) return undefined;

  options.onEvent?.('status', { status: 'compacting_session' });
  const runConfig = agentRunConfig(config, user, deck);
  const resolvedModel = await loadProviderModel(runConfig.model, runConfig.baseUrl, agentApiKey(config));
  const model = resolvedModel.model;
  const usageTracker = new AgentUsageTracker(resolvedModel.hasCatalogPricing);
  const stream = streamOpenAICompletions(model, {
    systemPrompt: [
      'Summarize the earlier deck editing conversation for another agent.',
      'Keep decisions, user goals, requested changes, completed edits, important file paths, and unresolved work.',
      'The deck files on disk are authoritative. Do not reproduce full file contents.',
      'Return only a concise plain-text summary.',
    ].join('\n'),
    messages: history.slice(0, preserveFrom),
  }, {
    apiKey: agentApiKey(config),
    timeoutMs: runConfig.timeoutMs,
    temperature: 0,
    reasoning: options.thinkingLevel === 'off' ? undefined : options.thinkingLevel ?? 'low',
    signal: options.signal,
    fetch: usageTracker.fetch,
  });
  let summary = '';
  for await (const event of stream) {
    if (event.type === 'text_delta') summary += event.delta;
  }
  const result = await stream.result();
  const usage = await usageTracker.summarize([result]);
  if (result.stopReason === 'error' || result.stopReason === 'aborted') {
    throw Object.assign(new Error(result.errorMessage ?? 'Session compaction failed'), { agentUsage: usage });
  }
  summary = summary.trim();
  if (!summary) throw Object.assign(new Error('Session compaction returned an empty summary'), { agentUsage: usage });
  return {
    messages: [
      {
        role: 'user',
        content: `[Conversation summary from an earlier session]\n${summary}\n[End conversation summary]`,
        timestamp: Date.now(),
      },
      ...history.slice(preserveFrom),
    ],
    summary,
    coveredMessageCount: preserveFrom,
    usage,
  };
}

function estimateMessageChars(messages: Message[]): number {
  return messages.reduce((total, message) => total + JSON.stringify(message).length, 0);
}

function isLlmMessage(message: unknown): message is Message {
  return Boolean(message && typeof message === 'object' && ['user', 'assistant', 'toolResult'].includes((message as { role?: unknown }).role as string));
}

function compactionBoundary(messages: Message[]): number {
  const userIndexes = messages.flatMap((message, index) => message.role === 'user' ? [index] : []);
  if (userIndexes.length < 2) return 0;
  const turnsToKeep = Math.min(2, userIndexes.length - 1);
  return userIndexes[userIndexes.length - turnsToKeep];
}

export function createWorkspaceTools(deckRoot: string, emit?: PiAgentEventHandler, workspace?: VirtualDeckWorkspace, sandbox?: AgentSandboxConfig): AgentTool[] {
  const readFileTool: AgentTool<typeof readFileParameters> = {
    name: 'read_file', label: 'Read File', description: 'Read a file from the deck workspace.', parameters: readFileParameters,
    execute: async (_id, params) => ({ content: [{ type: 'text', text: (await (workspace ? workspace.readFile(params.path) : fs.readFile(resolveDeckPath(deckRoot, normalizeVirtualPath(params.path))))).toString('utf8') }], details: { path: normalizeVirtualPath(params.path) } }),
  };
  const writeFileTool: AgentTool<typeof writeFileParameters> = {
    name: 'write_file', label: 'Write File', description: 'Write complete content to an editable deck file.', parameters: writeFileParameters,
    execute: async (_id, params) => {
      const requestedPath = assertWritablePath(params.path);
      const before = await (workspace ? workspace.readFile(requestedPath) : fs.readFile(resolveDeckPath(deckRoot, requestedPath))).catch(error => {
        if (error.code === 'ENOENT') return Buffer.from('');
        throw error;
      });
      const virtualPath = workspace ? await workspace.writeFile(params.path, params.content) : assertWritablePath(params.path);
      if (!workspace) {
        const absolutePath = resolveDeckPath(deckRoot, virtualPath);
        if (Buffer.byteLength(params.content, 'utf8') > 5 * 1024 * 1024) throw new Error('File exceeds the 5 MB limit');
        await fs.mkdir(path.dirname(absolutePath), { recursive: true });
        await fs.writeFile(absolutePath, params.content, 'utf8');
        emit?.('file_activity', { path: virtualPath });
      }
      return { content: [{ type: 'text', text: `Wrote ${virtualPath}` }], details: { path: virtualPath, diff: fileChangeDiff(before.toString('utf8'), params.content) } };
    },
  };
  const editFileTool: AgentTool<typeof editFileParameters> = {
    name: 'edit_file', label: 'Edit File', description: 'Replace one exact text block in an editable deck file.', parameters: editFileParameters,
    execute: async (_id, params) => {
      const requestedPath = assertWritablePath(params.path);
      const before = (await (workspace ? workspace.readFile(requestedPath) : fs.readFile(resolveDeckPath(deckRoot, requestedPath)))).toString('utf8');
      const virtualPath = workspace ? await workspace.editFile(params.path, params.oldText, params.newText) : assertWritablePath(params.path);
      if (!workspace) {
        const absolutePath = resolveDeckPath(deckRoot, virtualPath);
        const current = await fs.readFile(absolutePath, 'utf8');
        const occurrences = current.split(params.oldText).length - 1;
        if (!params.oldText || occurrences !== 1) throw new Error(`${virtualPath}: oldText must match exactly one time`);
        await fs.writeFile(absolutePath, current.replace(params.oldText, params.newText), 'utf8');
        emit?.('file_activity', { path: virtualPath });
      }
      return { content: [{ type: 'text', text: `Edited ${virtualPath}` }], details: { path: virtualPath, diff: fileChangeDiff(before, before.replace(params.oldText, params.newText)) } };
    },
  };
  const lsTool: AgentTool<typeof directoryParameters> = {
    name: 'ls', label: 'List Directory', description: 'List files and directories in the deck workspace.', parameters: directoryParameters,
    execute: async (_id, params) => ({ content: [{ type: 'text', text: (await (workspace ? workspace.listDirectory(params.path ?? '/') : listDirectory(deckRoot, params.path ?? '/'))).join('\n') || '(empty)' }], details: {} }),
  };
  const globTool: AgentTool<typeof globParameters> = {
    name: 'glob', label: 'Find Files', description: 'Find workspace files by glob pattern.', parameters: globParameters,
    execute: async (_id, params) => ({ content: [{ type: 'text', text: (await (workspace ? workspace.files() : workspaceFiles(deckRoot))).filter((file) => globMatches(params.pattern, file)).join('\n') || '(no matches)' }], details: {} }),
  };
  const grepTool: AgentTool<typeof grepParameters> = {
    name: 'grep', label: 'Search Files', description: 'Search workspace files for text or a regular expression.', parameters: grepParameters,
    execute: async (_id, params) => ({ content: [{ type: 'text', text: await (workspace ? workspace.grep(params.pattern, params.path) : grepWorkspace(deckRoot, params.pattern, params.path)) }], details: {} }),
  };
  const bashTool: AgentTool<typeof bashParameters> = {
    name: 'bash', label: 'Bash', description: 'Run a command in the sandboxed virtual deck workspace.', parameters: bashParameters,
    execute: async (_id, params, signal) => {
      if (!workspace) throw new Error('The sandboxed Bash tool is only available during an agent run');
      const result = await workspace.runBash(params.command, signal);
      const output = [result.stdout, result.stderr ? `stderr:\n${result.stderr}` : ''].filter(Boolean).join('\n');
      return {
        content: [{ type: 'text', text: output || `(exit ${result.exitCode})` }],
        details: { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr },
      };
    },
  };
  return [readFileTool, writeFileTool, editFileTool, lsTool, globTool, grepTool, ...createIconTools(), ...(workspace ? [createTailwindTool(workspace)] : []), ...(workspace && sandbox?.enabled ? [bashTool] : [])];
}

async function readWorkspaceFile(root: string, requested: string): Promise<string> {
  const virtualPath = normalizeVirtualPath(requested);
  const content = await fs.readFile(resolveDeckPath(root, virtualPath));
  if (content.length > 5 * 1024 * 1024) throw new Error('File exceeds the 5 MB limit');
  return content.toString('utf8');
}

function resolveDeckPath(root: string, virtualPath: string): string {
  const absoluteRoot = path.resolve(root);
  const absolutePath = path.resolve(absoluteRoot, `.${virtualPath}`);
  if (absolutePath !== absoluteRoot && !absolutePath.startsWith(`${absoluteRoot}${path.sep}`)) throw new Error('Path escapes the deck workspace');
  return absolutePath;
}

function normalizeVirtualPath(value: string): string {
  if (!value || value.includes('\0') || value.includes('\\')) throw new Error('Invalid virtual path');
  const segments = value.trim().split('/').filter(Boolean);
  if (segments.includes('..')) throw new Error('Path traversal is not allowed');
  return `/${path.posix.normalize(`/${segments.join('/')}`).replace(/^\/+/, '')}`.replace(/^\/\.$/, '/');
}

function assertWritablePath(value: string): string {
  const normalized = normalizeVirtualPath(value);
  const segments = normalized.split('/').filter(Boolean);
  if (segments.some((segment) => segment.startsWith('.'))) throw new Error(`Writes are not allowed for ${normalized}`);
  if (normalized === '/deck.json' || normalized === '/theme.css' || /^(\/slides|\/assets|\/public)\/.+/.test(normalized)) return normalized;
  throw new Error(`Writes are not allowed for ${normalized}`);
}

async function listDirectory(root: string, requested: string): Promise<string[]> {
  const directory = resolveDeckPath(root, normalizeVirtualPath(requested));
  const entries = await fs.readdir(directory, { withFileTypes: true });
  return entries.filter((entry) => !entry.name.startsWith('.')).map((entry) => `${entry.isDirectory() ? 'dir' : 'file'} ${entry.name}`).sort();
}

async function grepWorkspace(root: string, pattern: string, requested?: string): Promise<string> {
  const expression = new RegExp(pattern, 'i');
  let files = await workspaceFiles(root);
  if (requested) {
    const requestedPath = normalizeVirtualPath(requested).replace(/^\//, '');
    files = files.filter((file) => file === requestedPath || file.startsWith(`${requestedPath}/`));
  }
  const results: string[] = [];
  for (const file of files) {
    const absolute = resolveDeckPath(root, `/${file}`);
    const stat = await fs.stat(absolute).catch(() => undefined);
    if (!stat?.isFile() || stat.size > 5 * 1024 * 1024) continue;
    const lines = (await fs.readFile(absolute, 'utf8')).split('\n');
    lines.forEach((line, index) => { if (expression.test(line)) results.push(`/${file}:${index + 1}:${line}`); });
  }
  return results.join('\n') || '(no matches)';
}

async function workspaceFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  await collectWorkspaceFiles(root, '', files);
  return files.sort();
}

async function collectWorkspaceFiles(root: string, relativeDir: string, results: string[]): Promise<void> {
  const entries = await fs.readdir(path.join(root, relativeDir), { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.name.startsWith('.') || ['node_modules', 'dist'].includes(entry.name)) continue;
    const relative = path.posix.join(relativeDir.replaceAll(path.sep, '/'), entry.name);
    if (entry.isDirectory()) await collectWorkspaceFiles(root, relative, results);
    else if (entry.isFile()) results.push(relative);
  }
}

function globMatches(pattern: string, file: string): boolean {
  const normalized = pattern.replace(/^\/+/, '').replaceAll('\\', '/');
  const expression = normalized.split('*').map(escapeRegExp).join('.*').split('?').join('.');
  return new RegExp(`^${expression}$`).test(file);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.+^${}()|[\]\\]/g, '\\$&');
}

async function parsePiAgentResult(agent: Agent, root: string, before: Map<string, string>): Promise<Omit<PiAgentEditResult, 'model' | 'usage' | 'sessionMessages'>> {
  const changedFiles = await changedWorkspaceFiles(root, before);
  const assistant = [...agent.state.messages].reverse().find((message): message is AssistantMessage => message.role === 'assistant');
  const text = assistant ? textFromAssistant(assistant) : '';
  let summary = 'Updated the deck workspace.';
  try {
    const parsed = JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] ?? '') as { summary?: unknown };
    if (typeof parsed.summary === 'string' && parsed.summary.trim()) summary = parsed.summary.trim();
  } catch {
    if (text.trim()) summary = text.trim().slice(0, 1000);
  }
  return { mode: 'workspace', changedFiles, summary };
}

function textFromAssistant(message: AssistantMessage): string {
  return message.content.filter((block): block is TextContent => block.type === 'text').map((block) => block.text).join('');
}

async function snapshotWorkspace(root: string): Promise<Map<string, string>> {
  const files = (await workspaceFiles(root)).filter((file) => isWorkspaceEditablePath(`/${file}`));
  const entries = await Promise.all(files.map(async (file) => [`/${file}`, crypto.createHash('sha256').update(await fs.readFile(path.join(root, file))).digest('hex')] as const));
  return new Map(entries);
}

async function changedWorkspaceFiles(root: string, before: Map<string, string>): Promise<string[]> {
  const after = await snapshotWorkspace(root);
  return [...new Set([...before.keys(), ...after.keys()])].filter((file) => before.get(file) !== after.get(file)).sort();
}

function isWorkspaceEditablePath(value: string): boolean {
  const normalized = normalizeVirtualPath(value);
  return normalized === '/deck.json' || normalized === '/theme.css' || normalized.startsWith('/slides/') || normalized.startsWith('/assets/') || normalized.startsWith('/public/');
}

function piAgentPrompt(roleScope: 'admin' | 'member', deck: DeckRecord, sandbox: AgentSandboxConfig): string {
  const shared = [
    'You are a conversational assistant for a static HTML slide deck.',
    'Answer questions directly when no edit is requested.',
    'Only use file-changing tools, including compile_tailwind, when the user asks you to change the deck.',
    'Use virtual paths rooted at the deck directory.',
    'Editable files are /deck.json, /slides/*.html, /theme.css, and /assets/ or /public/.',
    'User-uploaded reference files are in /uploads/ and are read-only. Use read_file, ls, glob, or grep to inspect them when the user refers to an upload. Do not write to /uploads/.',
    `The bash tool is ${sandbox.enabled ? 'enabled' : 'disabled'} for this deck. It uses /workspace as the deck workspace and runs in a virtual filesystem. Network: ${sandbox.network ? 'enabled' : 'disabled'}. Python: ${sandbox.python ? 'enabled' : 'disabled'}. JavaScript: ${sandbox.javascript ? 'enabled' : 'disabled'}. Host shell access is never available. Use relative paths such as slides/01-title.html or uploads/reference.md in bash commands.`,
    'Use bash for safe file inspection and transformations when useful. Do not delete files. Bash changes are persisted only for editable deck files.',
    'Never write /index.html, /runtime.js, /runtime.css, /package.json, /meta.json, setup files, hidden files, node_modules, or dist files.',
    'Slides use a fixed 1280x720 px stage. Use px, not vw or vh. Prevent overflow and scrolling.',
    'Each slide file contains one <section class="slide" data-title="..."> fragment. Do not add document wrappers, scripts, or external URLs.',
    'Keep the deck.json slides array and slide filenames synchronized. Use data-click for progressive reveal and <aside class="notes"> for speaker notes.',
    'AnimXYZ is bundled locally for slide transitions. Opt in with <section class="slide" xyz="fade up duration-5 stagger-1"> and mark children with class="xyz-nested" or the shorthand xyz-nested attribute. Example: <h2 xyz-nested>Title</h2><p xyz-nested>Detail</p>. The runtime manages xyz-in and xyz-out on slide navigation and waits for nested stagger delays before hiding the outgoing slide. Do not write those active classes yourself. Use child xyz="inherit ..." to extend inherited settings, or xyz="..." to reset them. Control timing with duration/stagger utilities or CSS variables such as --xyz-duration: 0.5s; --xyz-stagger: 0.1s; --xyz-ease: ease-out. Use finite animations and keep the total duration including stagger below 10 seconds. Initial render, thumbnails, reduced motion, and exports show settled content. deck.json transition="none" disables slide animation. Slides without xyz keep the existing transition. Use data-click/data-transition for click reveals; do not put xyz-nested and data-click on the same element, wrap one in the other if needed. No CDN, Vue/React wrapper, runtime shell edits, or npm install is needed.',
    'Style data-click transitions with data-transition="rise" and CSS in theme.css. The runtime applies Vue-style rise-enter-from + rise-enter-active, then rise-enter-to + rise-enter-active, and removes them when finished. Going backward uses rise-leave-from, rise-leave-active, rise-leave-to. Default prefix is reveal. Set transition or animation on the active classes; set opacity/transform on from/to classes. data-reveal-state is entering, entered, leaving, or exited. Do not style click-hidden or set display:none on transition phases. Use finite animations of at most 10 seconds. Initial slides, thumbnails, reduced motion and exports settle immediately without phase animation. No author JavaScript or Vue dependency is needed.',
    'Use theme.css for shared styles. Do not delete files. Stale pre-existing slide files are pruned after a manifest change.',
    'Tailwind v4 is available through compile_tailwind. Write complete prefixed classes such as tw:flex tw:gap-[24px] tw:text-[48px] in slides, then call compile_tailwind. It uses a pinned local compiler and writes a managed block in theme.css. Preserve that block and its markers; edit custom CSS outside it. Once enabled, CSS is refreshed automatically before agent edits are saved. No Preflight reset is included: specify margins and border styles when needed. Use px dimensions for the fixed slide canvas. Do not install packages, use a CDN, or add Tailwind imports, plugins, configs, or directives. Existing theme styles with higher specificity can override utilities. Use normal CSS for custom rules.',
    'For icons, use search_icons to find an exact Phosphor name, then write <ph-icon name="chart-bar" size="48"></ph-icon> in the slide. The runtime inserts the exact duotone SVG. Set CSS color on the tag or its parent. Use label="Description" for meaningful icons without visible text; icons are decorative by default. Always include the closing tag. Do not call get_icon or copy SVG paths for normal icon use; get_icon is only for explicit raw-SVG requests. No icon fonts, React, or CDN scripts.',
    'For hand-drawn annotations, wrap text in <rough-notation type="underline" color="#e64980">Key point</rough-notation>. Types: underline, box, circle, highlight, strike-through, crossed-off, bracket. Optional attributes: padding="5", stroke-width="2", iterations="2", multiline="true", brackets="left right". Use a closing tag. Color defaults to currentColor; set an explicit light color for highlights. Annotations are static, rendered by the trusted runtime after fonts load, and supported in previews and exports. Do not add scripts or install a React wrapper.',
    'For charts, use <deck-chart label="Quarterly revenue" style="width:800px;height:360px">{"xAxis":{"type":"category","data":["Q1","Q2","Q3"]},"yAxis":{"type":"value"},"series":[{"type":"bar","data":[30,45,62]}]}</deck-chart>. The trusted runtime bundles Apache ECharts and produces static SVG locally. No imports, scripts, tools, or per-deck installs. Supported series: bar, line (area via areaStyle), pie (donut via radius), scatter, radar, heatmap, funnel, gauge, sankey, treemap. Allowed top-level ECharts options: title, legend, grid, xAxis, yAxis, radar, series, color, backgroundColor, textStyle, visualMap. Use valid JSON inside the tag; escape literal < and & as HTML entities. Use a closing tag and explicit width/height; default height is 360px. Fonts and text colour inherit from the deck. Limits: 100,000 JSON characters, 20 series, 2,000 data points. No HTML, images, URLs, formatter callbacks, renderItem, dataset transforms, animation options, tooltips, zoom, or chart interaction. Use slide/data-click transitions for entrance effects. Previews, thumbnails, history and exports use the same SVG renderer. See docs/deck-authoring.md for examples.',
    'For diagrams, write Mermaid syntax inside <deck-diagram theme="auto" label="Workflow" style="height:320px">flowchart LR\n A[Brief] --> B[Draft] --> C[Review]</deck-diagram>. Themes: auto (inherits surrounding text color, background and font), light, dark. Default height is 320px; set CSS width and height to fit the slide. Always close the tag. Escape literal < and & as HTML entities. Use plain labels. No HTML labels, links, images, external URLs, initialization directives, or YAML frontmatter. Limit definitions to 20,000 characters and 200 edges. The runtime renders static SVG locally and exports wait for it. No tools, npm, scripts, or SVG copying are needed.',
    'For live audience participation, use trusted elements only: <deck-poll interaction-id="priority" question="Which priority matters most?" options="Speed,Quality,Trust"></deck-poll>, <deck-word-cloud interaction-id="one-word" question="Describe this in one word"></deck-word-cloud>, <deck-quiz interaction-id="quiz-1" question="Which option is correct?" options="A,B,C" answer="B"></deck-quiz>, or <deck-qa interaction-id="questions" question="What would you like to ask?"></deck-qa>. Keep each interaction-id unique in the deck. Poll and quiz options are comma-separated and limited to 2 to 12. A quiz answer must match an option. The presenter runtime provides the QR code, join code, live results, response controls, answer reveal, reset, and Q&A moderation. The platform owns WebSocket messages and response storage. Do not add scripts, network code, QR images, external audience services, or response data to deck files. Exports show a static interaction. See docs/deck-authoring.md for details.',
    'Use read_file or grep to inspect the current files before editing. The current files on disk are the source of truth.',
    'Re-read important files after writing.',
    'When you edit files, return JSON with summary and changedFiles. Otherwise, return a normal conversational answer.',
    `Deck id: ${deck.meta.id}`,
    roleScope === 'admin' ? 'Admin scope: restructure the theme and slide set when needed.' : 'Member scope: make content and presentation edits only.',
  ];
  return shared.join('\n');
}

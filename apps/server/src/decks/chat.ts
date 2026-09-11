import { withStorageLock } from '../core/operations.js';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import type { Message, AssistantMessage } from '@earendil-works/pi-ai';
import type { AppConfig, ChatMessage, ChatToolEvent } from '../core/types.js';
import { readJson } from '../core/storage.js';

interface LegacyChatFileRecord {
  deckId: string;
  messages: ChatMessage[];
}

interface MessageLine {
  type: 'message';
  message: Message;
}

interface FailedMessageLine {
  type: 'failed-message';
  message: Message;
}

interface CompactionLine {
  type: 'compaction';
  summary: string;
  coveredMessageCount: number;
  createdAt: string;
}

interface DisplayLine {
  type: 'display';
  message: ChatMessage;
}

type SessionLine = MessageLine | FailedMessageLine | CompactionLine | DisplayLine;

/**
 * Stores one append-only Pi transcript per deck.
 *
 * The transcript is kept outside the editable deck files. Postgres remains
 * available for application metadata, but it is not a second chat store.
 */
export class ChatService {
  private readonly sessionDir: string;
  private readonly legacyFilePath: string;

  constructor(private readonly config: AppConfig) {
    this.sessionDir = path.join(config.dataDir, 'deck-sessions');
    this.legacyFilePath = path.join(config.dataDir, 'chat.json');
  }

  /** Returns the effective Pi message history after compaction markers. */
  async loadSessionMessages(deckId: string): Promise<Message[]> {
    const lines = await this.readSessionLines(deckId);
    let messages: Message[] = [];
    for (const line of lines) {
      if (line.type === 'compaction') messages = [compactionMessage(line.summary)];
      else if (line.type === 'message') messages.push(line.message);
    }
    return messages;
  }

  /** Appends finalized Pi messages, including tool calls and tool results. */
  async appendSessionMessages(deckId: string, messages: Message[]): Promise<void> {
    return withStorageLock(this.sessionPath(deckId), async () => {
      if (!messages.length) return;
      await this.ensureLegacyMigrated(deckId);
      await fs.mkdir(this.sessionDir, { recursive: true });
      const lines = messages.map((message) => JSON.stringify({ type: 'message', message } satisfies MessageLine)).join('\n');
      await fs.appendFile(this.sessionPath(deckId), `${lines}\n`, 'utf8');
    });
  }

  /** Retains failed activity for display, without replaying rolled-back tools. */
  async appendFailedSessionMessages(deckId: string, messages: Message[], error: string): Promise<void> {
    return withStorageLock(this.sessionPath(deckId), async () => {
      await this.ensureLegacyMigrated(deckId);
      await fs.mkdir(this.sessionDir, { recursive: true });
      const lines: SessionLine[] = messages.map((message) => ({ type: 'failed-message', message }));
      lines.push({ type: 'display', message: { role: 'agent', content: `Run did not complete: ${error}`, createdAt: new Date().toISOString() } });
      await fs.appendFile(this.sessionPath(deckId), `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8');
    });
  }

  /** Appends a durable compaction boundary without rewriting the JSONL file. */
  async appendCompaction(deckId: string, summary: string, coveredMessageCount: number): Promise<void> {
    return withStorageLock(this.sessionPath(deckId), async () => {
      await this.ensureLegacyMigrated(deckId);
      await fs.mkdir(this.sessionDir, { recursive: true });
      const line: CompactionLine = {
        type: 'compaction',
        summary,
        coveredMessageCount,
        createdAt: new Date().toISOString(),
      };
      await fs.appendFile(this.sessionPath(deckId), `${JSON.stringify(line)}\n`, 'utf8');
    });
  }

  /** Returns the display transcript used by the existing web UI. */
  async list(deckId: string): Promise<ChatMessage[]> {
    const lines = await this.readSessionLines(deckId);
    const messages: ChatMessage[] = [];
    const tools = new Map<string, ChatToolEvent>();
    for (const line of lines) {
      if (line.type === 'compaction') {
        // Compaction changes the model input, never the visible conversation.
        continue;
      }
      if (line.type === 'display') {
        messages.push(line.message);
        continue;
      }
      if (line.message.role === 'toolResult') {
        const result = line.message;
        const tool = tools.get(result.toolCallId);
        if (tool) {
          tool.output = { content: result.content, details: result.details };
          tool.status = result.isError ? 'failed' : 'complete';
        } else {
          messages.push({ role: 'agent', content: '', createdAt: new Date(result.timestamp).toISOString(), tools: [{ id: result.toolCallId, name: result.toolName, output: { content: result.content, details: result.details }, status: result.isError ? 'failed' : 'complete' }] });
        }
        continue;
      }
      const visible = displayMessage(line.message);
      if (visible) {
        messages.push(visible);
        for (const tool of visible.tools ?? []) {
          if (line.type === 'failed-message') tool.status = 'failed';
          tools.set(tool.id, tool);
        }
      }
    }
    return messages;
  }

  /** Keeps compatibility with non-agent actions such as reverting a snapshot. */
  async append(deckId: string, messages: ChatMessage[]): Promise<ChatMessage[]> {
    return withStorageLock(this.sessionPath(deckId), async () => {
      if (!messages.length) return this.list(deckId);
      await this.ensureLegacyMigrated(deckId);
      await fs.mkdir(this.sessionDir, { recursive: true });
      const lines = messages.map((message) => JSON.stringify({ type: 'display', message } satisfies DisplayLine)).join('\n');
      await fs.appendFile(this.sessionPath(deckId), `${lines}\n`, 'utf8');
      return this.list(deckId);
    });
  }

  private async readSessionLines(deckId: string): Promise<SessionLine[]> {
    await this.ensureLegacyMigrated(deckId);
    const raw = await fs.readFile(this.sessionPath(deckId), 'utf8').catch((error: unknown) => {
      if (isNodeError(error) && error.code === 'ENOENT') return '';
      throw error;
    });
    const lines: SessionLine[] = [];
    for (const [index, rawLine] of raw.split('\n').entries()) {
      if (!rawLine.trim()) continue;
      try {
        const line = JSON.parse(rawLine) as SessionLine;
        if ((line.type === 'message' || line.type === 'failed-message') && isMessage(line.message)) lines.push(line);
        else if (line.type === 'compaction' && typeof line.summary === 'string') lines.push(line);
        else if (line.type === 'display' && isChatMessage(line.message)) lines.push(line);
      } catch {
        throw new Error(`Invalid deck session JSONL at line ${index + 1}`);
      }
    }
    return lines;
  }

  private async ensureLegacyMigrated(deckId: string): Promise<void> {
    return withStorageLock(this.sessionPath(deckId), async () => {
      const sessionPath = this.sessionPath(deckId);
      const exists = await fs.access(sessionPath).then(() => true).catch(() => false);
      if (exists) return;
      const legacy = await readJson<LegacyChatFileRecord[]>(this.legacyFilePath, []);
      const record = legacy.find((candidate) => candidate.deckId === deckId);
      if (!record?.messages?.length) return;
      await fs.mkdir(this.sessionDir, { recursive: true });
      const lines = record.messages.map((message) => JSON.stringify({ type: 'message', message: legacyMessage(message) })).join('\n');
      await fs.writeFile(sessionPath, `${lines}\n`, { encoding: 'utf8', flag: 'wx' }).catch((error: unknown) => {
        if (!isNodeError(error) || error.code !== 'EEXIST') throw error;
      });
    });
  }

  private sessionPath(deckId: string): string {
    if (!/^[a-z0-9][a-z0-9-]*$/i.test(deckId)) throw new Error('Invalid deck id');
    return path.join(this.sessionDir, `${deckId}.jsonl`);
  }
}

function legacyMessage(message: ChatMessage): Message {
  const timestamp = Date.parse(message.createdAt) || Date.now();
  if (message.role === 'user') return { role: 'user', content: message.content, timestamp };
  return {
    role: 'assistant',
    content: [{ type: 'text', text: message.content }],
    api: 'openai-completions',
    provider: 'deckhand-history',
    model: 'history',
    usage: emptyUsage(),
    stopReason: 'stop',
    timestamp,
  };
}

function compactionMessage(summary: string): Message {
  return {
    role: 'user',
    content: `[Conversation summary from an earlier session]\n${summary}\n[End conversation summary]`,
    timestamp: Date.now(),
  };
}

function displayMessage(message: Message): ChatMessage | undefined {
  if (message.role === 'toolResult') return undefined;
  if (message.role === 'user') return { role: 'user', content: displayUserText(messageText(message.content)), createdAt: new Date(message.timestamp).toISOString() };
  const content = assistantText(message);
  const thinking = message.content.filter((block) => block.type === 'thinking').map((block) => block.thinking).join('');
  const tools: ChatToolEvent[] = message.content.filter((block) => block.type === 'toolCall').map((block) => ({ id: block.id, name: block.name, input: block.arguments, status: 'running' }));
  if (!content.trim() && !thinking && !tools.length) return undefined;
  const formatted = formatAssistantDisplay(content);
  return { role: 'agent', content: formatted, ...(thinking ? { thinking } : {}), ...(tools.length ? { tools } : {}), createdAt: new Date(message.timestamp).toISOString() };
}

function assistantText(message: AssistantMessage): string {
  return message.content.filter((block) => block.type === 'text').map((block) => block.text).join('');
}

function messageText(content: string | Array<{ type: string; text?: string }>): string {
  if (typeof content === 'string') return content;
  return content.filter((block) => block.type === 'text').map((block) => block.text ?? '').join('');
}

function displayUserText(content: string): string {
  return content
    .replace(/^Focus this edit on slide \d+ \([^\n]+\)\. Only change other files if the request strictly requires it\.\n\n/s, '')
    .replace(/^Instruction:\n/s, '')
    .replace(/\n\nUse the current files on disk as the source of truth\.[\s\S]*$/s, '')
    .trim();
}

function formatAssistantDisplay(content: string): string {
  try {
    const candidate = JSON.parse(content.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/, '$1')) as { summary?: unknown; changedFiles?: unknown };
    if (typeof candidate.summary !== 'string') return content;
    const changed = Array.isArray(candidate.changedFiles) ? candidate.changedFiles.filter((file): file is string => typeof file === 'string') : [];
    return `${candidate.summary}${changed.length ? `\n\nChanged: ${changed.join(', ')}` : ''}`;
  } catch {
    return content;
  }
}

function isMessage(value: unknown): value is Message {
  return Boolean(value && typeof value === 'object' && ['user', 'assistant', 'toolResult'].includes((value as { role?: unknown }).role as string));
}

function isChatMessage(value: unknown): value is ChatMessage {
  return Boolean(value && typeof value === 'object' && ['user', 'agent'].includes((value as { role?: unknown }).role as string) && typeof (value as { content?: unknown }).content === 'string');
}

function emptyUsage() {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error;
}

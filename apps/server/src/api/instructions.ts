import type { AgentRunUsage, AppConfig, DeckRecord, ShareVisitorRecord, UserRecord } from "../core/types.js";
import { withDeckOperation } from '../core/operations.js';
import { DeckStore } from "../decks/decks.js";
import path from "node:path";
import { agentRunConfig, runDeckEditAgent } from "../agent/agent.js";
import { agentRunState, createAgentRunActor, transitionAgentRun } from "../agent/agentRunMachine.js";
import { compactPiAgentHistory } from "../agent/piAgentRuntime.js";
import { ChatService } from "../decks/chat.js";
import { AgentRunService } from "../agent/agentRuns.js";
import { promises as fs } from "node:fs";
import { mergeAgentUsage } from '../agent/usage.js';

import { optionalString, parseAgentThinkingLevel } from './validation.js';

export function withShareVisitorInstruction(body: Record<string, unknown>, visitor: ShareVisitorRecord): Record<string, unknown> {
  const instruction = optionalString(body.instruction) ?? optionalString(body.message);
  if (!instruction) return body;
  return {
    ...body,
    instruction: `Client edit from ${visitor.name} <${visitor.email}>:\n${instruction}`,
  };
}

export async function recordInstruction(
  config: AppConfig,
  decks: DeckStore,
  chat: ChatService,
  agentRuns: AgentRunService,
  id: string,
  body: Record<string, unknown>,
  user: UserRecord,
  emit?: (event: string, data: unknown) => void,
) {
  return withDeckOperation(decks.deckPath(id), async () => {
    const thinkingLevel = parseAgentThinkingLevel(body.thinkingLevel);
    const deck = await decks.get(id);
    const target = await prepareAgentInstruction(decks, deck, body);
    await decks.snapshotDeck(id);
    let history = await chat.loadSessionMessages(id);
    const runConfig = agentRunConfig(config, user, deck);
    const controller = new AbortController();
    const run = await agentRuns.start({
      deckId: id,
      model: runConfig.model,
      roleScope: runConfig.roleScope,
      actorId: user.id,
      actorName: user.name,
      actorType: user.id.startsWith('share:') ? 'share-visitor' : 'user',
      controller,
    });
    let recordedUsage: AgentRunUsage | undefined = mergeAgentUsage();
    const lifecycle = createAgentRunActor();
    lifecycle.start();
    transitionAgentRun(lifecycle, { type: 'START' });
    const emitAgentEvent = (event: string, data: unknown) => {
      const status = event === 'status' && data && typeof data === 'object'
        ? (data as { status?: unknown }).status
        : undefined;
      if (status === 'compacting_session') transitionAgentRun(lifecycle, { type: 'COMPACTION_STARTED' });
      if (status === 'calling_model' && agentRunState(lifecycle) === 'retrying') {
        transitionAgentRun(lifecycle, { type: 'RUN_STARTED' });
      }
      const payload = {
        ...(typeof data === 'object' && data !== null ? data as Record<string, unknown> : { value: data }),
        runId: run.id,
        state: agentRunState(lifecycle),
      };
      emit?.(event, payload);
    };
    emit?.('run', { run, state: agentRunState(lifecycle) });
    try {
      emitAgentEvent('status', { status: 'calling_model' });
      const compaction = await compactPiAgentHistory(config, user, deck, history, {
        signal: controller.signal,
        thinkingLevel,
        onEvent: emitAgentEvent,
      });
      if (compaction) {
        recordedUsage = mergeAgentUsage(recordedUsage, compaction.usage);
        await chat.appendCompaction(id, compaction.summary, compaction.coveredMessageCount);
        history = compaction.messages;
      }
      transitionAgentRun(lifecycle, { type: 'RUN_STARTED' });
      const result = await runDeckEditAgent(config, user, deck, target.agentInstruction, {
        signal: controller.signal,
        deckRoot: decks.deckPath(id),
        runId: run.id,
        beforeCommit: () => agentRuns.beginCommit(run.id),
        history,
        thinkingLevel,
        onEvent: emitAgentEvent,
      });
      recordedUsage = mergeAgentUsage(recordedUsage, result.usage);
      await chat.appendSessionMessages(id, result.sessionMessages ?? []);
      const changedFiles = result.changedFiles ?? [];
      if (changedFiles.length) {
        transitionAgentRun(lifecycle, { type: 'APPLY_STARTED' });
        emitAgentEvent('status', { status: 'writing_file' });
      } else {
        transitionAgentRun(lifecycle, { type: 'RESPONSE_STARTED' });
        emitAgentEvent('status', { status: 'responding' });
      }
      const updatedDeck = changedFiles.length ? await applyAgentEditResult(decks, id, result, emit, run.id) : await decks.get(id);
      transitionAgentRun(lifecycle, { type: 'SUCCEEDED' });
      emitAgentEvent('status', { status: 'succeeded' });
      await agentRuns.finish(run.id, 'done', undefined, recordedUsage);
      const updated = await decks.get(id);
      return updated;
    } catch (error) {
      const statusCode = error instanceof Error && 'statusCode' in error ? (error as { statusCode?: number }).statusCode : undefined;
      const canceled = statusCode === 499 || controller.signal.aborted;
      const message = error instanceof Error ? error.message : 'Agent run failed';
      const failedMessages = error && typeof error === 'object' && 'failedSessionMessages' in error ? error.failedSessionMessages : undefined;
      const failureUsage = error && typeof error === 'object' && 'agentUsage' in error ? error.agentUsage : undefined;
      if (failureUsage && typeof failureUsage === 'object') recordedUsage = mergeAgentUsage(recordedUsage, failureUsage as AgentRunUsage);
      if (Array.isArray(failedMessages)) await chat.appendFailedSessionMessages(id, failedMessages, message);
      transitionAgentRun(lifecycle, canceled ? { type: 'CANCELED' } : { type: 'FAILED', error: message });
      emitAgentEvent('status', { status: canceled ? 'canceled' : 'failed', error: message });
      await agentRuns.finish(run.id, canceled ? 'canceled' : 'error', message, recordedUsage);
      throw error;
    } finally {
      lifecycle.stop();
    }
  });
}

export async function prepareAgentInstruction(
  decks: DeckStore,
  deck: DeckRecord,
  body: Record<string, unknown>,
): Promise<{ agentInstruction: string; slideNumber?: number }> {
  const instruction = (optionalString(body.instruction) ?? optionalString(body.message) ?? '').trim();
  const annotations = await formatVisualAnnotations(decks, deck, body.annotations);
  if (!instruction && !annotations) {
    throw Object.assign(new Error('Instruction is required'), { statusCode: 400 });
  }
  return targetedInstruction(
    decks,
    deck,
    body.targetSlide,
    [instruction, annotations].filter(Boolean).join('\n\n'),
  );
}

export async function formatVisualAnnotations(
  decks: DeckStore,
  deck: DeckRecord,
  requested: unknown,
): Promise<string> {
  if (requested === undefined || requested === null) return '';
  if (!Array.isArray(requested)) throw badRequest('annotations must be an array');
  if (requested.length === 0) return '';
  if (requested.length > 20) throw badRequest('annotations cannot contain more than 20 notes');

  const manifest = JSON.parse(await fs.readFile(path.join(decks.deckPath(deck.meta.id), 'deck.json'), 'utf8')) as { slides?: unknown };
  const slides = Array.isArray(manifest.slides) ? manifest.slides : [];
  const notes = requested.map((value, index) => parseVisualAnnotation(value, index, slides));
  const sections = notes.map((note, index) => {
    const targetLabel = [note.target.tag, note.target.elementId ? `#${note.target.elementId}` : '', ...note.target.classes.map((name) => `.${name}`)].join('');
    const details = [
      `### Note ${index + 1}: slide ${note.slideNumber}`,
      `- Source: \`${inlineCode(note.slidePath)}\``,
      `- Element: \`${inlineCode(targetLabel)}\``,
      note.target.dataDeckId ? `- Stable ID: \`${inlineCode(note.target.dataDeckId)}\`` : '',
      `- DOM child path: \`${note.target.domPath.length ? note.target.domPath.join(' > ') : '(slide root)'}\``,
      `- Bounds on 1280x720 slide: x=${note.target.bounds.x}, y=${note.target.bounds.y}, width=${note.target.bounds.width}, height=${note.target.bounds.height}`,
      note.target.text ? `- Visible text: ${inlineText(note.target.text)}` : '',
      Object.keys(note.target.attributes).length
        ? `- Attributes: ${Object.entries(note.target.attributes).map(([name, value]) => `\`${inlineCode(name)}="${inlineCode(value)}"\``).join(', ')}`
        : '',
      '- Comment:',
      ...note.comment.split('\n').map((line) => `  > ${line || ' '}`),
    ];
    return details.filter(Boolean).join('\n');
  });

  return [
    '## Visual review notes',
    'Use these element details to find the correct HTML source. Inspect the current source before you edit it. The DOM child path is a fallback locator from the preview and can become stale after an edit.',
    ...sections,
  ].join('\n\n');
}

type VisualAnnotation = {
  slideNumber: number;
  slidePath: string;
  comment: string;
  target: {
    dataDeckId?: string;
    domPath: number[];
    tag: string;
    elementId?: string;
    classes: string[];
    attributes: Record<string, string>;
    text: string;
    bounds: { x: number; y: number; width: number; height: number };
  };
};

function parseVisualAnnotation(value: unknown, index: number, slides: unknown[]): VisualAnnotation {
  const label = `annotations[${index}]`;
  const note = objectValue(value, label);
  const slideNumber = integerValue(note.slideNumber, `${label}.slideNumber`, 1, slides.length);
  const expectedPath = slides[slideNumber - 1];
  const slidePath = shortString(note.slidePath, `${label}.slidePath`, 500);
  if (typeof expectedPath !== 'string' || slidePath !== expectedPath) throw badRequest(`${label}.slidePath does not match deck.json`);
  const comment = shortString(note.comment, `${label}.comment`, 2_000).trim();
  if (!comment) throw badRequest(`${label}.comment is required`);
  const target = objectValue(note.target, `${label}.target`);
  const dataDeckId = optionalShortString(target.dataDeckId, `${label}.target.dataDeckId`, 200);
  const elementId = optionalShortString(target.elementId, `${label}.target.elementId`, 200);
  const domPath = integerArray(target.domPath, `${label}.target.domPath`, 30);
  if (!dataDeckId && domPath.length === 0) throw badRequest(`${label}.target must include dataDeckId or domPath`);
  const tag = shortString(target.tag, `${label}.target.tag`, 64).toLowerCase();
  if (!/^[a-z][a-z0-9-]*$/.test(tag)) throw badRequest(`${label}.target.tag is invalid`);
  const classes = stringArray(target.classes, `${label}.target.classes`, 12, 100);
  const attributesValue = target.attributes === undefined ? {} : objectValue(target.attributes, `${label}.target.attributes`);
  if (Object.keys(attributesValue).length > 12) throw badRequest(`${label}.target.attributes has too many entries`);
  const attributes: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [name, attributeValue] of Object.entries(attributesValue)) {
    if (!/^[a-zA-Z_:][a-zA-Z0-9_.:-]*$/.test(name)) throw badRequest(`${label}.target.attributes contains an invalid name`);
    attributes[name] = shortString(attributeValue, `${label}.target.attributes.${name}`, 200);
  }
  const boundsValue = objectValue(target.bounds, `${label}.target.bounds`);
  const bounds = {
    x: finiteNumber(boundsValue.x, `${label}.target.bounds.x`, -1280, 2560),
    y: finiteNumber(boundsValue.y, `${label}.target.bounds.y`, -720, 1440),
    width: finiteNumber(boundsValue.width, `${label}.target.bounds.width`, 0, 2560),
    height: finiteNumber(boundsValue.height, `${label}.target.bounds.height`, 0, 1440),
  };
  return {
    slideNumber,
    slidePath,
    comment,
    target: {
      ...(dataDeckId ? { dataDeckId } : {}),
      domPath,
      tag,
      ...(elementId ? { elementId } : {}),
      classes,
      attributes,
      text: optionalShortString(target.text, `${label}.target.text`, 240) ?? '',
      bounds,
    },
  };
}

function badRequest(message: string): Error & { statusCode: number } {
  return Object.assign(new Error(message), { statusCode: 400 });
}

function objectValue(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw badRequest(`${name} must be an object`);
  return value as Record<string, unknown>;
}

function shortString(value: unknown, name: string, maxLength: number): string {
  if (typeof value !== 'string') throw badRequest(`${name} must be a string`);
  if (value.length > maxLength) throw badRequest(`${name} is too long`);
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

function optionalShortString(value: unknown, name: string, maxLength: number): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return shortString(value, name, maxLength);
}

function integerValue(value: unknown, name: string, min: number, max: number): number {
  if (!Number.isInteger(value) || Number(value) < min || Number(value) > max) throw badRequest(`${name} is out of range`);
  return Number(value);
}

function integerArray(value: unknown, name: string, maxLength: number): number[] {
  if (!Array.isArray(value) || value.length > maxLength) throw badRequest(`${name} must be an array with at most ${maxLength} entries`);
  return value.map((entry, index) => integerValue(entry, `${name}[${index}]`, 0, 10_000));
}

function stringArray(value: unknown, name: string, maxLength: number, itemLength: number): string[] {
  if (!Array.isArray(value) || value.length > maxLength) throw badRequest(`${name} must be an array with at most ${maxLength} entries`);
  return value.map((entry, index) => shortString(entry, `${name}[${index}]`, itemLength));
}

function finiteNumber(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw badRequest(`${name} is out of range`);
  return Math.round(value * 10) / 10;
}

function inlineCode(value: string): string {
  return value.replace(/`/g, '\u02cb').replace(/\r?\n/g, ' ');
}

function inlineText(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
}

export async function targetedInstruction(
  decks: DeckStore,
  deck: DeckRecord,
  requested: unknown,
  instruction: string,
): Promise<{ agentInstruction: string; slideNumber?: number }> {
  if (requested === undefined || requested === null || requested === '') return { agentInstruction: instruction };
  const slideNumber = Number(requested);
  if (!Number.isInteger(slideNumber) || slideNumber < 1) throw Object.assign(new Error('targetSlide must be a positive integer'), { statusCode: 400 });
  const manifest = JSON.parse(await fs.readFile(path.join(decks.deckPath(deck.meta.id), 'deck.json'), 'utf8')) as { slides?: unknown };
  const slides = Array.isArray(manifest.slides) ? manifest.slides : [];
  const slidePath = slides[slideNumber - 1];
  if (typeof slidePath !== 'string') throw Object.assign(new Error('targetSlide is out of range'), { statusCode: 400 });
  return {
    agentInstruction: `Focus this edit on slide ${slideNumber} (/${slidePath}). Only change other files if the request strictly requires it.\n\n${instruction}`,
    slideNumber,
  };
}

export async function applyAgentEditResult(
  decks: DeckStore,
  id: string,
  result: Awaited<ReturnType<typeof runDeckEditAgent>>,
  emit: ((event: string, data: unknown) => void) | undefined,
  runId: string,
): Promise<Awaited<ReturnType<DeckStore['get']>>> {
  const changedFiles = result.changedFiles ?? [];
  for (const file of changedFiles) {
    emit?.('file_change', { path: file.replace(/^\//, ''), deckId: id, runId });
  }
  await decks.updateMeta(id, {});
  return decks.get(id);
}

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
    const instruction = optionalString(body.instruction) ?? optionalString(body.message);
    if (!instruction?.trim()) {
      throw Object.assign(new Error('Instruction is required'), { statusCode: 400 });
    }
    const thinkingLevel = parseAgentThinkingLevel(body.thinkingLevel);
    const deck = await decks.get(id);
    const target = await targetedInstruction(decks, deck, body.targetSlide, instruction.trim());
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

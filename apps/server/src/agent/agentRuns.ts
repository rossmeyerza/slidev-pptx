import { withStorageLock } from '../core/operations.js';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AgentRunRecord, AgentRunStatus, AgentRunUsage, AppConfig } from '../core/types.js';
import type { PgPool } from '../db/db.js';
import { readJson, writeJson } from '../core/storage.js';

/**
 * Persists agent run lifecycle state and owns in-process cancellation handles.
 */
export class AgentRunService {
  private readonly runsPath: string;
  private readonly controllers = new Map<string, AbortController>();
  private readonly committing = new Set<string>();

  beginCommit(id: string): void {
    this.controllers.get(id)?.signal.throwIfAborted();
    this.committing.add(id);
  }

  constructor(
    private readonly config: AppConfig,
    private readonly pool: PgPool | null = null,
  ) {
    this.runsPath = path.join(config.dataDir, 'agent-runs.json');
  }

  async start(input: { deckId: string; model: string; roleScope: 'admin' | 'member'; actorId: string; actorName: string; actorType: 'user' | 'share-visitor'; controller: AbortController }): Promise<AgentRunRecord> {
    return withStorageLock(this.runsPath, async () => {
      const record: AgentRunRecord = {
        id: randomUUID(),
        deckId: input.deckId,
        threadId: input.deckId,
        status: 'running',
        model: input.model,
        roleScope: input.roleScope,
        actorId: input.actorId,
        actorName: input.actorName,
        actorType: input.actorType,
        startedAt: new Date().toISOString(),
      };
      this.controllers.set(record.id, input.controller);

      if (this.pool) await this.insertDbRun(record);
      else await this.writeJsonRun(record);
      return record;
    });
  }

  async finish(id: string, status: Exclude<AgentRunStatus, 'running'>, error?: string, usage?: AgentRunUsage): Promise<AgentRunRecord | null> {
    return withStorageLock(this.runsPath, async () => {
      this.controllers.delete(id);
      this.committing.delete(id);
      const endedAt = new Date().toISOString();
      if (this.pool) {
        const result = await this.pool.query(
          `
            update agent_run
            set status = case when status = 'running' then $2 else status end,
                ended_at = coalesce(ended_at, $3),
                error = case when status = 'running' then $4 else error end,
                usage = coalesce($5::jsonb, usage)
            where id = $1
            returning *
          `,
          [id, status, endedAt, error ?? null, usage ? JSON.stringify(usage) : null],
        );
        return result.rowCount ? rowToRun(result.rows[0]) : this.get(id);
      }

      const runs = await this.readJsonRuns();
      let updated: AgentRunRecord | null = null;
      await writeJson(this.runsPath, runs.map((run) => {
        if (run.id !== id) return run;
        updated = run.status === 'running'
          ? { ...run, status, endedAt, error, usage }
          : usage
            ? { ...run, usage }
            : run;
        return updated;
      }));
      return updated;
    });
  }

  async cancel(id: string, deckId: string): Promise<AgentRunRecord | null> {
    return withStorageLock(this.runsPath, async () => {
      const existing = await this.get(id);
      if (!existing || existing.deckId !== deckId) throw Object.assign(new Error('Agent run not found'), { statusCode: 404 });
      if (existing.status !== 'running') return existing;
      if (this.committing.has(id)) throw Object.assign(new Error('The agent is saving its completed edit. Cancellation is no longer available.'), { statusCode: 409 });
      this.controllers.get(id)?.abort(new Error('Agent run canceled'));
      return this.finish(id, 'canceled', 'Canceled by user');
    });
  }

  async list(deckId: string): Promise<AgentRunRecord[]> {
    if (this.pool) {
      const result = await this.pool.query('select * from agent_run where deck_id = $1 order by started_at desc limit 25', [deckId]);
      return result.rows.map(rowToRun);
    }
    const runs = await this.readJsonRuns();
    return runs.filter((run) => run.deckId === deckId).sort((left, right) => right.startedAt.localeCompare(left.startedAt)).slice(0, 25);
  }

  async summarize(deckId: string, actorId: string, includeDeck: boolean) {
    const allRuns = this.pool
      ? (await this.pool.query('select * from agent_run where deck_id = $1 order by started_at desc', [deckId])).rows.map(rowToRun)
      : (await this.readJsonRuns()).filter((run) => run.deckId === deckId);
    const runs = allRuns.filter((run) => run.status !== 'running');
    const mine = usageTotals(runs.filter((run) => run.actorId === actorId));
    if (!includeDeck) return { mine };

    const groups = new Map<string, AgentRunRecord[]>();
    for (const run of runs) {
      const key = `${run.actorType}:${run.actorId}`;
      groups.set(key, [...(groups.get(key) ?? []), run]);
    }
    const contributors = [...groups.values()].map((records) => ({
      actorId: records[0].actorId,
      actorName: records[0].actorName,
      actorType: records[0].actorType,
      ...usageTotals(records),
    })).sort((left, right) => right.costUsd - left.costUsd || left.actorName.localeCompare(right.actorName));
    return { mine, deck: usageTotals(runs), contributors };
  }

  private async get(id: string): Promise<AgentRunRecord | null> {
    if (this.pool) {
      const result = await this.pool.query('select * from agent_run where id = $1 limit 1', [id]);
      return result.rowCount ? rowToRun(result.rows[0]) : null;
    }
    return (await this.readJsonRuns()).find((run) => run.id === id) ?? null;
  }

  private async insertDbRun(record: AgentRunRecord): Promise<void> {
    if (!this.pool) return;
    const deck = await this.pool.query('select org_id from deck where id = $1', [record.deckId]);
    if (!deck.rowCount) throw Object.assign(new Error('Deck not found'), { statusCode: 404 });
    const thread = await this.pool.query(
      `
        insert into chat_thread(id, org_id, deck_id, langgraph_thread_id)
        values ($1, $2, $3, $4)
        on conflict (deck_id) do update set langgraph_thread_id = excluded.langgraph_thread_id
        returning id
      `,
      [randomUUID(), deck.rows[0].org_id, record.deckId, record.threadId],
    );
    await this.pool.query(
      `
        insert into agent_run (
          id, org_id, deck_id, thread_id, status, model, role_scope,
          actor_user_id, actor_name, actor_type, started_at, ended_at, error, usage
        ) values (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14
        )
      `,
      [
        record.id,
        deck.rows[0].org_id,
        record.deckId,
        thread.rows[0].id,
        record.status,
        record.model,
        record.roleScope,
        record.actorId,
        record.actorName,
        record.actorType,
        record.startedAt,
        record.endedAt ?? null,
        record.error ?? null,
        record.usage ? JSON.stringify(record.usage) : null,
      ],
    );
  }

  private async writeJsonRun(record: AgentRunRecord): Promise<void> {
    const runs = await this.readJsonRuns();
    await writeJson(this.runsPath, [record, ...runs]);
  }

  private async readJsonRuns(): Promise<AgentRunRecord[]> {
    const records = await readJson<AgentRunRecord[]>(this.runsPath, []);
    return records.map((record) => ({
      ...record,
      actorId: record.actorId ?? 'unknown',
      actorName: record.actorName ?? 'Unknown',
      actorType: record.actorType === 'share-visitor' ? 'share-visitor' : 'user',
      usage: normalizeUsage(record.usage),
    }));
  }
}

function rowToRun(row: Record<string, unknown>): AgentRunRecord {
  return {
    id: String(row.id),
    deckId: String(row.deck_id),
    threadId: String(row.thread_id),
    status: normalizeStatus(row.status),
    model: String(row.model),
    roleScope: row.role_scope === 'admin' ? 'admin' : 'member',
    actorId: typeof row.actor_user_id === 'string' ? row.actor_user_id : 'unknown',
    actorName: typeof row.actor_name === 'string' ? row.actor_name : 'Unknown',
    actorType: row.actor_type === 'share-visitor' ? 'share-visitor' : 'user',
    startedAt: iso(row.started_at),
    endedAt: row.ended_at ? iso(row.ended_at) : undefined,
    error: typeof row.error === 'string' ? row.error : undefined,
    usage: normalizeUsage(row.usage),
  };
}

function usageTotals(runs: AgentRunRecord[]) {
  const usage = runs.map((run) => run.usage).filter((value): value is AgentRunUsage => Boolean(value));
  return {
    runCount: runs.length,
    inputTokens: usage.reduce((total, value) => total + value.inputTokens, 0),
    outputTokens: usage.reduce((total, value) => total + value.outputTokens, 0),
    cacheReadTokens: usage.reduce((total, value) => total + value.cacheReadTokens, 0),
    totalTokens: usage.reduce((total, value) => total + value.totalTokens, 0),
    costUsd: usage.reduce((total, value) => total + value.costUsd, 0),
    costComplete: usage.length === runs.length && usage.every((value) => value.costComplete),
    estimated: usage.some((value) => value.estimated),
  };
}

function normalizeUsage(value: unknown): AgentRunUsage | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const number = (key: string) => Number.isFinite(record[key]) ? Number(record[key]) : 0;
  const costSource = ['provider', 'catalog', 'mixed', 'unavailable'].includes(String(record.costSource))
    ? record.costSource as AgentRunUsage['costSource']
    : 'unavailable';
  return {
    inputTokens: number('inputTokens'),
    outputTokens: number('outputTokens'),
    cacheReadTokens: number('cacheReadTokens'),
    cacheWriteTokens: number('cacheWriteTokens'),
    totalTokens: number('totalTokens'),
    costUsd: number('costUsd'),
    costComplete: record.costComplete === true,
    costSource,
    estimated: record.estimated === true,
    responseModels: Array.isArray(record.responseModels) ? record.responseModels.filter((item): item is string => typeof item === 'string') : [],
  };
}

function normalizeStatus(value: unknown): AgentRunStatus {
  if (value === 'done' || value === 'canceled' || value === 'error') return value;
  return 'running';
}

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { Agent } from '@earendil-works/pi-agent-core';
import { loadConfig } from '../apps/server/dist/core/config.js';
import { ensureDataDirs, readJson, writeJson } from '../apps/server/dist/core/storage.js';
import { withDeckOperation } from '../apps/server/dist/core/operations.js';
import { DeckStore } from '../apps/server/dist/decks/decks.js';
import { CollaboratorService } from '../apps/server/dist/decks/collaborators.js';
import { ShareService } from '../apps/server/dist/decks/share.js';
import { ChatService } from '../apps/server/dist/decks/chat.js';
import { AuthService } from '../apps/server/dist/auth/auth.js';
import { AgentRunService } from '../apps/server/dist/agent/agentRuns.js';
import { AgentUsageTracker, mergeAgentUsage } from '../apps/server/dist/agent/usage.js';
import { runPiAgentDeckEdit, assertAgentCompleted } from '../apps/server/dist/agent/piAgentRuntime.js';
import { createExportInput, removeExportInput } from '../apps/server/dist/export/exportInput.js';
import { ExportService } from '../apps/server/dist/export/exporter.js';
import { createApiRouter } from '../apps/server/dist/api/routes.js';
import { formatVisualAnnotations, prepareAgentInstruction } from '../apps/server/dist/api/instructions.js';
import { sendError } from '../apps/server/dist/core/http.js';

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'deckhand-review-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const config = loadConfig({ DECKHAND_DATA_DIR: dataDir, AUTH_BYPASS: 'true', DEFAULT_SCAFFOLD: 'custom-html' });
  await ensureDataDirs(dataDir);
  const decks = new DeckStore(config);
  const deck = await decks.create({ title: 'Regression deck', ownerUserId: 'dev-auth-bypass-admin' });
  const deckDir = decks.deckPath(deck.meta.id);
  const manifest = JSON.parse(await fs.readFile(path.join(deckDir, 'deck.json'), 'utf8'));
  const slide = manifest.slides[0];
  return { config, decks, deck, deckDir, slide };
}

async function listen(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  return `http://127.0.0.1:${server.address().port}`;
}

test('simultaneous atomic writes have unique temporary files', async (t) => {
  const { config } = await fixture(t);
  const file = path.join(config.dataDir, 'atomic.json');
  await Promise.all(Array.from({ length: 100 }, (_, n) => writeJson(file, { n })));
  assert.equal(typeof (await readJson(file, {})).n, 'number');
  assert.equal((await fs.readdir(config.dataDir)).filter((name) => name.endsWith('.tmp')).length, 0);
});

test('concurrent collaborator updates across service instances are retained', async (t) => {
  const { config, deck } = await fixture(t);
  await Promise.all(Array.from({ length: 30 }, (_, n) => new CollaboratorService(config).upsert({ deckId: deck.meta.id, userId: `user-${n}`, role: 'editor' })));
  assert.equal((await new CollaboratorService(config).list(deck.meta.id)).length, 30);
});

test('visual annotations become validated agent Markdown', async (t) => {
  const { decks, deck, slide } = await fixture(t);
  const annotation = {
    slideNumber: 1,
    slidePath: slide,
    comment: 'Move this heading down and make it shorter.',
    target: {
      dataDeckId: 'heading-1',
      domPath: [0],
      tag: 'h1',
      elementId: 'title',
      classes: ['display-title'],
      attributes: { 'aria-label': 'Title' },
      text: 'A long heading',
      bounds: { x: 80, y: 72, width: 720, height: 96 },
    },
  };
  const markdown = await formatVisualAnnotations(decks, deck, [annotation]);
  assert.match(markdown, /^## Visual review notes/m);
  assert.ok(markdown.includes(`Source: \`${slide}\``));
  assert.match(markdown, /Stable ID: `heading-1`/);
  assert.match(markdown, /> Move this heading down and make it shorter\./);
  const prepared = await prepareAgentInstruction(decks, deck, { instruction: 'Apply this review.', annotations: [annotation] });
  assert.match(prepared.agentInstruction, /^Apply this review\./);
  assert.match(prepared.agentInstruction, /## Visual review notes/);
  await assert.rejects(
    formatVisualAnnotations(decks, deck, [{ ...annotation, slidePath: 'slides/not-in-this-deck.html' }]),
    /slidePath does not match deck\.json/,
  );
  await assert.rejects(
    formatVisualAnnotations(decks, deck, [{ ...annotation, comment: '   ' }]),
    /comment is required/,
  );
});

test('a JSON login token can be consumed only once under contention', async (t) => {
  const { config } = await fixture(t);
  config.auth.bypass = false;
  config.auth.devLink = true;
  config.auth.bootstrapAdminEmail = 'review@example.test';
  await new AuthService(config).bootstrap();
  const login = await new AuthService(config).requestLogin({ email: 'review@example.test' });
  const token = new URL(login.loginUrl).searchParams.get('token');
  const attempts = await Promise.allSettled([new AuthService(config).consumeToken(token), new AuthService(config).consumeToken(token)]);
  assert.equal(attempts.filter((attempt) => attempt.status === 'fulfilled').length, 1);
  assert.equal(attempts.filter((attempt) => attempt.status === 'rejected' && attempt.reason.statusCode === 401).length, 1);
});

test('only one employee can acquire a JSON edit lock', async (t) => {
  const { config, deck } = await fixture(t);
  const attempts = await Promise.allSettled(['a', 'b'].map((id) => new DeckStore(config).acquireEditLock(deck.meta.id, id)));
  assert.equal(attempts.filter((attempt) => attempt.status === 'fulfilled').length, 1);
  assert.equal(attempts.filter((attempt) => attempt.status === 'rejected' && attempt.reason.statusCode === 409).length, 1);
});

test('overlapping operations reject saves and restores, then release after failure', async (t) => {
  const { decks, deck, deckDir, slide } = await fixture(t);
  const entered = deferred();
  const release = deferred();
  const operation = withDeckOperation(deckDir, async () => { entered.resolve(); await release.promise; throw new Error('test failure'); });
  const expectedFailure = assert.rejects(operation, /test failure/);
  await entered.promise;
  await assert.rejects(decks.writeEditableFile(deck.meta.id, slide, 'overlap'), { statusCode: 409 });
  await assert.rejects(decks.revertToSnapshot(deck.meta.id), { statusCode: 409 });
  release.resolve();
  await expectedFailure;
  await decks.writeEditableFile(deck.meta.id, slide, 'after release');
  assert.equal(await decks.readEditableFile(deck.meta.id, slide), 'after release');
});

test('cancel checks deck ownership and cannot replace a terminal state', async (t) => {
  const { config, deck } = await fixture(t);
  const runs = new AgentRunService(config);
  const controller = new AbortController();
  const run = await runs.start({ deckId: deck.meta.id, model: 'test', roleScope: 'member', actorId: 'member', actorName: 'Member', actorType: 'user', controller });
  await assert.rejects(runs.cancel(run.id, 'another-deck'), { statusCode: 404 });
  assert.equal(controller.signal.aborted, false);
  await runs.cancel(run.id, deck.meta.id);
  assert.equal(controller.signal.aborted, true);
  const canceledUsage = { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 12, costUsd: 0.01, costComplete: true, costSource: 'provider', estimated: false, responseModels: ['test'] };
  const canceled = await runs.finish(run.id, 'done', undefined, canceledUsage);
  assert.equal(canceled.status, 'canceled');
  assert.equal(canceled.usage.costUsd, 0.01);
  const second = await runs.start({ deckId: deck.meta.id, model: 'test', roleScope: 'member', actorId: 'member', actorName: 'Member', actorType: 'user', controller: new AbortController() });
  runs.beginCommit(second.id);
  await assert.rejects(runs.cancel(second.id, deck.meta.id), { statusCode: 409 });
  await runs.finish(second.id, 'done');
  assert.equal((await runs.cancel(second.id, deck.meta.id)).status, 'done');
});

test('run usage is attributed and deck totals are owner scoped', async (t) => {
  const { config, deck } = await fixture(t);
  const runs = new AgentRunService(config);
  const usage = (costUsd) => ({ inputTokens: 100, outputTokens: 20, cacheReadTokens: 10, cacheWriteTokens: 0, totalTokens: 130, costUsd, costComplete: true, costSource: 'provider', estimated: false, responseModels: ['test'] });
  const first = await runs.start({ deckId: deck.meta.id, model: 'test', roleScope: 'member', actorId: 'one', actorName: 'One', actorType: 'user', controller: new AbortController() });
  const second = await runs.start({ deckId: deck.meta.id, model: 'test', roleScope: 'member', actorId: 'two', actorName: 'Two', actorType: 'user', controller: new AbortController() });
  await runs.finish(first.id, 'done', undefined, usage(0.12));
  await runs.finish(second.id, 'done', undefined, usage(0.34));
  const editor = await runs.summarize(deck.meta.id, 'one', false);
  assert.equal(editor.mine.costUsd, 0.12);
  assert.equal(editor.deck, undefined);
  const owner = await runs.summarize(deck.meta.id, 'one', true);
  assert.equal(owner.deck.costUsd, 0.46);
  assert.equal(owner.contributors.length, 2);
});

test('WPP response costs take precedence over catalog estimates', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async () => new Response([
    'data: {"id":"response-1","usage":{"wpp_cost":{"currency":"USD","actualCostIsEst":false,"total_cost_usd":0.1234}}}',
    '',
    'data: [DONE]',
    '',
  ].join('\n'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const tracker = new AgentUsageTracker(true);
  await tracker.fetch('http://provider.test/v1/chat/completions');
  const summary = await tracker.summarize([{
    role: 'assistant', content: [], api: 'openai-completions', provider: 'test', model: 'test', responseId: 'response-1',
    usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120, cost: { input: 0.1, output: 0.1, cacheRead: 0, cacheWrite: 0, total: 0.2 } },
    stopReason: 'stop', timestamp: Date.now(),
  }]);
  assert.equal(summary.costUsd, 0.1234);
  assert.equal(summary.costSource, 'provider');
  assert.equal(summary.costComplete, true);
  assert.equal(summary.estimated, false);
  assert.equal(mergeAgentUsage(summary, { ...summary, costUsd: 0.1 }).costUsd, 0.2234);
});

test('Pi errors that resolve prompt are rejected by the completion check', async () => {
  const agent = new Agent({ streamFn: () => { throw new Error('simulated provider error'); } });
  await agent.prompt('test');
  assert.equal(agent.state.messages.at(-1).stopReason, 'error');
  assert.throws(() => assertAgentCompleted(agent.state.messages), /simulated provider error/);
  assert.throws(() => assertAgentCompleted([], AbortSignal.abort()), { statusCode: 499 });
});

// A local provider exercises the real Pi tool loop without external model calls.
async function runWithProvider(t, outcome) {
  const context = await fixture(t);
  const { config, deck, deckDir, slide } = context;
  const original = await fs.readFile(path.join(deckDir, slide), 'utf8');
  const git = async (...args) => (await promisify(execFile)('git', ['-C', deckDir, ...args])).stdout.trim();
  const originalHead = await git('rev-parse', 'HEAD');
  const originalManifest = await fs.readFile(path.join(deckDir, 'deck.json'), 'utf8');
  const manifest = JSON.parse(originalManifest);
  const removedSlide = manifest.slides.at(-1);
  const removedContent = await fs.readFile(path.join(deckDir, removedSlide), 'utf8');
  const secondTurn = deferred();
  const release = deferred();
  let requests = 0;
  const baseUrl = await listen(t, async (req, res) => {
    for await (const _chunk of req) { /* Drain the request. */ }
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'review-model', name: 'Review model', reasoning: true, input: ['text'], cost: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 }, context_window: 200000, max_tokens: 32000 }] }));
      return;
    }
    requests += 1;
    if (requests > 1) {
      secondTurn.resolve();
      await release.promise;
      if (outcome === 'error') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'simulated provider error', type: 'auth_error' } }));
        return;
      }
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const first = requests === 1;
    const toolCalls = [{ index: 0, id: 'call_review', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: `/${slide}`, content: '<section class="slide tw:flex">Updated</section>' }) } }];
    if (outcome === 'nochange') toolCalls[0].function.arguments = JSON.stringify({ path: `/${slide}`, content: original });
    if (outcome === 'history-error' || outcome === 'prune') {
      toolCalls.push({ index: 1, id: 'call_manifest', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: '/deck.json', content: JSON.stringify({ ...manifest, slides: manifest.slides.slice(0, -1) }) }) } });
    }
    if (outcome === 'tailwind') {
      toolCalls.push({ index: 1, id: 'call_compile', type: 'function', function: { name: 'compile_tailwind', arguments: '{}' } });
      toolCalls.push({ index: 2, id: 'call_later_edit', type: 'function', function: { name: 'edit_file', arguments: JSON.stringify({ path: `/${slide}`, oldText: 'tw:flex', newText: 'tw:grid tw:gap-[37px]' }) } });
    }
    const delta = first
      ? { role: 'assistant', tool_calls: toolCalls }
      : { role: 'assistant', content: 'Updated the deck.' };
    const responseId = `review-${requests}`;
    const chunk = (value, finish_reason = null) => ({ id: responseId, object: 'chat.completion.chunk', created: 1, model: 'review-model', choices: [{ index: 0, delta: value, finish_reason }] });
    res.write(`data: ${JSON.stringify(chunk(delta))}\n\n`);
    const finalChunk = chunk({}, first ? 'tool_calls' : 'stop');
    finalChunk.usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, wpp_cost: { currency: 'USD', actualCostIsEst: false, total_cost_usd: 0.01 } };
    res.write(`data: ${JSON.stringify(finalChunk)}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  config.agent.baseUrl = `${baseUrl}/v1`;
  config.agent.adminModel = 'review-model';
  const controller = new AbortController();
  const pending = runPiAgentDeckEdit(config, { id: 'requesting-user', name: 'Requesting User', email: 'requester@example.test', role: 'admin' }, deck, deckDir, 'Update the slide', { signal: controller.signal, runId: 'history-regression-run' });
  // Attach the rejection handler before releasing the provider.
  const settled = pending.then((value) => ({ value }), (error) => ({ error }));
  await Promise.race([secondTurn.promise, settled.then((result) => { throw result.error ?? new Error('No tool turn'); })]);
  assert.equal(await fs.readFile(path.join(deckDir, slide), 'utf8'), original);
  if (outcome === 'cancel') controller.abort();
  if (outcome === 'conflict') await fs.writeFile(path.join(deckDir, slide), 'external edit');
  if (outcome === 'history-error') await fs.writeFile(path.join(deckDir, '.git', 'refs', 'heads', 'main.lock'), 'simulate Git write failure');
  release.resolve();
  const result = await settled;
  if (['success', 'tailwind', 'prune', 'nochange'].includes(outcome)) {
    assert.equal(result.error, undefined);
    assert.equal(result.value.usage.costUsd, 0.02);
    assert.equal(result.value.usage.costSource, 'provider');
    assert.equal(result.value.usage.totalTokens, 240);
    if (outcome === 'nochange') {
      assert.equal(await git('rev-parse', 'HEAD'), originalHead);
      assert.deepEqual(result.value.changedFiles, []);
    } else {
      assert.match(await fs.readFile(path.join(deckDir, slide), 'utf8'), /Updated/);
      assert.equal(await git('rev-list', '--count', 'HEAD'), '2');
      assert.equal(await git('log', '-1', '--format=%an <%ae>'), 'Requesting User <requester@example.test>');
      assert.match(await git('log', '-1', '--format=%B'), /DeckHand-User-Id: requesting-user/);
      assert.match(await git('log', '-1', '--format=%B'), /DeckHand-Run-Id: history-regression-run/);
      assert.equal(await git('status', '--porcelain'), '');
    }
    if (outcome === 'prune') {
      await assert.rejects(fs.access(path.join(deckDir, removedSlide)));
      assert.ok(!(await git('ls-tree', '-r', '--name-only', 'HEAD')).includes(removedSlide));
    }
    if (outcome === 'tailwind') {
      const css = await fs.readFile(path.join(deckDir, 'theme.css'), 'utf8');
      assert.match(css, /display: grid/);
      assert.match(css, /gap: 37px/);
      assert.ok(result.value.changedFiles.includes('theme.css') || result.value.changedFiles.includes('/theme.css'));
    }
  } else {
    assert.ok(result.error, `Expected ${outcome} to reject`);
    assert.equal(await git('rev-parse', 'HEAD'), originalHead);
    assert.equal(await fs.readFile(path.join(deckDir, slide), 'utf8'), outcome === 'conflict' ? 'external edit' : original);
    if (outcome === 'conflict') assert.equal(result.error.statusCode, 409);
    if (outcome === 'history-error') {
      assert.match(result.error.message, /Git history failed/);
      assert.equal(await fs.readFile(path.join(deckDir, 'deck.json'), 'utf8'), originalManifest);
      assert.equal(await fs.readFile(path.join(deckDir, removedSlide), 'utf8'), removedContent);
      assert.equal(await git('status', '--porcelain'), '');
    }
  }
}
for (const outcome of ['error', 'cancel', 'conflict', 'success', 'tailwind', 'nochange', 'prune', 'history-error']) {
  test(`real Pi tool loop: ${outcome}`, { timeout: 20_000 }, (t) => runWithProvider(t, outcome));
}

test('exports capture deck and shell content and clean up after completion', async (t) => {
  const { config, decks, deck, deckDir, slide } = await fixture(t);
  const jobId = randomUUID();
  const captured = await createExportInput(config.dataDir, jobId, deckDir, path.join(config.repoRoot, 'runtime'));
  const before = await fs.readFile(path.join(captured.deckDir, slide), 'utf8');
  await decks.writeEditableFile(deck.meta.id, slide, 'later edit');
  assert.equal(await fs.readFile(path.join(captured.deckDir, slide), 'utf8'), before);
  assert.equal(captured.sourceRevision.length, 64);
  assert.ok((await fs.readFile(path.join(captured.shellDir, 'runtime.js'))).length);
  await assert.rejects(fs.access(path.join(captured.deckDir, 'meta.json')));
  await removeExportInput(config.dataDir, jobId);
  await assert.rejects(fs.access(captured.deckDir));

  // Hold a queued export to verify that the service captures before execution.
  config.export.concurrency = 0;
  const exporter = new ExportService(config, decks);
  const job = await exporter.start(deck.meta.id, { format: 'pptx' });
  const input = path.join(config.dataDir, 'export-inputs', job.id, 'deck', slide);
  assert.equal(await fs.readFile(input, 'utf8'), 'later edit');
  await decks.writeEditableFile(deck.meta.id, slide, 'after enqueue');
  assert.equal(await fs.readFile(input, 'utf8'), 'later edit');
  assert.equal(job.sourceRevision.length, 64);
  await exporter.reconcileStaleJobs();
  assert.equal((await exporter.get(job.id)).status, 'failed');
  await assert.rejects(fs.access(input));
});

test('HTTP routes preserve share fields and enforce edit and run boundaries', async (t) => {
  const { config, decks, deck, deckDir, slide } = await fixture(t);
  const shares = new ShareService(config, decks);
  const view = await shares.share(deck.meta.id, { permission: 'view' });
  const edit = await shares.share(deck.meta.id, { permission: 'edit' });
  const visitor = await shares.identifyVisitor(edit.token, { name: 'Client', email: 'client@example.test' });
  await new ChatService(config).append(deck.meta.id, [{ role: 'user', content: 'Shared by design', createdAt: new Date().toISOString() }]);
  const router = createApiRouter(config);
  const baseUrl = await listen(t, async (req, res) => {
    try { if (!await router.handle(req, res)) { res.writeHead(404); res.end(); } }
    catch (error) { sendError(res, error); }
  });
  const shared = await (await fetch(`${baseUrl}/api/share/${view.token}`)).json();
  assert.equal(shared.messages[0].content, 'Shared by design');
  assert.equal(shared.id, deck.meta.id);
  assert.ok(shared.agent);
  assert.ok(Array.isArray(shared.snapshots));
  const json = { 'content-type': 'application/json' };
  const entered = deferred(); const release = deferred();
  const busy = withDeckOperation(deckDir, async () => { entered.resolve(); await release.promise; });
  await entered.promise;
  const blocked = await fetch(`${baseUrl}/api/decks/${deck.meta.id}/files/content`, { method: 'PUT', headers: json, body: JSON.stringify({ path: slide, content: 'blocked' }) });
  assert.equal(blocked.status, 409);
  release.resolve(); await busy;
  await decks.acquireEditLock(deck.meta.id, 'employee');
  const clientEdit = await fetch(`${baseUrl}/api/share/${edit.token}/instructions`, {
    method: 'POST', headers: { ...json, cookie: `deckhand_share_${edit.token}=${visitor.id}` }, body: JSON.stringify({ instruction: 'Update slide' }),
  });
  assert.equal(clientEdit.status, 409);
  await decks.releaseEditLock(deck.meta.id, 'employee');
  const other = await decks.create({ title: 'Other', ownerUserId: 'dev-auth-bypass-admin' });
  const runs = new AgentRunService(config);
  const run = await runs.start({ deckId: deck.meta.id, model: 'test', roleScope: 'admin', actorId: 'admin', actorName: 'Admin', actorType: 'user', controller: new AbortController() });
  const wrongDeck = await fetch(`${baseUrl}/api/decks/${other.meta.id}/runs/${run.id}/cancel`, { method: 'POST', headers: json, body: '{}' });
  assert.equal(wrongDeck.status, 404);
  assert.equal((await runs.list(deck.meta.id))[0].status, 'running');
});

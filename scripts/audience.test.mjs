import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { chromium } from 'playwright';
import { loadConfig } from '../apps/server/dist/core/config.js';
import { ensureDataDirs } from '../apps/server/dist/core/storage.js';
import { createApiServices } from '../apps/server/dist/api/services.js';
import { registerApiRoutes } from '../apps/server/dist/api/routes.js';
import { attachAudienceSocket } from '../apps/server/dist/api/audienceSocket.js';
import { sendError } from '../apps/server/dist/core/http.js';

test('audience sessions serve QR codes and exchange live poll state', { timeout: 20_000 }, async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'deckhand-audience-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const config = loadConfig({ DECKHAND_DATA_DIR: dataDir, DEFAULT_SCAFFOLD: 'custom-html', AUTH_BYPASS: 'true' });
  await ensureDataDirs(dataDir);
  const services = createApiServices(config);
  const router = registerApiRoutes(services);
  const deck = await services.decks.create({ title: 'Live test', ownerUserId: 'dev-auth-bypass-admin' });
  const server = http.createServer(async (req, res) => {
    try {
      if (!await router.handle(req, res)) { res.writeHead(404); res.end(); }
    } catch (error) { sendError(res, error); }
  });
  const socketServer = attachAudienceSocket(server, services.audience, services.logger);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  let presenter;
  let participant;
  t.after(async () => {
    presenter?.terminate();
    participant?.terminate();
    socketServer.clients.forEach((socket) => socket.terminate());
    await new Promise((resolve) => socketServer.close(resolve));
    await new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });
  });
  const origin = `http://127.0.0.1:${server.address().port}`;

  const createdResponse = await fetch(`${origin}/api/decks/${deck.meta.id}/audience/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(createdResponse.status, 200);
  const access = await createdResponse.json();
  assert.match(access.code, /^[A-Z2-9]{6}$/);
  assert.equal(access.joinUrl, `${origin}/join/${access.code}`);
  const qr = await fetch(`${origin}${access.qrUrl}`);
  assert.equal(qr.status, 200);
  assert.match(qr.headers.get('content-type'), /image\/svg\+xml/);
  assert.match(await qr.text(), /<svg/);
  assert.equal((await fetch(`${origin}/join/${access.code}`)).status, 200);

  presenter = await openSocket(`${origin.replace('http:', 'ws:')}/api/audience/ws?code=${access.code}&role=presenter&token=${encodeURIComponent(access.presenterToken)}`);
  participant = await openSocket(`${origin.replace('http:', 'ws:')}/api/audience/ws?code=${access.code}&role=participant&participant=participant-test-1`);
  const activePromise = nextState(presenter, (state) => state.active?.definition.id === 'priority');
  presenter.send(JSON.stringify({ type: 'register', definition: { id: 'priority', type: 'poll', question: 'Which priority?', options: ['Speed', 'Quality'] } }));
  presenter.send(JSON.stringify({ type: 'activate', interactionId: 'priority' }));
  await activePromise;
  const presenterResponse = nextState(presenter, (state) => state.active?.responseCount === 1);
  const participantResponse = nextState(participant, (state) => state.active?.responseCount === 1);
  participant.send(JSON.stringify({ type: 'respond', value: 1 }));
  const presenterState = await presenterResponse;
  assert.deepEqual(presenterState.active.counts, [0, 1]);
  assert.equal(presenterState.participantCount, 1);
  const hiddenState = await participantResponse;
  assert.equal(hiddenState.active.counts, undefined);
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const audiencePage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await audiencePage.goto(access.joinUrl);
  await audiencePage.getByRole('heading', { name: 'Which priority?' }).waitFor();
  const browserResponse = nextState(presenter, (state) => state.active?.responseCount === 2);
  await audiencePage.getByRole('button', { name: /Speed/ }).click();
  assert.deepEqual((await browserResponse).active.counts, [1, 1]);
  const revealPromise = nextState(participant, (state) => Array.isArray(state.active?.counts));
  presenter.send(JSON.stringify({ type: 'control', action: 'show-results', value: true }));
  const revealedState = await revealPromise;
  assert.deepEqual(revealedState.active.counts, [1, 1]);
  await audiencePage.locator('.bar').first().waitFor();
});

test('audience service supports word clouds, quizzes, and moderated Q&A', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'deckhand-audience-state-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const config = loadConfig({ DECKHAND_DATA_DIR: dataDir, AUTH_BYPASS: 'true' });
  await ensureDataDirs(dataDir);
  const { audience } = createApiServices(config);
  const access = await audience.createOrResume('deck-1', 'State test', 'https://slides.example');

  await audience.register(access.code, access.presenterToken, { id: 'cloud', type: 'word-cloud', question: 'One word?' });
  await audience.activate(access.code, access.presenterToken, 'cloud');
  await audience.respond(access.code, 'person-0001', 'Clarity');
  await audience.respond(access.code, 'person-0002', 'clarity');
  await audience.control(access.code, access.presenterToken, { action: 'show-results', value: true });
  let session = await audience.sessionForCode(access.code);
  assert.deepEqual(audience.view(session, false).active.words, [{ text: 'Clarity', count: 2 }]);

  await audience.register(access.code, access.presenterToken, { id: 'quiz', type: 'quiz', question: 'Pick one', options: ['A', 'B'], correctOption: 1 });
  await audience.activate(access.code, access.presenterToken, 'quiz');
  session = await audience.sessionForCode(access.code);
  assert.equal(audience.view(session, false).active.definition.correctOption, undefined);
  await audience.control(access.code, access.presenterToken, { action: 'reveal-answer', value: true });
  session = await audience.sessionForCode(access.code);
  assert.equal(audience.view(session, false).active.definition.correctOption, 1);

  await audience.register(access.code, access.presenterToken, { id: 'questions', type: 'qa', question: 'Questions?' });
  await audience.activate(access.code, access.presenterToken, 'questions');
  await audience.respond(access.code, 'person-0001', 'Can this export?');
  session = await audience.sessionForCode(access.code);
  const questionId = audience.view(session, true).active.questions[0].id;
  await audience.vote(access.code, 'person-0002', questionId);
  await audience.control(access.code, access.presenterToken, { action: 'answer-question', questionId, value: true });
  session = await audience.sessionForCode(access.code);
  assert.deepEqual(audience.view(session, false).active.questions[0], { id: questionId, text: 'Can this export?', votes: 2, answered: true });
});

function openSocket(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.once('open', () => resolve(socket));
    socket.once('error', reject);
  });
}

function nextState(socket, predicate) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new Error('Timed out waiting for audience state')); }, 4_000);
    const onMessage = (data) => {
      const payload = JSON.parse(data.toString());
      if (payload.type === 'state' && predicate(payload.state)) { cleanup(); resolve(payload.state); }
    };
    const cleanup = () => { clearTimeout(timer); socket.off('message', onMessage); };
    socket.on('message', onMessage);
  });
}

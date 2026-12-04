import type http from 'node:http';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import type { AudienceInteractionService } from '../decks/audience.js';
import type { ServiceLogger } from '../core/logger.js';

interface AudienceClient {
  socket: WebSocket;
  code: string;
  role: 'presenter' | 'participant';
  participantId?: string;
  presenterToken?: string;
  messageTimes: number[];
  queue: Promise<void>;
}

/** Attaches the live audience protocol to the existing HTTP server. */
export function attachAudienceSocket(
  server: http.Server,
  audience: AudienceInteractionService,
  logger: ServiceLogger,
): WebSocketServer {
  const socketServer = new WebSocketServer({ noServer: true, maxPayload: 8_192 });
  const rooms = new Map<string, Set<AudienceClient>>();
  const pendingClients = new WeakMap<WebSocket, Omit<AudienceClient, 'socket' | 'messageTimes' | 'queue'>>();

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname !== '/api/audience/ws') {
      socket.destroy();
      return;
    }
    void accept(request, socket, head, url).catch((error) => {
      logger.warn({ err: error }, 'audience websocket rejected');
      socket.destroy();
    });
  });

  async function accept(request: http.IncomingMessage, socket: import('node:stream').Duplex, head: Buffer, url: URL): Promise<void> {
    const code = normalizeCode(url.searchParams.get('code') ?? '');
    const role = url.searchParams.get('role') === 'presenter' ? 'presenter' : 'participant';
    const session = await audience.sessionForCode(code);
    if (!session || session.status !== 'open') throw new Error('Audience session not found');
    const presenterToken = url.searchParams.get('token') ?? undefined;
    const participantId = url.searchParams.get('participant') ?? undefined;
    if (role === 'presenter') await audience.requirePresenter(code, presenterToken ?? '');
    if (role === 'participant' && !validParticipantId(participantId)) throw new Error('Invalid participant id');
    socketServer.handleUpgrade(request, socket, head, (webSocket) => {
      pendingClients.set(webSocket, { code, role, presenterToken, participantId });
      socketServer.emit('connection', webSocket, request);
    });
  }

  socketServer.on('connection', (socket: WebSocket) => {
    const context = pendingClients.get(socket);
    if (!context) {
      socket.close(1008, 'Missing audience context');
      return;
    }
    pendingClients.delete(socket);
    const client: AudienceClient = { socket, ...context, messageTimes: [], queue: Promise.resolve() };
    const room = rooms.get(client.code) ?? new Set<AudienceClient>();
    room.add(client);
    rooms.set(client.code, room);
    void broadcast(client.code);

    socket.on('message', (data: RawData, isBinary: boolean) => {
      client.queue = client.queue.then(() => handleMessage(client, isBinary ? '' : data.toString())).catch((error) => {
        send(client.socket, { type: 'error', error: error instanceof Error ? error.message : 'Audience action failed' });
      });
    });
    socket.on('close', () => {
      room.delete(client);
      if (!room.size) rooms.delete(client.code);
      else void broadcast(client.code);
    });
    socket.on('error', (error: Error) => logger.debug({ err: error, code: client.code }, 'audience websocket error'));
  });

  async function handleMessage(client: AudienceClient, raw: string): Promise<void> {
    enforceRateLimit(client);
    if (!raw || raw.length > 8_192) throw new Error('Invalid audience message');
    let message: Record<string, unknown>;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      message = parsed;
    } catch {
      throw new Error('Invalid audience message');
    }
    const type = String(message.type ?? '');
    if (client.role === 'presenter') {
      const token = client.presenterToken ?? '';
      if (type === 'register') await audience.register(client.code, token, message.definition);
      else if (type === 'activate') await audience.activate(client.code, token, typeof message.interactionId === 'string' ? message.interactionId : null);
      else if (type === 'control') await audience.control(client.code, token, message);
      else throw new Error('Presenter action is not supported');
    } else {
      const participantId = client.participantId ?? '';
      if (type === 'respond') await audience.respond(client.code, participantId, message.value);
      else if (type === 'vote') await audience.vote(client.code, participantId, String(message.questionId ?? ''));
      else throw new Error('Audience action is not supported');
    }
    await broadcast(client.code);
  }

  async function broadcast(code: string): Promise<void> {
    const room = rooms.get(code);
    if (!room?.size) return;
    const session = await audience.sessionForCode(code);
    if (!session) return;
    const participants = new Set(
      [...room].filter((client) => client.role === 'participant').map((client) => client.participantId),
    ).size;
    for (const client of room) {
      send(client.socket, {
        type: 'state',
        state: audience.view(session, client.role === 'presenter', participants),
      });
    }
  }

  return socketServer;
}

function send(socket: WebSocket, value: unknown): void {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value));
}

function enforceRateLimit(client: AudienceClient): void {
  const cutoff = Date.now() - 10_000;
  client.messageTimes = client.messageTimes.filter((value) => value >= cutoff);
  if (client.messageTimes.length >= 20) throw new Error('Too many audience actions. Try again shortly.');
  client.messageTimes.push(Date.now());
}

function validParticipantId(value: string | undefined): value is string {
  return Boolean(value && /^[a-zA-Z0-9_-]{8,80}$/.test(value));
}

function normalizeCode(value: string): string {
  return value.replace(/[^a-z0-9]/gi, '').toUpperCase();
}

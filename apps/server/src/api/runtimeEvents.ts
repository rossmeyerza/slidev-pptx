import type { ServerResponse } from "node:http";

export function sendSse(res: ServerResponse, event: string, data: unknown): void {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

export class RuntimeEventHub {
  private readonly clients = new Map<string, Set<ServerResponse>>();

  register(deckId: string, res: ServerResponse): void {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    });
    res.write('retry: 1000\n\n');
    const clients = this.clients.get(deckId) ?? new Set<ServerResponse>();
    clients.add(res);
    this.clients.set(deckId, clients);
    res.on('close', () => {
      clients.delete(res);
      if (!clients.size) this.clients.delete(deckId);
    });
  }

  emit(deckId: string, paths?: string[]): void {
    const clients = this.clients.get(deckId);
    if (!clients?.size) return;
    for (const client of clients) {
      sendSse(client, 'deck_changed', { deckId, changedAt: new Date().toISOString(), ...(paths ? { paths } : {}) });
    }
  }
}

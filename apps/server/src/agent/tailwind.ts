import { Worker } from 'node:worker_threads';
import { Type } from '@earendil-works/pi-ai';
import type { AgentTool } from '@earendil-works/pi-agent-core';

export const TAILWIND_START = '/* deckhand:tailwind:start */';
export const TAILWIND_END = '/* deckhand:tailwind:end */';
export interface TailwindWorkspace {
  readFile(path: string): Promise<Buffer>;
  writeFile(path: string, content: string): Promise<string>;
}
interface Compilation { css: string; candidates: number }

export function compileTailwind(slides: string[], signal?: AbortSignal): Promise<Compilation> {
  signal?.throwIfAborted();
  if (slides.length > 500 || slides.reduce((size, slide) => size + Buffer.byteLength(slide), 0) > 5 * 1024 * 1024) {
    throw new Error('Tailwind input exceeds 500 slides or 5 MB');
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./tailwindWorker.js', import.meta.url), {
      workerData: slides, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 128 },
    });
    let settled = false;
    const finish = (error?: Error, result?: Compilation) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      void worker.terminate();
      if (error) reject(error); else resolve(result!);
    };
    const abort = () => finish(new Error('Tailwind compilation canceled'));
    const timer = setTimeout(() => finish(new Error('Tailwind compilation exceeded 10 seconds')), 10_000);
    signal?.addEventListener('abort', abort, { once: true });
    worker.once('message', (result: Compilation) => finish(undefined, result));
    worker.once('error', (error) => finish(error));
    worker.once('exit', (code) => { if (!settled) finish(new Error(`Tailwind worker exited without output (${code})`)); });
    if (signal?.aborted) abort();
  });
}

export async function refreshTailwind(workspace: TailwindWorkspace, enable = false, signal?: AbortSignal) {
  const theme = (await workspace.readFile('/theme.css')).toString('utf8');
  const hasStart = theme.includes(TAILWIND_START);
  const hasEnd = theme.includes(TAILWIND_END);
  if (!enable && !hasStart && !hasEnd) return;
  if (hasStart !== hasEnd || (hasStart && (theme.split(TAILWIND_START).length !== 2 || theme.split(TAILWIND_END).length !== 2 || theme.indexOf(TAILWIND_END) < theme.indexOf(TAILWIND_START)))) {
    throw new Error('Invalid managed Tailwind block in theme.css. Keep one matching start and end marker.');
  }
  const manifest = JSON.parse((await workspace.readFile('/deck.json')).toString('utf8'));
  if (!Array.isArray(manifest.slides) || manifest.slides.length > 500) throw new Error('Tailwind requires a slides array with at most 500 entries');
  const slides: string[] = [];
  let bytes = 0;
  for (const file of manifest.slides) {
    if (typeof file !== 'string' || !/^slides\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.html$/.test(file)) {
      throw new Error('Tailwind slide paths must be HTML files under slides/');
    }
    const content = await workspace.readFile(`/${file}`);
    bytes += content.length;
    if (bytes > 5 * 1024 * 1024) throw new Error('Tailwind input exceeds 5 MB');
    slides.push(content.toString('utf8'));
  }
  const result = await compileTailwind(slides, signal);
  signal?.throwIfAborted();
  const block = `${TAILWIND_START}\n${result.css}\n${TAILWIND_END}`;
  const next = hasStart
    ? theme.slice(0, theme.indexOf(TAILWIND_START)) + block + theme.slice(theme.indexOf(TAILWIND_END) + TAILWIND_END.length)
    : `${theme}\n${block}\n`;
  if (next !== theme) await workspace.writeFile('/theme.css', next);
  return { path: '/theme.css', candidates: result.candidates, bytes: Buffer.byteLength(result.css), changed: next !== theme };
}

const parameters = Type.Object({});
export function createTailwindTool(workspace: TailwindWorkspace): AgentTool<typeof parameters> {
  return {
    name: 'compile_tailwind', label: 'Compile Tailwind', parameters,
    description: 'Enable or refresh managed Tailwind v4 CSS for this deck. Write complete tw: classes in slide HTML first (tw:flex, tw:gap-[24px]). Reads only manifest slides; preserves custom theme CSS. No Preflight reset, plugins, npm, network, or config files. Writes a managed block in theme.css. Only use when asked to change the deck.',
    execute: async (_id, _params, signal) => {
      const result = await refreshTailwind(workspace, true, signal);
      return { content: [{ type: 'text', text: JSON.stringify(result) }], details: result };
    },
  };
}

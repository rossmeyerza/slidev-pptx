import { parentPort, workerData } from 'node:worker_threads';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import { compile } from 'tailwindcss';
import { Scanner } from '@tailwindcss/oxide';

// Only trusted package CSS enters the compiler. Deck text is scanned as HTML,
// never loaded as a stylesheet, plugin, config, module, or filesystem source.
const require = createRequire(import.meta.url);
try {
  const theme = await fs.readFile(require.resolve('tailwindcss/theme.css'), 'utf8');
  const scanner = new Scanner({ sources: [] });
  const candidates = scanner.scanFiles((workerData as string[]).map((content) => ({ content, extension: 'html' })))
    .filter((candidate) => candidate.startsWith('tw:'));
  if (candidates.length > 5000) throw new Error('Tailwind exceeds the 5000-class limit');
  const compiler = await compile(`@layer theme { ${theme.replace('@theme default', '@theme default prefix(tw)')} }\n@tailwind utilities;`);
  const css = compiler.build(candidates);
  if (Buffer.byteLength(css) > 2 * 1024 * 1024) throw new Error('Tailwind CSS exceeds the 2 MB limit');
  parentPort?.postMessage({ css, candidates: candidates.length });
} catch (error) {
  throw new Error(`Tailwind compilation failed: ${error instanceof Error ? error.message : String(error)}`);
}

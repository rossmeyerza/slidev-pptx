import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

/** Copies the deck and runtime before an export enters the queue. */
export async function createExportInput(dataDir: string, jobId: string, deckDir: string, shellDir: string) {
  const root = exportInputPath(dataDir, jobId);
  const capturedDeck = path.join(root, 'deck');
  const capturedShell = path.join(root, 'shell');
  try {
    await fs.mkdir(root, { recursive: true });
    await fs.cp(deckDir, capturedDeck, {
      recursive: true,
      filter: async (source) => {
        const segments = path.relative(deckDir, source).split(path.sep);
        if (segments.some((segment) => segment.startsWith('.') || ['node_modules', 'dist', 'meta.json', 'package.json', 'package-lock.json'].includes(segment))) return false;
        return !(await fs.lstat(source)).isSymbolicLink();
      },
    });
    await fs.mkdir(capturedShell);
    for (const name of ['index.html', 'runtime.js', 'runtime.css']) await fs.copyFile(path.join(shellDir, name), path.join(capturedShell, name));
    const hash = createHash('sha256');
    async function hashFiles(directory: string): Promise<void> {
      for (const entry of (await fs.readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) await hashFiles(file);
        else {
          hash.update(path.relative(root, file));
          hash.update('\0');
          hash.update(createHash('sha256').update(await fs.readFile(file)).digest());
        }
      }
    }
    await hashFiles(root);
    return { deckDir: capturedDeck, shellDir: capturedShell, sourceRevision: hash.digest('hex') };
  } catch (error) {
    await removeExportInput(dataDir, jobId);
    throw error;
  }
}

export async function removeExportInput(dataDir: string, jobId: string): Promise<void> {
  await fs.rm(exportInputPath(dataDir, jobId), { recursive: true, force: true });
}

function exportInputPath(dataDir: string, jobId: string): string {
  if (!/^[a-f0-9-]{36}$/i.test(jobId)) throw new Error('Invalid export input id');
  return path.join(dataDir, 'export-inputs', jobId);
}

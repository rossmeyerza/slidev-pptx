import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { withDeckOperation } from '../core/operations.js';

export interface HistoryActor { id: string; name?: string; email?: string }
const SYSTEM: HistoryActor = { id: 'system', name: 'DeckHand', email: 'deckhand@localhost' };
const ROOTS = ['deck.json', 'theme.css', 'slides', 'assets', 'public'];
const MARKER = 'DeckHand content history v1\n';

function clean(value: string | undefined, fallback: string): string {
  return value?.replace(/[\x00-\x1f\x7f<>]/g, ' ').trim().slice(0, 200) || fallback;
}

// No shell, inherited Git overrides, global configuration, hooks, filters,
// signing, or remotes. Explicit paths prevent discovery of the app's repository.
async function git(root: string, args: string[], input?: Buffer | string, actor = SYSTEM): Promise<string> {
  return (await gitBuffer(root, args, input, actor)).toString('utf8').trim();
}

function gitBuffer(root: string, args: string[], input?: Buffer | string, actor = SYSTEM): Promise<Buffer> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  return new Promise((resolve, reject) => {
    const child = execFile('git', [
      '--git-dir', path.join(root, '.git'), '--work-tree', root,
      '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false',
      '-c', 'core.logAllRefUpdates=true', '-c', 'gc.auto=0',
      ...args,
    ], {
      cwd: root, timeout: 30_000, maxBuffer: 128 * 1024 * 1024, encoding: 'buffer',
      env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
        GIT_AUTHOR_NAME: clean(actor.name, clean(actor.id, 'Unknown user')),
        GIT_AUTHOR_EMAIL: clean(actor.email, `${encodeURIComponent(actor.id || 'unknown')}@deckhand.invalid`),
        GIT_COMMITTER_NAME: SYSTEM.name!, GIT_COMMITTER_EMAIL: SYSTEM.email! },
    }, (error, stdout) => {
      if (error) reject(new Error(`Deck Git history failed (${args[0]}). Check that Git is installed and the workspace is writable.`, { cause: error }));
      else resolve(stdout);
    });
    child.stdin?.on('error', () => { /* execFile reports process failure. */ });
    child.stdin?.end(input);
  });
}

async function contentFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  async function visit(relative: string) {
    const absolute = path.join(root, relative);
    const stat = await fs.lstat(absolute).catch((error) => { if (error.code === 'ENOENT') return undefined; throw error; });
    if (!stat) return;
    if (stat.isSymbolicLink()) throw new Error(`Git history cannot track a symbolic link: ${relative}`);
    if (stat.isFile()) files.push(relative);
    else if (stat.isDirectory()) {
      for (const name of await fs.readdir(absolute)) {
        if (name.startsWith('.') || ['node_modules', 'dist'].includes(name)) continue;
        await visit(`${relative}/${name}`);
      }
    }
  }
  for (const entry of ROOTS) await visit(entry);
  return files.sort();
}

async function assertManaged(root: string): Promise<void> {
  const stat = await fs.lstat(path.join(root, '.git'));
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Deck .git must be a local directory');
  if (await fs.readFile(path.join(root, '.git', 'deckhand-history'), 'utf8').catch(() => '') !== MARKER) {
    throw new Error('This deck has an unmanaged Git repository. It was not changed.');
  }
}

export async function initializeDeckHistory(root: string, actor: HistoryActor = SYSTEM): Promise<void> {
  return withDeckOperation(root, async () => {
    const existing = await fs.lstat(path.join(root, '.git')).catch((error) => { if (error.code === 'ENOENT') return undefined; throw error; });
    if (existing) {
      await assertManaged(root);
      const head = await git(root, ['rev-parse', '--verify', 'HEAD']).catch(() => undefined);
      if (!head) await commitDeckHistory(root, actor, 'Initial deck content', { initial: true });
      return;
    }
    await git(root, ['init', '--initial-branch=main', '--template=']);
    await fs.writeFile(path.join(root, '.git', 'deckhand-history'), MARKER);
    // Keep platform files out of normal git status as well as out of commits.
    await fs.mkdir(path.join(root, '.git', 'info'), { recursive: true });
    await fs.writeFile(path.join(root, '.git', 'info', 'exclude'), '*\n');
    await commitDeckHistory(root, actor, 'Initial deck content', { initial: true });
  });
}

export async function commitDeckHistory(root: string, actor: HistoryActor, summary: string, options: { initial?: boolean; runId?: string; kind?: string } = {}): Promise<string | undefined> {
  return withDeckOperation(root, async () => {
    await assertManaged(root);
    const head = options.initial ? undefined : await git(root, ['rev-parse', '--verify', 'HEAD']);
    try {
      // Build an exact content-only index. hash-object avoids attribute filters;
      // commit-tree avoids hooks and preserves the requester's author identity.
      await git(root, ['read-tree', '--empty']);
      for (const file of await contentFiles(root)) {
        const blob = await git(root, ['hash-object', '-w', '--stdin', '--no-filters'], await fs.readFile(path.join(root, file)));
        await git(root, ['update-index', '--add', '--cacheinfo', `100644,${blob},${file}`]);
      }
      const tree = await git(root, ['write-tree']);
      if (head && tree === await git(root, ['rev-parse', `${head}^{tree}`])) return undefined;
      const message = `${clean(summary, 'Agent deck edit')}\n\nDeckHand-User-Id: ${clean(actor.id, 'unknown')}\nDeckHand-Change: ${clean(options.kind, options.initial ? 'initial' : 'agent')}\n${options.runId ? `DeckHand-Run-Id: ${clean(options.runId, 'unknown')}\n` : ''}`;
      const commit = await git(root, ['commit-tree', tree, ...(head ? ['-p', head] : [])], message, actor);
      await git(root, ['update-ref', 'refs/heads/main', commit, head ?? '0000000000000000000000000000000000000000']);
      return commit;
    } catch (error) {
      if (head) await git(root, ['read-tree', head]).catch(() => undefined);
      throw error;
    }
  });
}

/** Preserve pre-existing changes under the user who started the next operation. */
export async function prepareDeckHistory(root: string, actor: HistoryActor = SYSTEM): Promise<void> {
  return withDeckOperation(root, async () => {
    await initializeDeckHistory(root, actor);
    await commitDeckHistory(root, actor, 'Changes made outside an agent run', { kind: 'external' });
  });
}

function versionError(message = 'Version not found') { return Object.assign(new Error(message), { statusCode: 404 }); }
function allowedHistoryPath(file: string): boolean {
  const parts = file.split('/');
  return !parts.some((part) => !part || part.startsWith('.') || ['node_modules', 'dist'].includes(part))
    && !file.includes('\\') && !file.includes('\0')
    && (file === 'deck.json' || file === 'theme.css' || ['slides', 'assets', 'public'].includes(parts[0]) && parts.length > 1);
}
export async function assertHistoryVersion(root: string, sha: string): Promise<void> {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw versionError();
  await assertManaged(root);
  await git(root, ['merge-base', '--is-ancestor', sha, 'refs/heads/main']).catch(() => { throw versionError(); });
}
async function versionEntries(root: string, sha: string) {
  const output = await gitBuffer(root, ['ls-tree', '-rz', sha]);
  return output.toString('utf8').split('\0').filter(Boolean).map((line) => {
    const tab = line.indexOf('\t');
    const [mode, type, oid] = line.slice(0, tab).split(' ');
    const file = line.slice(tab + 1);
    if (type !== 'blob' || !['100644', '100755'].includes(mode) || !allowedHistoryPath(file)) throw versionError('Version contains unsupported files');
    return { file, oid };
  });
}
export async function readHistoryFile(root: string, sha: string, file: string): Promise<Buffer> {
  await assertHistoryVersion(root, sha);
  if (!allowedHistoryPath(file)) throw versionError();
  const entry = (await versionEntries(root, sha)).find((entry) => entry.file === file);
  if (!entry) throw versionError();
  return gitBuffer(root, ['cat-file', 'blob', entry.oid]);
}
export async function readHistoryContent(root: string, sha: string): Promise<Map<string, Buffer>> {
  await assertHistoryVersion(root, sha);
  const content = new Map<string, Buffer>();
  let bytes = 0;
  for (const { file, oid } of await versionEntries(root, sha)) {
    const data = await gitBuffer(root, ['cat-file', 'blob', oid]);
    bytes += data.length;
    if (bytes > 128 * 1024 * 1024) throw new Error('Version exceeds the 128 MB restore limit');
    content.set(file, data);
  }
  if (!content.has('deck.json') || !content.has('theme.css')) throw versionError('Version is missing deck content');
  try {
    const manifest = JSON.parse(content.get('deck.json')!.toString('utf8'));
    if (!Array.isArray(manifest.slides) || !manifest.slides.length || manifest.slides.some((file: unknown) => typeof file !== 'string' || !file.startsWith('slides/') || !file.endsWith('.html') || !content.has(file))) throw new Error();
  } catch {
    throw Object.assign(new Error('This version has an invalid slide manifest and cannot be restored or copied.'), { statusCode: 422 });
  }
  return content;
}
async function workingContent(root: string) {
  const content = new Map<string, Buffer>();
  for (const file of await contentFiles(root)) content.set(file, await fs.readFile(path.join(root, file)));
  return content;
}
export async function deckHistoryState(root: string) {
  const exists = await fs.lstat(path.join(root, '.git')).catch((error) => { if (error.code === 'ENOENT') return undefined; throw error; });
  if (exists) await assertManaged(root);
  const head = exists ? await git(root, ['rev-parse', 'HEAD']) : null;
  const digest = createHash('sha256').update(head ?? '');
  const content = await workingContent(root);
  const entries = head ? await versionEntries(root, head) : [];
  const blobs = new Map(entries.map(({ file, oid }) => [file, oid]));
  let dirty = content.size !== blobs.size;
  for (const [file, data] of content) {
    digest.update(file).update('\0').update(String(data.length)).update('\0').update(data);
    const oid = createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex');
    if (oid !== blobs.get(file)) dirty = true;
  }
  return { head, revision: digest.digest('hex'), dirty };
}
export async function listDeckHistory(root: string, offset = 0) {
  return withDeckOperation(root, async () => {
    const state = await deckHistoryState(root);
    if (!state.head) return { ...state, versions: [], nextOffset: null };
    const output = await git(root, ['log', 'refs/heads/main', `--skip=${offset}`, '--max-count=51', '--format=%H%x1f%an%x1f%aI%x1f%s%x1f%(trailers:key=DeckHand-Change,valueonly)%x1e']);
    const versions = output.split('\x1e').map((line) => line.trim()).filter(Boolean).map((line) => {
      const [sha, author, createdAt, summary, kind] = line.split('\x1f');
      return { sha, author, createdAt, summary, kind: kind?.trim() || 'agent' };
    });
    return { ...state, versions: versions.slice(0, 50), nextOffset: versions.length > 50 ? offset + 50 : null };
  });
}

/** Replace only tracked content. Platform files and hidden files are untouched. */
export async function replaceHistoryContent(root: string, content: ReadonlyMap<string, Buffer>): Promise<void> {
  for (const file of content.keys()) if (!allowedHistoryPath(file)) throw versionError('Invalid version path');
  const current = await contentFiles(root); // Also rejects symlinks before writing.
  for (const file of current) if (!content.has(file)) await fs.unlink(path.join(root, file));
  for (const [file, data] of content) {
    const absolute = path.join(root, file);
    // Remove only empty directories when a historical file replaces a folder.
    const stat = await fs.lstat(absolute).catch(() => undefined);
    if (stat?.isDirectory()) await removeEmptyTree(absolute);
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await fs.writeFile(absolute, data);
  }
}
export async function restoreDeckHistory(root: string, sha: string, revision: string, actor: HistoryActor) {
  return withDeckOperation(root, async () => {
    const state = await deckHistoryState(root);
    if (state.revision !== revision) throw Object.assign(new Error('The deck changed. Refresh history before restoring.'), { statusCode: 409 });
    const target = await readHistoryContent(root, sha);
    const before = await workingContent(root);
    await prepareDeckHistory(root, actor);
    try {
      await replaceHistoryContent(root, target);
      return await commitDeckHistory(root, actor, `Restore version ${sha.slice(0, 8)}`, { kind: 'restore' });
    } catch (error) {
      await replaceHistoryContent(root, before);
      throw error;
    }
  });
}

async function removeEmptyTree(directory: string): Promise<void> {
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && !entry.name.startsWith('.')) await removeEmptyTree(path.join(directory, entry.name));
  }
  // rmdir refuses to remove a directory that still contains any file.
  await fs.rmdir(directory);
}

import { AsyncLocalStorage } from 'node:async_hooks';

interface Owner { key: string; active: boolean }
const owners = new AsyncLocalStorage<Owner[]>();
const pending = new Map<string, Promise<void>>();

/** Serialises a complete read, change, and write operation in this server. */
export async function withStorageLock<T>(key: string, action: () => Promise<T>, rejectBusy = false): Promise<T> {
  const inherited = owners.getStore() ?? [];
  if (inherited.some((owner) => owner.key === key && owner.active)) return action();
  const previous = pending.get(key);
  if (previous && rejectBusy) throw Object.assign(new Error('A deck operation is already running. Try again when it finishes.'), { statusCode: 409 });
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  pending.set(key, current);
  await previous;
  const owner = { key, active: true };
  try {
    return await owners.run([...inherited, owner], action);
  } finally {
    owner.active = false;
    if (pending.get(key) === current) pending.delete(key);
    release();
  }
}

/** Rejects overlapping writes to one deck, including writes by the same user. */
export function withDeckOperation<T>(deckPath: string, action: () => Promise<T>): Promise<T> {
  return withStorageLock(`deck-operation:${deckPath}`, action, true);
}

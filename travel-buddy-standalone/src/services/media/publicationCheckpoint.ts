import { deleteSecure, getSecure, isNative, setSecure } from '../../lib/secureStore.ts';
import type { MessagingOwnerRequest } from '../observedOwnerSnapshot.ts'; import { tr } from '../../i18n/index.ts';

// Serialize the read/compare/write so an old screen cannot erase the next
// publication. Native writes must survive a read-back, with no memory fallback.
const active = new Set<string>();
let chain: Promise<unknown> = Promise.resolve();
function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const result = chain.then(operation);
  chain = result.catch(() => {});
  return result;
}
export const identifier = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v);
export function publicationCheckpoint<T extends { id: string; stage: string }>(
  owner: MessagingOwnerRequest, key: string, initial: T['stage'], validate: (item: T) => void,
) {
  const failure = () => new Error(tr('tripLive.couldNotVerifySavedPublicationProgress'));
  const read = () => isNative() ? getSecure(key) : sessionStorage.getItem(key);
  const check = () => { if (!owner.isCurrent()) throw failure(); };

  async function load(): Promise<T | null> {
    check();
    const raw = await read();
    check();
    if (raw === null) return null;
    const saved = JSON.parse(raw);
    const item = saved?.item;
    if (saved?.key !== key || !identifier(item?.id)) throw failure();
    validate(item);
    return item;
  }
  return {
    owner,
    claim() {
      if (!owner.isCurrent() || active.has(key)) return null;
      active.add(key);
      return () => { active.delete(key); };
    },
    load: () => serialize(load),
    save: (item: T) => serialize(async () => {
      const prior = await load();
      check();
      if (prior && (prior.id !== item.id || prior.stage !== initial)) throw failure();
      if (!prior && item.stage !== initial) throw failure();
      if (!identifier(item.id)) throw failure();
      validate(item);
      const value = JSON.stringify({ key, item });
      if (isNative()) await setSecure(key, value);
      else sessionStorage.setItem(key, value);
      if (await read() !== value) throw failure();
      check();
    }),
    clear: (item: T) => serialize(async () => {
      const prior = await load();
      check();
      if (!prior || prior.id !== item.id || prior.stage !== item.stage) return;
      if (isNative()) await deleteSecure(key);
      else sessionStorage.removeItem(key);
      if (await read() !== null) throw failure();
    }),
  };
}

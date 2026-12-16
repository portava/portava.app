// Foreground single-PUT checkpoints. The optional background runner must never
// pick these up. Only an explicit action in the original login resumes them.
import { deleteSecure, getSecure, isNative, setSecure } from '../../lib/secureStore.ts';
import { captureObservedOwnerSnapshot } from '../observedOwnerSnapshot.ts';
import type { CreatePostcardParams, CompleteUploadParams } from '../postcards.ts';

export interface PreparedPostcardMedia {
  uri: string;
  mimeType: string;
  fileName: string;
  fileSizeBytes: number;
  width?: number;
  height?: number;
  durationSeconds?: number;
  isVideo: boolean;
}

export type ForegroundPostcard =
  | { stage: 'create'; id: string; draft: CreatePostcardParams; media: PreparedPostcardMedia; overlay?: CompleteUploadParams['stampOverlay'] }
  | { stage: 'confirm'; id: string; args: [string, string, CompleteUploadParams] };

// Serialize the read/compare/write so an old screen cannot erase the next
// postcard. Native writes must survive a read-back, with no memory fallback.
const active = new Set<string>();
let chain: Promise<unknown> = Promise.resolve();
function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const result = chain.then(operation);
  chain = result.catch(() => {});
  return result;
}
const identifier = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const failure = () => new Error('Could not verify saved postcard progress.');

export function foregroundPostcard(tripId: string | null, layoverId: string | null) {
  const owner = captureObservedOwnerSnapshot();
  if (!owner) return null;
  const parts = [owner.ownerId, owner.sessionId, tripId ?? '', layoverId ?? ''];
  if (parts.some(v => v !== '' && !identifier(v))) return null;
  const key = 'postcard.v1.' + parts.join('.');
  const read = () => isNative() ? getSecure(key) : sessionStorage.getItem(key);
  const check = () => { if (!owner.isCurrent()) throw failure(); };

  async function load(): Promise<ForegroundPostcard | null> {
    check();
    const raw = await read();
    check();
    if (raw === null) return null;
    const saved = JSON.parse(raw);
    const item = saved?.item;
    if (saved?.key !== key || !identifier(item?.id)) throw failure();
    if (item.stage === 'confirm') {
      if (!Array.isArray(item.args) || item.args.length !== 3 || !identifier(item.args[0]) ||
          !identifier(item.args[1]) || typeof item.args[2]?.mimeType !== 'string' ||
          !(item.args[2].fileSizeBytes > 0)) throw failure();
    } else if (item.stage !== 'create' || !item.draft ||
        (item.draft.tripId ?? null) !== tripId || (item.draft.layoverSessionId ?? null) !== layoverId ||
        !['public','private','trip_only'].includes(item.draft.visibility) ||
        (item.draft.visibility === 'trip_only' && !tripId) ||
        typeof item.media?.uri !== 'string' || !item.media.uri ||
        typeof item.media.mimeType !== 'string' || typeof item.media.isVideo !== 'boolean' ||
        !Number.isFinite(item.media.fileSizeBytes)) throw failure();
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
    save: (item: ForegroundPostcard) => serialize(async () => {
      const prior = await load();
      check();
      if (prior && (prior.id !== item.id || prior.stage !== 'create')) throw failure();
      if (!prior && item.stage !== 'create') throw failure();
      const value = JSON.stringify({ key, item });
      if (isNative()) await setSecure(key, value);
      else sessionStorage.setItem(key, value);
      if (await read() !== value) throw failure();
      check();
    }),
    clear: (item: ForegroundPostcard) => serialize(async () => {
      const prior = await load();
      check();
      if (!prior || prior.id !== item.id || prior.stage !== item.stage) return;
      if (isNative()) await deleteSecure(key);
      else sessionStorage.removeItem(key);
      if (await read() !== null) throw failure();
    }),
  };
}

import { useCallback, useState } from 'react';
import { _evictBatchSignEntry } from '../lib/batchSignMedia.ts';
import { useHydratedMedia } from '../services/mediaUrl.ts';
import { isPrivateMediaRefOf, mediaSigningReference } from '../services/playbackUri.ts';
import { useMediaScopeKey } from './useMediaScopeKey.ts';

/**
 * The one signature a picture needs, asked for at the size it is drawn.
 *
 * Pass the stored reference, never an address that was signed elsewhere: a
 * caller that signs a size beside a component that signs the reference asks
 * twice, and can load the picture twice.
 *
 * `recover()` gives a sized private picture its second chance after a refused
 * signature or a failed load: a new signature, for the original. It returns
 * false when none is left (no size, a public picture, or already used).
 * `requestKey` moves whenever another address is needed: a new reference,
 * viewer or size.
 */
export function useSizedMedia(uri: string | null | undefined, width?: number) {
  const scopeKey = useMediaScopeKey();
  const owner = JSON.stringify([uri ?? null, scopeKey]);
  const [originalFor, setOriginalFor] = useState<string | null>(null);
  const size = uri && width && originalFor !== owner && isPrivateMediaRefOf(uri) ? width : undefined;
  const { resolved, sources } = useHydratedMedia(uri ? [uri] : [], size ? { width: size, quality: 80 } : undefined);
  const recover = useCallback(() => {
    if (!uri || !size) return false;
    _evictBatchSignEntry(mediaSigningReference(uri));
    setOriginalFor(owner);
    return true;
  }, [uri, size, owner]);
  return { resolved, sources, recover, requestKey: JSON.stringify([owner, size ?? null]) };
}

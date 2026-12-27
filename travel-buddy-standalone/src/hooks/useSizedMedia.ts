import { useCallback, useState } from 'react';
import { _evictBatchSignEntry } from '../lib/batchSignMedia.ts';
import { derivedVideoPosterRef, isVideoRef } from '../lib/media/videoPosterRef.ts';
import { useHydratedMedia } from '../services/mediaUrl.ts';
import { isPrivateMediaRefOf, mediaSigningReference } from '../services/playbackUri.ts';
import { useMediaScopeKey } from './useMediaScopeKey.ts';

/** What an image view may draw for `source`: never a video file, but the poster the server stores beside a private one. */
function stillOf(source: string | null | undefined): string | null {
  if (!source || !isVideoRef(source)) return source || null;
  return isPrivateMediaRefOf(source) ? derivedVideoPosterRef(source) : null;
}

/**
 * The one signature a picture needs, asked for at the size it is drawn.
 *
 * Pass the stored reference, never an address that was signed elsewhere: a
 * caller that signs a size beside a component that signs the reference asks
 * twice, and can load the picture twice.
 *
 * `uri` is what is signed and drawn, and the key into `resolved`: the reference
 * itself, the poster of a private video file, or null for a video without one.
 *
 * `recover()` gives a sized private picture its second chance after a refused
 * signature or a failed load: a new signature, for the original. It returns
 * false when none is left (no size, a public picture, a video's poster, or
 * already used). A poster that does not load was never made.
 * `waiting` says that the picture has no address only for the moment. It is asked
 * for again when the scope or the credentials of the viewer move.
 * `requestKey` moves whenever another address is needed: a new reference,
 * viewer or size.
 */
export function useSizedMedia(source: string | null | undefined, width?: number) {
  const scopeKey = useMediaScopeKey();
  const uri = stillOf(source);
  const owner = JSON.stringify([source ?? null, scopeKey]);
  const [originalFor, setOriginalFor] = useState<string | null>(null);
  const size = uri && width && originalFor !== owner && isPrivateMediaRefOf(uri) ? width : undefined;
  const { resolved, sources, waiting } = useHydratedMedia(uri ? [uri] : [], size ? { width: size, quality: 80 } : undefined);
  const recover = useCallback(() => {
    if (!uri || !size || uri !== source) return false;
    _evictBatchSignEntry(mediaSigningReference(uri));
    setOriginalFor(owner);
    return true;
  }, [uri, source, size, owner]);
  return { uri, resolved, sources, waiting: !!uri && waiting?.[uri] === true, recover, requestKey: JSON.stringify([owner, size ?? null]) };
}

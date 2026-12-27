import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { _evictBatchSignEntry } from '../lib/batchSignMedia.ts';
import { derivedVideoPosterRef, isVideoRef } from '../lib/media/videoPosterRef.ts';
import { useHydratedMedia } from '../services/mediaUrl.ts';
import { isPrivateMediaRefOf, mediaSigningReference } from '../services/playbackUri.ts';
import { sameMediaScope, useMediaScopeKey } from './useMediaScopeKey.ts';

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
 * A credential refresh of the same account does not ask again for an address
 * that needs no credential, or whose picture is drawn (`keep()`, on load). If
 * such an address fails later, `recover()` asks again under the new credential.
 * For an address that needs none it returns false: the failure stands until the
 * next refresh.
 *
 * `waiting` says that the picture has no address only for the moment. It is asked
 * for again when the scope or the credentials of the viewer move.
 * `requestKey` moves whenever another address is needed: a new reference,
 * viewer or size.
 */
export function useSizedMedia(source: string | null | undefined, width?: number) {
  'use no memo'; // `kept` is read while drawing
  const scopeKey = useMediaScopeKey();
  const uri = stillOf(source);
  const kept = useRef<{ uri: string; width?: number; key: string; until?: string } | null>(null);
  const [, askAgain] = useReducer((n: number) => n + 1, 0);
  const held = kept.current;
  const key = held && held.uri === uri && held.width === width && (held.until ?? scopeKey) === scopeKey && sameMediaScope(held.key, scopeKey) ? held.key : scopeKey;
  const owner = JSON.stringify([source ?? null, key]);
  const [originalFor, setOriginalFor] = useState<string | null>(null);
  const size = uri && width && originalFor !== owner && isPrivateMediaRefOf(uri) ? width : undefined;
  const { resolved, sources, waiting } = useHydratedMedia(uri ? [uri] : [], size ? { width: size, quality: 80 } : undefined, key);
  const keep = useCallback(() => { if (uri) kept.current = { uri, width, key }; }, [uri, width, key]);
  const request = uri ? sources?.[uri] : null;
  useEffect(() => { if (request && !request.headers) keep(); }, [request, keep]);
  const recover = useCallback(() => {
    const older = key !== scopeKey; // the address is from before the last credential refresh
    if (!uri || (older ? !request?.headers && !isPrivateMediaRefOf(uri) : !size || uri !== source)) {
      kept.current = uri ? { uri, width, key, until: scopeKey } : null; // a new key now would take the failure back
      return false;
    }
    kept.current = null;
    _evictBatchSignEntry(mediaSigningReference(uri));
    if (older) askAgain(); else setOriginalFor(owner);
    return true;
  }, [uri, source, width, size, owner, key, scopeKey, request]);
  return { uri, resolved, sources, waiting: !!uri && waiting?.[uri] === true, recover, keep, requestKey: JSON.stringify([owner, size ?? null]) };
}

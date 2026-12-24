/**
 * Media → Ask Compass handoff (pure). The Compass receiver (app/(tabs)/ai.tsx)
 * auto-submits a nonempty `prefillMessage` once and forwards `mediaId` to the API,
 * which resolves viewer-eligible facts from the media UUID. A producer therefore
 * carries exactly: a prompt, and — only for a real photo — that photo's UUID.
 * A place / zone / person / event / trip id is never a media id.
 */
import { ASK_COMPASS_DEFAULT_PROMPT } from '../services/mediaActions.ts'; import { tr, withoutMarks } from '../../../i18n/index.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isCanonicalId = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

export interface MediaCompassHandoff { prompt: string; mediaId?: string }

/** The honest copy shown where no safe context exists (nothing is sent). */
export const COMPASS_UNAVAILABLE_NOTICE = tr('compass.compassCantUseRightNow');

/** A visible place name as plain text: no control chars, quotes or brackets, bounded. */
export function plainPlaceName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.replace(/[\u0000-\u001f\u007f\u2028\u2029"“”`<>{}\[\]\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).trim();
  return s || null;
}

/**
 * Place question — only for a live (not cached) view of the canonical place the
 * viewer opened. The name is quoted data inside a fixed sentence, never the sentence.
 */
export function placeCompassHandoff(args: {
  placeId: string;
  view: { placeId?: string | null; placeName?: string | null } | null;
  cachedLabel: string | null;
}): MediaCompassHandoff | null {
  const { placeId, view, cachedLabel } = args;
  if (!isCanonicalId(placeId) || !view || cachedLabel) return null;
  if (view.placeId !== placeId) return null;
  const name = plainPlaceName(view.placeName);
  if (!name) return null;
  return { prompt: withoutMarks(tr('compass.tellMeAboutPlaceNamedWhatI', { name })) };
}

/** Photo question — binds the photo that is on screen at tap time. Neutral prompt. */
export function mediaCompassHandoff(mediaId: unknown): MediaCompassHandoff | null {
  return isCanonicalId(mediaId) ? { prompt: ASK_COMPASS_DEFAULT_PROMPT, mediaId } : null;
}

export function compassHref(h: MediaCompassHandoff) {
  return {
    pathname: '/(tabs)/ai',
    params: h.mediaId ? { prefillMessage: h.prompt, mediaId: h.mediaId } : { prefillMessage: h.prompt },
  };
}

/** Swallows a repeat press of the same handoff while the first is navigating. */
export function createPressGuard(windowMs = 1000, now: () => number = Date.now) {
  let lastKey: string | null = null;
  let lastAt = 0;
  return (key: string): boolean => {
    const t = now();
    if (key === lastKey && t - lastAt < windowMs) return false;
    lastKey = key;
    lastAt = t;
    return true;
  };
}

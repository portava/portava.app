import type { CanonicalPlace } from '../../types/canonicalPlace.ts';
import { resolveHeaderImage, type HeaderCandidate } from '../../lib/visuals/resolveHeaderImage.ts';

/**
 * The picture of the place itself, or nothing. A photograph of its kind (any cafe, any beach) is left out: it would pass
 * for this one. `isRepresentation` says that the picture was generated, which has to be told beside it.
 */
export function placePicture(place: Pick<CanonicalPlace, 'headerImageUrl' | 'headerImageSource' | 'imageUrl' | 'category'>): { url: string; isRepresentation: boolean } | null {
  // Build candidates with real source metadata so isRepresentation is correct.
  const candidates: HeaderCandidate[] = [];
  if (place.headerImageUrl) {
    candidates.push({ url: place.headerImageUrl, source: (place.headerImageSource as HeaderCandidate['source']) ?? 'provider' });
  }
  // Legacy imageUrl treated as provider (always a real photo, never AI).
  if (place.imageUrl && place.imageUrl !== place.headerImageUrl) {
    candidates.push({ url: place.imageUrl, source: 'provider' });
  }
  const found = resolveHeaderImage(candidates, { entityType: 'place', category: place.category });
  return found && found.source !== 'category_fallback' ? { url: found.url, isRepresentation: found.isRepresentation } : null;
}

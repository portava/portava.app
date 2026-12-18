/**
 * viewerContext — lightweight module-level singleton that passes the grid
 * items list to the media viewer so it can page between adjacent items.
 *
 * Set by GridFeed immediately before navigating to /media-viewer/[id].
 * Read by the viewer on mount (as a snapshot via useState initialiser).
 * Cleared after the viewer reads it so stale context never leaks.
 *
 * NOT a React context — avoids re-render churn and works across navigation
 * boundaries without provider nesting.
 */

import { currentDiscoveryScope, isCurrentDiscoveryScope, onDiscoveryScopeChange } from '../services/discoveryViewerScope.ts';
import { captureObservedOwnerSnapshot } from '../services/observedOwnerSnapshot.ts';

/** A scroll position and an adjacent-item list belong to the same Grid visit. */
export function captureGridAudience() {
  const scope = currentDiscoveryScope();
  const owner = captureObservedOwnerSnapshot();
  return () => isCurrentDiscoveryScope(scope) && (!owner || owner.isCurrent());
}

export interface ViewerContextItem {
  id: string;
  posterUrl: string | null;
  thumbnailUrl: string | null;
  mediaType: 'image' | 'video';
  /** True when the post was GPS-verified at the tagged location at upload time. */
  locationVerified?: boolean;
  /** Human-readable location name for the verified stamp overlay. */
  locationName?: string | null;
}

interface ViewerContextState {
  items: ViewerContextItem[];
  initialIndex: number;
}

const empty: ViewerContextState = { items: [], initialIndex: 0 };
let pending: { value: ViewerContextState; current: () => boolean } | undefined;
onDiscoveryScopeChange(() => clearViewerContext());

/**
 * Call before navigating to /media-viewer/[id] so the viewer can page
 * between all grid items, not just the tapped one.
 */
export function setViewerContext(
  items: ViewerContextItem[],
  initialId: string,
): void {
  const idx = items.findIndex((i) => i.id === initialId);
  pending = idx < 0 ? undefined : { value: { items, initialIndex: idx }, current: captureGridAudience() };
}

/**
 * Read only for the intended route, before the viewer consumes this visit.
 * Visiting a different route must not take over the pending list.
 */
export function getViewerContext(destination?: string): ViewerContextState {
  if (pending && !pending.current()) pending = undefined;
  const value = pending?.value;
  if (!value || (destination !== undefined && value.items[value.initialIndex]?.id !== destination)) return empty;
  return value;
}

/** Call once the viewer has consumed the context so it doesn't persist. */
export function clearViewerContext(consumed?: ViewerContextState): void {
  if (!consumed || pending?.value === consumed) pending = undefined;
}

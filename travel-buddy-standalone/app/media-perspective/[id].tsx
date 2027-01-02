/**
 * /media-perspective/[id] — the §14 CONTEXTUAL media viewer route.
 *
 * A NEW, additive route for the World-first Media shell. Where the generic
 * viewer at /media-viewer/[id] pages a flat feed of grid items, this one shows
 * a perspective in the context of its entity and lets the user move between the
 * entity's OTHER perspectives (the entry-context collection) — never a global
 * stranger feed (§46.2). The generic viewer and the media tab are untouched.
 *
 * The entry-context collection is staged by the mosaic that opened it
 * (setPerspectiveViewerContext) and read here once on mount. A deep-link with no
 * staged context reads null and the screen renders a clean empty state (§33/§39).
 */
import React, { useEffect, useRef, useState } from 'react';
import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx';
import { router, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';

import { MediaPerspectiveViewerScreen } from '../../src/features/media/screens/MediaPerspectiveViewerScreen.tsx';
import { useInputAccountEpoch } from '../../src/platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { compassHref } from '../../src/features/media/state/compassHandoff.ts';
import {
  getPerspectiveViewerContext,
  clearPerspectiveViewerContext,
  type PerspectiveViewerHandoff,
} from '../../src/features/media/state/perspectiveViewerContext.ts';

/** Remounts on a block, unfollow or account change, so an open collection does not outlive the access it was opened with. */
export default function MediaPerspectiveRoute() {
  return <PerspectiveForAccess key={useInputAccountEpoch()} />;
}

function PerspectiveForAccess() {
  const { id } = useLocalSearchParams<{ id: string }>();

  // Snapshot the staged entry-context collection on mount (singleton bridge).
  const [handoff] = useState<PerspectiveViewerHandoff | null>(() => getPerspectiveViewerContext());

  // Clear the staged context so it never leaks into a later open.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearPerspectiveViewerContext();
    };
  }, []);

  const initialMediaId = handoff?.initialMediaId ?? id ?? null;

  return (
    <>
      <FrontStatusBar style="light" />
      <MediaPerspectiveViewerScreen
        input={handoff?.input ?? null}
        initialMediaId={initialMediaId}
        onClose={() => returnToPreviousScreen('/(tabs)/media')}
        onViewPlace={(placeId) => router.push(`/place/${placeId}` as never)}
        onCompassHandoff={(h) => { if (alive.current) router.push(compassHref(h) as never); }}
        // §7 context sheet: each edge links to its canonical home (census-media §19).
        onNavigate={(href) => router.push(href as never)}
      />
    </>
  );
}

/**
 * Your history at a place — /memory/place-history?placeId=&label= (HM-F11).
 *
 * `GET /memories/places/:placeId`: §18 PlaceMemoryProjection, OWNER-PRIVATE —
 * the viewer's own Memories at that place, oldest visit first. The place id is
 * the only input; the owner is the session.
 */
import React, { useCallback } from 'react';
import { firstParam } from '../../src/lib/routeParams.ts';
import { useLocalSearchParams } from 'expo-router';
import { MemoryRowsScreen, formatMemoryDate, placeLine, type MemoryRowsLoad } from '../../src/features/memories/social/MemoryRowsScreen.tsx';
import { getMemoryPlaceHistory } from '../../src/services/memorySocial.ts'; import { errorCopy } from '../../src/lib/errorCopy.ts'; import { tr } from '../../src/i18n/index.ts';

export default function MemoryPlaceHistoryRoute() {
  const params = useLocalSearchParams<{ placeId?: string; label?: string }>();
  const placeId = firstParam(params.placeId);
  const label = firstParam(params.label) || tr('memories.thisPlace2');
  const load = useCallback<MemoryRowsLoad>(async access => {
    if (!placeId) return { ok: false, message: tr('memories.noPlaceWasGiven') };
    const res = await getMemoryPlaceHistory(placeId, access);
    if (!res.ok) return { ok: false, message: errorCopy(res.message, tr('memories.yourMemoriesPlaceCouldNotLoaded')) };
    return {
      ok: true,
      truncated: res.truncated,
      rows: res.rows.map((r) => ({
        memoryId: r.memory_id,
        title: r.title || tr('memories.untitledMemory'),
        subtitle: placeLine(r.location_city, r.location_country),
        meta: [r.visit_index ? tr('memories.visitNumber', { number: r.visit_index }) : null, formatMemoryDate(r.occurred_at)].filter(Boolean).join(' · ') || null,
      })),
    };
  }, [placeId]);
  return (
    <MemoryRowsScreen key={placeId}
      testID="memory-place-history-screen"
      title={tr('memories.yourHistoryAt2', { label })}
      intro={tr('memories.onlyCanSee')}
      load={load}
      emptyTitle={tr('memories.noMemoriesHereYet')}
      emptyBody={tr('memories.memoriesMakePlaceWillShowUpHere')}
    />
  );
}

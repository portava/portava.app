/**
 * Your memories with one person — /memory/people-history?personId=&name= (HM-F11).
 *
 * `GET /memories/people/:personId`: §18 PeopleMemoryProjection — the viewer's
 * OWN Memories on which that person APPROVED their tag. A pending or removed
 * tag is not a shared experience, and a block ends shared history in both
 * directions (the server answers not_found).
 */
import React, { useCallback } from 'react';
import { firstParam } from '../../src/lib/routeParams.ts';
import { useLocalSearchParams } from 'expo-router';
import { MemoryRowsScreen, formatMemoryDate, placeLine, type MemoryRowsLoad } from '../../src/features/memories/social/MemoryRowsScreen.tsx';
import { getMemoryPeopleHistory } from '../../src/services/memorySocial.ts'; import { errorCopy } from '../../src/lib/errorCopy.ts'; import { tr } from '../../src/i18n/index.ts';

export default function MemoryPeopleHistoryRoute() {
  const params = useLocalSearchParams<{ personId?: string; name?: string }>();
  const personId = firstParam(params.personId);
  const name = firstParam(params.name);
  const load = useCallback<MemoryRowsLoad>(async access => {
    if (!personId) return { ok: false, message: tr('circle.noPersonWasGiven') };
    const res = await getMemoryPeopleHistory(personId, access);
    if (!res.ok) return { ok: false, message: res.kind === 'not_found' ? tr('circle.thereNoSharedHistoryPerson') : errorCopy(res.message, tr('circle.thisHistoryCouldNotLoaded')) };
    return {
      ok: true,
      truncated: res.truncated,
      rows: res.rows.map((r) => ({
        memoryId: r.memory_id,
        title: r.title || tr('circle.untitledMemory'),
        subtitle: placeLine(r.location_city, r.location_country),
        meta: formatMemoryDate(r.occurred_at),
      })),
    };
  }, [personId]);
  return (
    <MemoryRowsScreen key={personId}
      testID="memory-people-history-screen"
      title={name ? tr('circle.youAnd', { name }) : tr('circle.youAndThisPerson')}
      intro={tr('circle.yourMemoriesWhereTheyApprovedBeingTagged')}
      load={load}
      emptyTitle={tr('circle.noSharedMemoriesYet')}
      emptyBody={tr('circle.whenSomeoneApprovesTagOneMemoriesShows')}
    />
  );
}

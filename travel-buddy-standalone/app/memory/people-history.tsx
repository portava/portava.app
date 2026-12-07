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
import { MemoryRowsContent, formatMemoryDate, placeLine, type MemoryRowsState } from '../../src/features/memories/social/MemoryRowsScreen.tsx';
import { useTagDisplayRead } from '../../src/hooks/useTagDisplayRead.ts';
import { getMemoryPeopleHistory } from '../../src/services/memorySocial.ts';

export default function MemoryPeopleHistoryRoute() {
  const params = useLocalSearchParams<{ personId?: string }>();
  const personId = firstParam(params.personId);
  const load = useCallback(async () => {
    if (!personId) return { ok: false as const, message: 'No person was given.' };
    const res = await getMemoryPeopleHistory(personId);
    if (!res.ok) return { ok: false as const, message: res.kind === 'not_found' ? 'There is no shared history with this person.' : res.message };
    return { ok: true as const, data: res, grant: res.tagDisplayGrant };
  }, [personId]);
  const read = useTagDisplayRead(personId ?? '', load);
  let state: MemoryRowsState;
  if (read.loading) state = { kind: 'loading' };
  else if (read.error || !read.tagsVisible || !read.data || (personId === read.viewerId && !read.ownTagsVisible)) {
    state = { kind: 'error', message: read.error || 'Shared history could not be verified.' };
  } else {
    state = { kind: 'ready', truncated: read.data.truncated, rows: read.data.rows.map(r => ({
      memoryId: r.memory_id, title: r.title || 'Untitled memory',
      subtitle: placeLine(r.location_city, r.location_country), meta: formatMemoryDate(r.occurred_at),
    })) };
  }
  return (
    <MemoryRowsContent
      testID="memory-people-history-screen"
      title="Shared memories"
      intro="Your memories where they approved being tagged. Only you can see this."
      state={state} run={read.reload}
      emptyTitle="No shared memories yet"
      emptyBody="When someone approves a tag on one of your memories, it shows up here."
    />
  );
}

/**
 * Your memory timeline — /memory/timeline (HM-F11).
 *
 * `GET /memories/timeline`: §18 MemoryTimelineProjection, OWNER-PRIVATE. The
 * server derives the owner from the session; this route takes no owner param,
 * so it can only ever show the viewer's own timeline.
 */
import React, { useCallback } from 'react';
import { MemoryRowsContent, formatMemoryDate, placeLine, type MemoryRowsState } from '../../src/features/memories/social/MemoryRowsScreen.tsx';
import { useTagDisplayRead } from '../../src/hooks/useTagDisplayRead.ts';
import { getMemoryTimeline } from '../../src/services/memorySocial.ts';
import { CandidateInbox } from '../../src/features/memories/candidates/CandidateInbox.tsx';
import { SharedExperienceInvitations } from '../../src/features/memories/SharedExperienceInvitations.tsx';
import { Pressable, Text } from 'react-native';
import { router } from 'expo-router';
import { color, space } from '../../src/theme/tokens.ts';

export default function MemoryTimelineRoute() {
  const load = useCallback(async () => {
    const res = await getMemoryTimeline();
    if (!res.ok) return res;
    return { ok: true as const, data: res, grant: res.tagDisplayGrant };
  }, []);
  const read = useTagDisplayRead('timeline', load);
  let state: MemoryRowsState;
  if (read.loading) state = { kind: 'loading' };
  else if (!read.data) state = { kind: 'error', message: read.error };
  else {
    state = { kind: 'ready', truncated: read.data.truncated, rows: read.data.rows.map(row => {
      const people = read.tagsVisible ? row.people?.filter(person => person !== read.viewerId || read.ownTagsVisible).length ?? 0 : 0;
      const photos = row.media_count ?? 0;
      const bits = [formatMemoryDate(row.occurred_at), photos ? `${photos} photo${photos === 1 ? '' : 's'}` : null,
        people ? `with ${people} ${people === 1 ? 'person' : 'people'}` : null];
      return { memoryId: row.memory_id, title: row.title || 'Untitled memory', subtitle: placeLine(row.location_city, row.location_country), meta: bits.filter(Boolean).join(' · ') || null };
    }) };
  }
  return (
    <MemoryRowsContent
      testID="memory-timeline-screen"
      title="Your timeline"
      intro="Only you can see this."
      header={<><Pressable accessibilityRole="button" onPress={() => router.push('/memory/chapters' as never)} style={{ padding: space.lg }}><Text style={{ color: color.deep }}>Your Life Chapters</Text></Pressable><SharedExperienceInvitations /><CandidateInbox /></>}
      state={state} run={read.reload}
      emptyTitle="No memories yet"
      emptyBody="Memories you make from your trips and places will line up here."
    />
  );
}

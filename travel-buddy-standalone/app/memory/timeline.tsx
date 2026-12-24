/**
 * Your memory timeline — /memory/timeline (HM-F11).
 *
 * `GET /memories/timeline`: §18 MemoryTimelineProjection, OWNER-PRIVATE. The
 * server derives the owner from the session; this route takes no owner param,
 * so it can only ever show the viewer's own timeline.
 */
import React, { useCallback } from 'react';
import { MemoryRowsScreen, formatMemoryDate, placeLine, type MemoryRowsLoad } from '../../src/features/memories/social/MemoryRowsScreen.tsx';
import { getMemoryTimeline } from '../../src/services/memorySocial.ts';
import { CandidateInbox } from '../../src/features/memories/candidates/CandidateInbox.tsx';
import { SharedExperienceInvitations } from '../../src/features/memories/SharedExperienceInvitations.tsx';
import { Pressable, Text } from 'react-native';
import { router } from 'expo-router';
import { color, space } from '../../src/theme/tokens.ts'; import { errorCopy } from '../../src/lib/errorCopy.ts'; import { tr } from '../../src/i18n/index.ts';

export default function MemoryTimelineRoute() {
  const load = useCallback<MemoryRowsLoad>(async access => {
    const res = await getMemoryTimeline(access);
    if (!res.ok) return { ok: false, message: errorCopy(res.message, tr('memories.yourTimelineCouldNotLoadedPlease')) };
    return {
      ok: true,
      truncated: res.truncated,
      rows: res.rows.map((r) => {
        const people = r.people?.length ?? 0;
        const photos = r.media_count ?? 0;
        const bits = [formatMemoryDate(r.occurred_at), photos ? tr('memories.photoCount', { count: photos }) : null, people ? tr('memories.withPeople', { count: people }) : null];
        return { memoryId: r.memory_id, title: r.title || tr('memories.untitledMemory'), subtitle: placeLine(r.location_city, r.location_country), meta: bits.filter(Boolean).join(' · ') || null };
      }),
    };
  }, []);
  return (
    <MemoryRowsScreen
      testID="memory-timeline-screen"
      title={tr('memories.yourTimeline')}
      intro={tr('memories.onlyCanSee')}
      header={access => <><Pressable accessibilityRole="button" onPress={() => access.isCurrent() && router.push('/memory/chapters' as never)} style={{ padding: space.lg }}><Text style={{ color: color.deep }}>{tr('memories.yourLifeChapters')}</Text></Pressable><SharedExperienceInvitations access={access} /><CandidateInbox access={access} /></>}
      load={load}
      emptyTitle={tr('memories.noMemoriesYet')}
      emptyBody={tr('memories.memoriesMakeFromTripsPlacesWillLine')}
    />
  );
}

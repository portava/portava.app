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
import { View } from 'react-native';
import { router } from 'expo-router';
import { BookOpen } from 'lucide-react-native';
import { BOOK_PAD, BookRow } from '../../src/features/passport/book.tsx'; import { errorCopy } from '../../src/lib/errorCopy.ts';

export default function MemoryTimelineRoute() {
  const load = useCallback<MemoryRowsLoad>(async access => {
    const res = await getMemoryTimeline(access);
    if (!res.ok) return { ok: false, message: errorCopy(res.message, 'Your timeline could not be loaded. Please try again.') };
    return {
      ok: true,
      truncated: res.truncated,
      rows: res.rows.map((r) => {
        const people = r.people?.length ?? 0;
        const items = r.media_count ?? 0; // every photo AND video; the projection sends no kinds, so the word is "item"
        const bits = [formatMemoryDate(r.occurred_at), items ? `${items} item${items === 1 ? '' : 's'}` : null, people ? `with ${people} ${people === 1 ? 'person' : 'people'}` : null];
        return { memoryId: r.memory_id, title: r.title || 'Untitled memory', subtitle: placeLine(r.location_city, r.location_country), meta: bits.filter(Boolean).join(' · ') || null, date: r.occurred_at };
      }),
    };
  }, []);
  return (
    <MemoryRowsScreen
      testID="memory-timeline-screen"
      title="Your timeline"
      statement={['Day by', 'day']}
      intro="Only you can see this."
      header={access => (
        <View style={{ paddingHorizontal: BOOK_PAD, paddingTop: 14, gap: 16 }}>
          <BookRow icon={BookOpen} title="Your Life Chapters" sub="People and places you return to" onPress={() => { if (access.isCurrent()) router.push('/memory/chapters' as never); }} />
          <SharedExperienceInvitations access={access} />
          <CandidateInbox access={access} />
        </View>
      )}
      load={load}
      emptyTitle="No memories yet"
      emptyBody="Memories you make from your trips and places will line up here."
      emptyScene="boat"
    />
  );
}

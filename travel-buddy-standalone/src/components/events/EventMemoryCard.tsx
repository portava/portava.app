/**
 * EventMemoryCard — "Save as memory" for a completed event (PLAT-F30).
 *
 * Offered once the server has completed the event, to the host, co-hosts and
 * Going attendees (lib/eventCommunity.ts `canSaveEventAsMemory`, mirroring
 * POST /api/events/:id/memory). The memory is the saver's own Passport memory;
 * saving twice returns the same one (`alreadySaved`), so the card says
 * "Saved" either way and links to the Passport. A refusal is shown as the
 * server's message, never as a saved memory.
 */
import React, { useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { BookHeart, CircleCheck } from 'lucide-react-native';
import { convertEventToMemory, type EventDetail } from '../../services/events.ts';
import { canSaveEventAsMemory } from '../../lib/eventCommunity.ts';
import { brand, corner, voice } from '../../theme/brand.ts'; import { PillButton } from './EventKit.tsx'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../lib/errorCopy.ts';

interface Props {
  event: Pick<EventDetail, 'id' | 'state' | 'isHost' | 'myRole' | 'myRsvp'>;
}

export function EventMemoryCard({ event }: Props) {
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!canSaveEventAsMemory(event)) return null;

  async function save() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const res = await convertEventToMemory(event.id);
    setBusy(false);
    if (res.ok && res.data?.memoryId) { setSaved(true); return; }
    setError(errorCopy(res.message, 'The memory was not saved. Please try again.', UNCONFIRMED_CHANGE));
  }

  return (
    <View style={s.card} testID="event-memory-card">
      <View style={s.words}>
        <Text accessibilityRole="header" style={s.title}>{saved ? 'Saved to your Passport' : 'Keep this event'}</Text>
        <Text style={s.sub}>{saved ? 'It is one of your memories now.' : 'Save it as a memory in your Passport.'}</Text>
      </View>
      {saved ? (
        <PillButton small tone="light" icon={CircleCheck} label="View" onPress={() => router.push('/(tabs)/passport' as any)} accessibilityLabel="View in Passport" />
      ) : (
        <PillButton small icon={BookHeart} label="Save" onPress={save} disabled={busy} busy={busy} accessibilityLabel="Save as memory" testID="event-memory-save" />
      )}
      {error ? <Text style={s.error} testID="event-memory-error">{error}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  card:  { marginHorizontal: 16, marginTop: 36, borderRadius: corner.card, padding: 24, gap: 18, backgroundColor: brand.ink },
  words: { gap: 6 },
  title: { ...voice.section, color: brand.paper },
  sub:   { fontSize: 16, lineHeight: 22, letterSpacing: -0.25, color: brand.onInk },
  error: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: '#FFB4A6' },
});

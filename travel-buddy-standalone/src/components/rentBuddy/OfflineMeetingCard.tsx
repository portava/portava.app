import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { MapPin } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { useSession } from '../../context/SessionContext.tsx';
import { readMeetingCard, forgetMeetingCard, type MeetingCard } from '../../services/rabMeetingCard.ts';
import { dayTime } from '../../lib/dateTime/dayTime.ts';
import { zoneWords } from '../../lib/meetupTime.ts';
import { SmallButton } from '../ui/SmallButton.tsx';

export function OfflineMeetingCard({ bookingId }: { bookingId?: string }) {
  const { userId, accountStatus } = useSession();
  return userId && (!accountStatus || accountStatus === 'active') ? (
    <SavedCard key={userId + '/' + (bookingId ?? '')} user={userId} booking={bookingId} />
  ) : null;
}
function SavedCard({ user, booking }: { user: string; booking?: string }) {
  'use no memo'; const [card, setCard] = useState<MeetingCard | null>(null);
  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    void readMeetingCard(user)
      .then((c) => {
        if (current && c && (!booking || booking === c.bookingId)) {
          setCard(c);
          timer = setTimeout(() => setCard(null), Math.max(0, c.expiresAt - Date.now()));
        }
      })
      .catch(() => {});
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [user, booking]);
  if (!card || Date.now() >= card.expiresAt) return null;
  const when = new Date(card.startsAt).toLocaleString(undefined, { timeZone: card.zone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return (
    <View accessibilityLabel="Saved offline meeting card" style={s.card}>
      <Text style={s.quiet}>Saved meeting details</Text>
      <View style={s.place}>
        <MapPin size={24} strokeWidth={2.3} color={brand.ink} />
        <Text style={s.name}>{card.place}</Text>
      </View>
      <Text style={s.when}>
        {when} ({zoneWords(card.zone)})
      </Text>
      <Text style={[s.quiet, s.checked]}>Last checked {dayTime(card.checkedAt)}. Reconnect to verify changes.</Text>
      <SmallButton
        label="Remove saved card"
        onPress={() => {
          void forgetMeetingCard(user, card.bookingId)
            .then(() => setCard(null))
            .catch(() => {});
        }}
      />
    </View>
  );
}

// It is drawn over a photograph and on white pages, so it brings its own ground.
const s = StyleSheet.create({
  card: { padding: 20, gap: 6, borderRadius: corner.ticket, backgroundColor: brand.tint },
  place: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  name: { ...voice.section, color: brand.ink, flex: 1 },
  when: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  quiet: { fontSize: 14, lineHeight: 20, letterSpacing: -0.15, color: brand.secondary },
  checked: { marginBottom: 8 },
});

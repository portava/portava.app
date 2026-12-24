import React, { useEffect, useState } from 'react';
import { Button, Text, View } from 'react-native';
import { useSession } from '../../context/SessionContext.tsx';
import { readMeetingCard, forgetMeetingCard, type MeetingCard } from '../../services/rabMeetingCard.ts'; import { meetingPlaceText } from '../../lib/rentBuddyPublicZones.ts'; import { formatDateTime, tr } from '../../i18n/index.ts';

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
  const when = formatDateTime(card.startsAt, { timeZone: card.zone });
  return (
    <View accessibilityLabel={tr('buddyBooking.savedOfflineMeetingCard')} style={{ padding: 16, gap: 6 }}>
      <Text>{tr('buddyBooking.savedMeetingDetails')}</Text>
      <Text>{meetingPlaceText(card.place)}</Text>
      <Text>
        {when} ({card.zone})
      </Text>
      <Text>{tr('buddyBooking.lastCheckedReconnectVerifyChanges', { dateTime: formatDateTime(card.checkedAt) })}</Text>
      <Button
        title={tr('buddyBooking.removeSavedCard')}
        onPress={() => {
          void forgetMeetingCard(user, card.bookingId)
            .then(() => setCard(null))
            .catch(() => {});
        }}
      />
    </View>
  );
}

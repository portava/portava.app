/**
 * Event invites screen — /events/invites
 *
 * Shows pending event invites with accept / decline actions.
 */
import React, { useCallback, useState } from 'react';
import { View, StyleSheet, RefreshControl, Alert } from 'react-native';
import { router, useFocusEffect } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Inbox } from 'lucide-react-native';
import {
  getMyEventInvites, acceptEventInvite, declineEventInvite,
  type EventInvite,
} from '../../src/services/events';
import { PAGE_EDGE, PillButton } from '../../src/components/events/EventKit';
import { InviteTicket, answerRow } from '../../src/components/events/InviteTicket';
import { ListFault, ListPage, ListWaiting } from '../../src/components/events/ListKit';
import { EmptyState } from '../../src/components/ui/EmptyState';
import { brand } from '../../src/theme/brand';
import { eventWhen } from '../../src/lib/eventDateTime';
import { formatEventLocation } from '../../src/lib/location/formatEventLocation'; import { errorCopy } from '../../src/lib/errorCopy'; import { knownIdentityText } from '../../src/lib/identityLine';

export default function EventInvitesScreen() {
  const insets = useSafeAreaInsets();
  const [invites, setInvites] = useState<EventInvite[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    const res = await getMyEventInvites();
    if (!res.ok) setError(errorCopy(res.message, 'Failed to load invites'));
    else setInvites(res.data?.invites ?? []);
    setLoading(false);
    setRefreshing(false);
  }, []);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  async function handleAccept(invite: EventInvite) {
    setActionLoading(invite.id);
    const res = await acceptEventInvite(invite.eventId, invite.id);
    setActionLoading(null);
    if (res.ok) {
      setInvites((prev) => prev.filter((i) => i.id !== invite.id));
      router.push(`/event/${invite.eventId}` as any);
    } else {
      Alert.alert("Couldn't accept invite", errorCopy(res.message, 'Please try again.'));
    }
  }

  async function handleDecline(invite: EventInvite) {
    setActionLoading(invite.id);
    const res = await declineEventInvite(invite.eventId, invite.id);
    setActionLoading(null);
    if (res.ok) setInvites((prev) => prev.filter((i) => i.id !== invite.id));
    else Alert.alert("Couldn't decline invite", errorCopy(res.message, 'Please try again.'));
  }

  const pending = invites.filter((i) => i.status === 'pending');

  return (
    <ListPage
      top={insets.top}
      bottom={insets.bottom + 40}
      onBack={() => returnToPreviousScreen('/(tabs)/events')}
      lead={pending.length > 0 ? `${pending.length} event` : 'Event'}
      accent={pending.length === 1 ? 'invite' : 'invites'}
      label={pending.length > 0 ? `Event Invites, ${pending.length}` : 'Event Invites'}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor={brand.orange} />
      }
    >
      {loading ? (
        <ListWaiting photo={false} />
      ) : error ? (
        <ListFault onRetry={() => load()}>{error}</ListFault>
      ) : pending.length === 0 ? (
        <View style={styles.empty}>
          <EmptyState icon={Inbox} title="No pending invites" description="Event invites from your friends will appear here." />
        </View>
      ) : pending.map((invite) => {
        const ev = invite.event;
        const busy = actionLoading === invite.id;
        return (
          <InviteTicket
            key={invite.id}
            from={invite.inviter ? { user: invite.inviter, avatarUrl: invite.inviter.avatarUrl, name: knownIdentityText(invite.inviter) ?? 'Someone' } : null}
            line="invited you to an event"
            title={ev?.title}
            when={ev?.startsAt ? eventWhen(ev.startsAt, ev.timezone) : null}
            place={ev?.locationName ? formatEventLocation(ev.locationName, ev.city) : null}
            onOpen={ev ? () => router.push(`/event/${ev.id}` as any) : undefined}
          >
            <View style={answerRow.row}>
              <PillButton label="Accept" accessibilityLabel="Accept" busy={busy} disabled={busy} style={answerRow.wide} onPress={() => handleAccept(invite)} />
              <PillButton tone="raised" label="Decline" accessibilityLabel="Decline" accessibilityState={{ busy }} disabled={busy} style={answerRow.wide} onPress={() => handleDecline(invite)} />
            </View>
          </InviteTicket>
        );
      })}
    </ListPage>
  );
}

const styles = StyleSheet.create({
  empty: { marginHorizontal: -PAGE_EDGE },
});

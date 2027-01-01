/**
 * Meetup invites inbox — /meetups/invites (PLAT-F31)
 *
 * Reads GET /api/me/meetup-invites: pending invites (answer Going / Maybe /
 * Can't go through POST /api/meetups/:id/rsvp) and, for invites already
 * answered, a notice once the organiser has confirmed the time. Reached from
 * the Meetups header.
 *
 * States are true: loading; an error with Retry (the server answers an
 * unreadable inbox with an error, never an empty list); an empty inbox only
 * when the read succeeded and held nothing.
 */
import React, { useCallback, useState } from 'react';
import { View, Text, Pressable, ActivityIndicator, StyleSheet, RefreshControl } from 'react-native';
import { router, useFocusEffect } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronRight, Inbox } from 'lucide-react-native';
import {
  getMyMeetupInvites, rsvpMeetup, type MeetupInvite, type RsvpStatus,
} from '../../src/services/meetups.ts';
import { splitMeetupInbox } from '../../src/lib/meetupInvites.ts';
import { showMeetupDay, showMeetupTime } from '../../src/lib/meetupTime.ts';
import { FAULT_ON_INK } from '../../src/components/events/HostKit.tsx';
import { PAGE_EDGE, PillButton } from '../../src/components/events/EventKit.tsx';
import { InviteTicket, answerRow } from '../../src/components/events/InviteTicket.tsx';
import { ListFault, ListHeading, ListPage, ListWaiting } from '../../src/components/events/ListKit.tsx';
import { MeetupDay } from '../../src/components/meetups/MeetupDay.tsx';
import { rowText } from '../../src/components/events/EventRow.tsx';
import { EmptyState } from '../../src/components/ui/EmptyState.tsx';
import { brand } from '../../src/theme/brand.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../src/lib/errorCopy.ts';

const BLOCK_LABEL: Record<string, string> = { morning: 'Morning', afternoon: 'Afternoon', evening: 'Evening', late: 'Late' };

function whenLine(m: NonNullable<MeetupInvite['meetup']>): string {
  const start = showMeetupDay(m.startsAt);
  if (start) return `${start} · ${showMeetupTime(m.startsAt)}`;
  const block = m.timeBlock ? BLOCK_LABEL[m.timeBlock] ?? m.timeBlock : null;
  const day = showMeetupDay(m.approximateDate);
  if (day) return block ? `${day} · ${block}` : day;
  return block ? `${block} · time being voted on` : 'Time being voted on';
}

function inviterName(c: MeetupInvite['creator']): string {
  if (!c) return 'Someone';
  return c.name ?? (c.handle ? `@${c.handle}` : 'Someone');
}

export default function MeetupInvitesScreen() {
  const insets = useSafeAreaInsets();
  const [invites, setInvites] = useState<MeetupInvite[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null);

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true); else setLoading(true);
    setError(null);
    const res = await getMyMeetupInvites();
    if (!res.ok || !Array.isArray(res.data?.invites)) setError(errorCopy(res.message, "We couldn't load your meetup invites."));
    else setInvites(res.data!.invites);
    setLoading(false);
    setRefreshing(false);
  }, []);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  async function answer(invite: MeetupInvite, status: Exclude<RsvpStatus, 'pending' | 'cancelled'>) {
    if (busy) return;
    setBusy(invite.inviteId);
    setRowError(null);
    const res = await rsvpMeetup(invite.meetupId, status);
    setBusy(null);
    if (!res.ok) { setRowError({ id: invite.inviteId, message: errorCopy(res.message, 'Your answer was not saved. Please try again.', UNCONFIRMED_CHANGE) }); return; }
    setInvites((prev) => prev.filter((i) => i.inviteId !== invite.inviteId));
    if (status !== 'declined') router.push(`/meetup/${invite.meetupId}` as any);
  }

  const { pending, confirmations } = splitMeetupInbox(invites);

  return (
    <ListPage
      top={insets.top}
      bottom={insets.bottom + 40}
      onBack={() => returnToPreviousScreen('/meetups')}
      lead={pending.length > 0 ? `${pending.length} meetup` : 'Meetup'}
      accent={pending.length === 1 ? 'invite' : 'invites'}
      label={pending.length > 0 ? `Meetup Invites, ${pending.length}` : 'Meetup Invites'}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor={brand.orange} />}
    >
      {loading ? (
        <ListWaiting photo={false} testID="meetup-invites-loading" />
      ) : error ? (
        <ListFault testID="meetup-invites-error" onRetry={() => load()}>{error}</ListFault>
      ) : invites.length === 0 ? (
        <View style={styles.empty} testID="meetup-invites-empty">
          <EmptyState icon={Inbox} title="No meetup invites" description="When a friend invites you to a meetup, it shows up here." />
        </View>
      ) : (
        <>
          {pending.map((inv) => {
            const m = inv.meetup;
            const isBusy = busy === inv.inviteId;
            return (
              <InviteTicket
                key={inv.inviteId}
                testID={`meetup-invite-${inv.inviteId}`}
                from={{ user: inv.creator, avatarUrl: inv.creator?.avatarUrl, name: inviterName(inv.creator) }}
                line="invited you to a meetup"
                title={m?.title}
                when={m ? whenLine(m) : null}
                place={m?.locationName}
                onOpen={m ? () => router.push(`/meetup/${m.id}` as any) : undefined}
                role="link"
              >
                {rowError?.id === inv.inviteId ? <Text accessibilityRole="alert" style={styles.rowError}>{rowError.message}</Text> : null}
                <View style={[answerRow.row, styles.answers]}>
                  {isBusy ? <ActivityIndicator accessible accessibilityLabel="Sending your answer" color={brand.paper} /> : (
                    <>
                      <PillButton label="Going" accessibilityLabel="Going" style={answerRow.third} onPress={() => answer(inv, 'going')} />
                      <PillButton tone="raised" label="Maybe" accessibilityLabel="Maybe" style={answerRow.third} onPress={() => answer(inv, 'maybe')} />
                      <PillButton tone="raised" label="Can't go" accessibilityLabel="Can't go" style={answerRow.third} onPress={() => answer(inv, 'declined')} />
                    </>
                  )}
                </View>
              </InviteTicket>
            );
          })}

          {confirmations.length > 0 && <ListHeading>Time confirmed</ListHeading>}
          {confirmations.map((inv) => inv.meetup ? (
            <Pressable
              key={inv.inviteId}
              style={({ pressed }) => [styles.confirmed, pressed && styles.pressed]}
              onPress={() => router.push(`/meetup/${inv.meetupId}` as any)}
              accessibilityRole="link"
            >
              <MeetupDay startsAt={inv.meetup.startsAt} approximateDate={inv.meetup.approximateDate} />
              <View style={styles.confirmedWords}>
                <Text style={rowText.title} numberOfLines={2}>{inv.meetup.title}</Text>
                <Text style={rowText.when}>{whenLine(inv.meetup)}{inv.status === 'maybe' ? ' · you said maybe' : ''}</Text>
              </View>
              <ChevronRight size={22} color={brand.ink} strokeWidth={2.2} />
            </Pressable>
          ) : null)}
        </>
      )}
    </ListPage>
  );
}

const styles = StyleSheet.create({
  empty:          { marginHorizontal: -PAGE_EDGE },
  pressed:        { transform: [{ scale: 0.985 }], opacity: 0.88 },
  answers:        { minHeight: 56, alignItems: 'center' },
  rowError:       { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: FAULT_ON_INK },
  confirmed:      { flexDirection: 'row', alignItems: 'center', gap: 16 },
  confirmedWords: { flex: 1, gap: 4 },
});

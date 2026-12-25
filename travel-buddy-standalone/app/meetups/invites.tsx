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
import {
  View, Text, ScrollView, Pressable, ActivityIndicator, StyleSheet, RefreshControl,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Inbox, CalendarClock, MapPin, CalendarCheck } from 'lucide-react-native'; import { ArrowLeft } from '../../src/components/icons/directional';
import {
  getMyMeetupInvites, rsvpMeetup, type MeetupInvite, type RsvpStatus,
} from '../../src/services/meetups.ts';
import { splitMeetupInbox } from '../../src/lib/meetupInvites.ts';
import { showMeetupDay, showMeetupDayTime } from '../../src/lib/meetupTime.ts';
import { Avatar } from '../../src/components/ui.tsx';
import { color, space, radius, type as t, shadow } from '../../src/theme/tokens.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../src/lib/errorCopy.ts'; import { ltrText, tr } from '../../src/i18n/index.ts'; import { trx } from '../../src/i18n/rich.ts'; import { dotted } from '../../src/lib/inLine.ts'; import { shownName } from '../../src/lib/location/shownPlace.ts';

const BLOCK_LABEL: Record<string, string> = { morning: tr('meetups.morning'), afternoon: tr('meetups.afternoon'), evening: tr('meetups.evening'), late: tr('meetups.late') };

function whenLine(m: NonNullable<MeetupInvite['meetup']>): string {
  const start = showMeetupDayTime(m.startsAt);
  if (start) return start;
  const block = m.timeBlock ? BLOCK_LABEL[m.timeBlock] ?? m.timeBlock : null;
  const day = showMeetupDay(m.approximateDate);
  if (day) return dotted(day, block);
  return block ? tr('meetups.timeBeingVotedOn', { block }) : tr('meetups.timeBeingVotedOn2');
}

function inviterName(c: MeetupInvite['creator']): string | null {
  if (!c) return null;
  return c.name ?? (c.handle ? ltrText(`@${c.handle}`) : null);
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
    if (!res.ok || !Array.isArray(res.data?.invites)) setError(errorCopy(res.message, tr('meetups.weCouldntLoadMeetupInvites')));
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
    if (!res.ok) { setRowError({ id: invite.inviteId, message: errorCopy(res.message, tr('meetups.yourAnswerNotSavedPleaseTryAgain'), UNCONFIRMED_CHANGE) }); return; }
    setInvites((prev) => prev.filter((i) => i.inviteId !== invite.inviteId));
    if (status !== 'declined') router.push(`/meetup/${invite.meetupId}` as any);
  }

  const { pending, confirmations } = splitMeetupInbox(invites);

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Pressable style={styles.backBtn} onPress={() => router.back()} hitSlop={8} accessibilityRole="button" accessibilityLabel={tr('common.back')}>
          <ArrowLeft size={22} color={color.ink} />
        </Pressable>
        <Text style={styles.headerTitle}>{tr('meetups.meetupInvites2')}</Text>
        {pending.length > 0 && (
          <View style={styles.badge}><Text style={styles.badgeText}>{pending.length}</Text></View>
        )}
      </View>

      {loading ? (
        <View style={styles.center} testID="meetup-invites-loading"><ActivityIndicator color={color.signal} /></View>
      ) : error ? (
        <View style={styles.center} testID="meetup-invites-error">
          <Text style={styles.errorText}>{error}</Text>
          <Pressable onPress={() => load()} style={styles.retryBtn} accessibilityRole="button" accessibilityLabel={tr('common.retry')}>
            <Text style={styles.retryText}>{tr('common.retry')}</Text>
          </Pressable>
        </View>
      ) : invites.length === 0 ? (
        <View style={styles.center} testID="meetup-invites-empty">
          <Inbox size={40} color={color.faint} />
          <Text style={styles.emptyTitle}>{tr('meetups.noMeetupInvites')}</Text>
          <Text style={styles.emptySub}>{tr('meetups.whenFriendInvitesMeetupShowsUpHere')}</Text>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor={color.signal} />}
        >
          {pending.map((inv) => {
            const m = inv.meetup;
            const isBusy = busy === inv.inviteId;
            return (
              <View key={inv.inviteId} style={styles.card} testID={`meetup-invite-${inv.inviteId}`}>
                <View style={styles.inviterRow}>
                  <Avatar uri={inv.creator?.avatarUrl ?? ''} user={inv.creator} size={28} />
                  <Text style={styles.inviterText}>
                    {!inviterName(inv.creator) ? tr('meetups.someoneInvitedYou') : trx('meetups.invitedMeetup', { inviterName: <Text style={styles.inviterName}>{inviterName(inv.creator)}</Text> })}
                  </Text>
                </View>
                {m && (
                  <Pressable onPress={() => router.push(`/meetup/${m.id}` as any)} accessibilityRole="link">
                    <Text style={styles.title} numberOfLines={2}>{shownName(m.title)}</Text>
                    <View style={styles.metaRow}><CalendarClock size={12} color={color.mute} /><Text style={styles.metaText}>{whenLine(m)}</Text></View>
                    {m.locationName ? <View style={styles.metaRow}><MapPin size={12} color={color.mute} /><Text style={styles.metaText} numberOfLines={1}>{shownName(m.locationName)}</Text></View> : null}
                  </Pressable>
                )}
                {rowError?.id === inv.inviteId ? <Text style={styles.rowError}>{rowError.message}</Text> : null}
                <View style={styles.actions}>
                  {isBusy ? <ActivityIndicator color={color.signal} /> : (
                    <>
                      <Pressable style={styles.goingBtn} onPress={() => answer(inv, 'going')} accessibilityRole="button" accessibilityLabel={tr('meetups.going')}>
                        <Text style={styles.goingText}>{tr('meetups.going')}</Text>
                      </Pressable>
                      <Pressable style={styles.otherBtn} onPress={() => answer(inv, 'maybe')} accessibilityRole="button" accessibilityLabel={tr('meetups.maybe')}>
                        <Text style={styles.otherText}>{tr('meetups.maybe')}</Text>
                      </Pressable>
                      <Pressable style={styles.otherBtn} onPress={() => answer(inv, 'declined')} accessibilityRole="button" accessibilityLabel={tr('meetups.cantGo')}>
                        <Text style={styles.otherText}>{tr('meetups.cantGo')}</Text>
                      </Pressable>
                    </>
                  )}
                </View>
              </View>
            );
          })}

          {confirmations.length > 0 && <Text style={styles.sectionLabel}>{tr('meetups.timeConfirmed2')}</Text>}
          {confirmations.map((inv) => inv.meetup ? (
            <Pressable
              key={inv.inviteId}
              style={[styles.card, styles.confirmCard]}
              onPress={() => router.push(`/meetup/${inv.meetupId}` as any)}
              accessibilityRole="link"
            >
              <View style={styles.inviterRow}>
                <CalendarCheck size={16} color={color.success} />
                <Text style={styles.title} numberOfLines={1}>{shownName(inv.meetup.title)}</Text>
              </View>
              <Text style={styles.metaText}>{dotted(whenLine(inv.meetup), inv.status === 'maybe' && tr('meetups.youSaidMaybe'))}</Text>
            </Pressable>
          ) : null)}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container:   { flex: 1, backgroundColor: color.paper },
  header:      { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: color.haze, backgroundColor: color.paperRaised, gap: space.md },
  backBtn:     { padding: 4 },
  headerTitle: { ...t.title, color: color.ink, fontWeight: '800', flex: 1 },
  badge:       { backgroundColor: color.signal, minWidth: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  badgeText:   { ...t.small, color: color.onInk, fontWeight: '700', fontSize: 11 },
  center:      { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xxl, gap: space.md },
  errorText:   { ...t.body, color: color.mute, textAlign: 'center' },
  retryBtn:    { paddingHorizontal: space.lg, paddingVertical: space.sm, backgroundColor: color.signal, borderRadius: radius.pill },
  retryText:   { ...t.small, color: color.onInk, fontWeight: '700' },
  emptyTitle:  { ...t.title, color: color.ink, fontSize: 18, fontWeight: '800' },
  emptySub:    { ...t.body, color: color.mute, textAlign: 'center' },
  list:        { padding: space.lg, gap: space.md, paddingBottom: 130 },
  card:        { backgroundColor: color.paperRaised, borderRadius: radius.lg, padding: space.lg, gap: space.sm, ...shadow.card },
  confirmCard: { gap: 4 },
  inviterRow:  { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  inviterText: { ...t.small, color: color.mute, flex: 1 },
  inviterName: { fontWeight: '700', color: color.ink },
  title:       { ...t.body, color: color.ink, fontWeight: '700', fontSize: 16, flexShrink: 1 },
  metaRow:     { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  metaText:    { ...t.small, color: color.mute, flexShrink: 1 },
  rowError:    { ...t.small, color: '#DC2626' },
  actions:     { flexDirection: 'row', gap: space.sm, alignItems: 'center', minHeight: 36 },
  goingBtn:    { flex: 1, paddingHorizontal: space.xs, backgroundColor: color.signal, borderRadius: radius.pill, paddingVertical: space.sm, alignItems: 'center' },
  goingText:   { ...t.body, textAlign: 'center', color: color.onInk, fontWeight: '700' },
  otherBtn:    { flex: 1, paddingHorizontal: space.xs, backgroundColor: color.paperRaised, borderRadius: radius.pill, paddingVertical: space.sm, alignItems: 'center', borderWidth: 1, borderColor: color.haze },
  otherText:   { ...t.body, textAlign: 'center', color: color.mute, fontWeight: '600' },
  sectionLabel:{ ...t.small, color: color.mute, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5, marginTop: space.sm },
});

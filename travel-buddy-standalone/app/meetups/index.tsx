/**
 * Meetups list screen — /meetups
 *
 * Shows all meetups the user created or was invited to,
 * grouped into Upcoming and Past sections.
 * Header has a "Create Meetup" button using MeetupCreationSheet.
 */
import React, { useCallback, useRef, useState } from 'react';
import {
  View, Text, ScrollView, Pressable, ActivityIndicator,
  StyleSheet, RefreshControl,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { FEED_FOCUS_TTL_MS } from '../../src/hooks/usePosts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  CalendarClock, MapPin, Plus, CalendarX, Inbox,
} from 'lucide-react-native'; import { ArrowLeft } from '../../src/components/icons/directional';
import { getMyMeetups, type MeetupListItem, type MeetupStatus, type RsvpStatus } from '../../src/services/meetups';
import { showMeetupDayTime } from '../../src/lib/meetupTime.ts';
import { meetupIsPast, tripsThatDecide } from '../../src/lib/meetupPast.ts';
import { readTripZones, type TripZones } from '../../src/services/calendar.ts';
import { MeetupCreationSheet } from '../../src/components/MeetupCreationSheet';
import { RsvpBar } from '../../src/components/RsvpBar';
import { useSession } from '../../src/context/SessionContext';
import { color, space, radius, type as t, shadow } from '../../src/theme/tokens';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { useLayoverAwareBottomInset } from '../../src/hooks/useBottomInset';
import { LayoverSessionProvider } from '../../src/context/LayoverSessionContext'; import { errorCopy } from '../../src/lib/errorCopy.ts'; import { formatDate as dateText, tr, joinSentences } from '../../src/i18n/index.ts'; import { shownName } from '../../src/lib/location/shownPlace.ts';

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatDate(m: MeetupListItem): string {
  const start = showMeetupDayTime(m.startsAt);
  if (start) return start;
  if (m.approximateDate) {
    return dateText(m.approximateDate + 'T12:00:00', {
      weekday: 'short', month: 'short', day: 'numeric',
    });
  }
  return tr('meetups.dateTbd2');
}

const STATUS_BADGE: Record<MeetupStatus, { label: string; bg: string; fg: string }> = {
  active:    { label: tr('meetups.active'),     bg: '#E0F2FE', fg: '#0369A1' },
  confirmed: { label: tr('meetups.confirmed2'),  bg: '#DCFCE7', fg: '#16A34A' },
  draft:     { label: tr('meetups.draft'),      bg: color.haze, fg: color.mute },
  cancelled: { label: tr('meetups.cancelled'),  bg: '#FEE2E2', fg: '#DC2626' },
};

const RSVP_BADGE: Record<string, { label: string; bg: string; fg: string }> = {
  going:    { label: tr('meetups.going2'),    bg: '#DCFCE7', fg: '#15803D' },
  maybe:    { label: tr('meetups.maybe2'),    bg: '#FEF3C7', fg: '#92400E' },
  declined: { label: tr('meetups.cantGo2'), bg: '#FEE2E2', fg: '#DC2626' },
  pending:  { label: tr('meetups.invited2'),     bg: color.haze, fg: color.mute },
};

// ── The two answers ───────────────────────────────────────────────────────────

/** What each request last answered; null until it has answered once. */
interface Halves { upcoming: MeetupListItem[] | null; past: MeetupListItem[] | null }

/** Both halves as one list. `first` is read first, so that an older copy of a row in the other half does not win. */
function mergeHalves(halves: Halves, first: keyof Halves): MeetupListItem[] {
  const other = first === 'upcoming' ? 'past' : 'upcoming';
  const byId = new Map<string, MeetupListItem>();
  for (const m of [...(halves[first] ?? []), ...(halves[other] ?? [])]) if (!byId.has(m.id)) byId.set(m.id, m);
  return [...byId.values()];
}

/** What the list lacks after a refusal, in words. */
function refusalNotice(refused: (keyof Halves)[], before: Halves): string {
  if (refused.length === 2) return tr('meetups.thisListMayOutDate');
  const half = refused[0] === 'past' ? 'past' : 'upcoming';
  return tr(before[half] ? (half === 'past' ? 'meetups.pastMayBeOutOfDate' : 'meetups.upcomingMayBeOutOfDate') : half === 'past' ? 'meetups.somePastNotLoaded' : 'meetups.someUpcomingNotLoaded');
}

// ── MeetupRow ─────────────────────────────────────────────────────────────────

function MeetupRow({ meetup }: { meetup: MeetupListItem }) {
  const statusBadge = STATUS_BADGE[meetup.status] ?? STATUS_BADGE.active;
  const totalAttendees = meetup.counts.going + meetup.counts.maybe + meetup.counts.pending;

  const myBadgeKey = meetup.isCreator ? null : (meetup.myRsvp ?? (meetup.canManage ? null : 'pending')); // an organizer who took it over was not invited
  const myBadge = myBadgeKey ? RSVP_BADGE[myBadgeKey] : null;

  return (
    <Pressable
      style={styles.row}
      onPress={() => router.push(`/meetup/${meetup.id}` as any)}
    >
      {/* Status stripe */}
      <View style={[styles.stripe, { backgroundColor: statusBadge.fg }]} />

      <View style={styles.rowBody}>
        {/* Title row */}
        <View style={styles.titleRow}>
          <Text style={styles.rowTitle} numberOfLines={1}>{shownName(meetup.title)}</Text>
          <View style={[styles.badge, { backgroundColor: statusBadge.bg }]}>
            <Text style={[styles.badgeText, { color: statusBadge.fg }]}>{statusBadge.label}</Text>
          </View>
        </View>

        {/* Date + location */}
        <View style={styles.metaRow}>
          <CalendarClock size={13} color={color.mute} />
          <Text style={styles.meta}>{formatDate(meetup)}</Text>
          {meetup.locationName ? (
            <>
              <Text style={styles.metaDot}>·</Text>
              <MapPin size={13} color={color.mute} />
              <Text style={styles.meta} numberOfLines={1}>{shownName(meetup.locationName)}</Text>
            </>
          ) : null}
        </View>

        {/* RSVP progress + my RSVP */}
        <View style={styles.footRow}>
          <RsvpBar
            style={styles.rsvpBar}
            going={meetup.counts.going}
            maybe={meetup.counts.maybe}
            pending={meetup.counts.pending}
            total={totalAttendees}
          />
          {meetup.isCreator ? (
            <View style={[styles.badge, { backgroundColor: '#E0F2FE' }]}>
              <Text style={[styles.badgeText, { color: '#0369A1' }]}>{tr('meetups.host')}</Text>
            </View>
          ) : myBadge ? (
            <View style={[styles.badge, { backgroundColor: myBadge.bg }]}>
              <Text style={[styles.badgeText, { color: myBadge.fg }]}>{myBadge.label}</Text>
            </View>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

// ── Section header ────────────────────────────────────────────────────────────

function SectionHeader({ title, count }: { title: string; count: number }) {
  return (
    <View style={styles.sectionHeader}>
      <Text style={styles.sectionTitle}>{title}</Text>
      <View style={styles.sectionCount}>
        <Text style={styles.sectionCountText}>{count}</Text>
      </View>
    </View>
  );
}

// ── Main screen ───────────────────────────────────────────────────────────────

function MeetupsScreenInner() {
  'use no memo'; const insets = useSafeAreaInsets();
  const navBarScrollHandler = useNavBarScrollHandler();
  const bottomInset = useLayoverAwareBottomInset();
  const { isAuthed, configured } = useSession();

  const [halves, setHalves] = useState<Halves>({ upcoming: null, past: null });
  const [freshHalf, setFreshHalf] = useState<keyof Halves>('upcoming');
  const [notice, setNotice] = useState('');
  const [tripZones, setTripZones] = useState<ReadonlyMap<string, TripZones>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const lastLoadedAt = useRef(0);
  const halvesRef = useRef(halves);

  const load = useCallback(async () => {
    if (!configured || !isAuthed) { setLoading(false); return; }
    setLoading(true);
    setError(null);
    const [upRes, pastRes] = await Promise.all([
      getMyMeetups('upcoming'),
      getMyMeetups('past'),
    ]);
    // What answered is shown. For a refused half the rows loaded before stay, the
    // screen says which half that is, and the list does not count as loaded.
    const before = halvesRef.current;
    const now: Halves = {
      upcoming: upRes.ok ? upRes.data?.meetups ?? [] : before.upcoming,
      past:     pastRes.ok ? pastRes.data?.meetups ?? [] : before.past,
    };
    halvesRef.current = now;
    setHalves(now);
    setFreshHalf(upRes.ok ? 'upcoming' : 'past');
    const refused = [upRes, pastRes].find((r) => !r.ok);
    if (refused) {
      setNotice(refusalNotice([...(upRes.ok ? [] : ['upcoming' as const]), ...(pastRes.ok ? [] : ['past' as const])], before));
      setError(errorCopy(refused.message, tr('meetups.failedToLoadMeetups')));
    } else {
      lastLoadedAt.current = Date.now();
    }
    setLoading(false);

    // The meetups do not carry a time zone; their trips do. The list does not wait
    // for it, and a trip is asked only while its zone can change the answer.
    const asked = tripsThatDecide([...(now.upcoming ?? []), ...(now.past ?? [])], Date.now());
    if (asked.length === 0) return;
    const answers = await Promise.all(asked.map(async (id) => [id, await readTripZones(id).catch(() => null)] as const));
    // What could not be read of a trip stays as it was known. A trip that was not read answers without a zone.
    setTripZones((known) => new Map([...known, ...answers.flatMap(([id, zones]) => (zones?.stages
      ? [[id, { ...zones, zone: zones.zone ?? known.get(id)?.zone ?? null }] as const] : []))]));
  }, [configured, isAuthed]);

  useFocusEffect(useCallback(() => {
    if (Date.now() - lastLoadedAt.current >= FEED_FOCUS_TTL_MS) {
      load();
    }
  }, [load]));

  const meetups  = mergeHalves(halves, freshHalf);
  const at       = Date.now();
  const isPast   = (m: MeetupListItem) => meetupIsPast(m, m.tripId ? tripZones.get(m.tripId) : null, at);
  const upcoming = meetups.filter((m) => !isPast(m));
  const past     = meetups.filter(isPast);

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      {/* Header */}
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} style={styles.backBtn} onPress={() => router.back()} hitSlop={8}>
          <ArrowLeft size={22} color={color.ink} />
        </Pressable>
        <Text style={styles.headerTitle}>{tr('meetups.meetups')}</Text><Pressable style={{ padding: 4, marginEnd: space.xs }} onPress={() => router.push('/meetups/invites' as any)} hitSlop={6} accessibilityRole="button" accessibilityLabel={tr('meetups.meetupInvites')} testID="meetups-invites-link"><Inbox size={20} color={color.ink} /></Pressable>
        <Pressable
          style={styles.createBtn}
          onPress={() => setShowCreate(true)}
        >
          <Plus size={16} color={color.onInk} />
          <Text style={styles.createBtnText}>{tr('common.create')}</Text>
        </Pressable>
      </View>

      {/* Content */}
      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={color.signal} />
        </View>
      ) : error && meetups.length === 0 ? (
        <View style={styles.center}>
          <Text style={styles.errorText}>{error}</Text>
          <Pressable accessibilityRole="button" onPress={load} style={styles.retryBtn}>
            <Text style={styles.retryText}>{tr('common.retry')}</Text>
          </Pressable>
        </View>
      ) : meetups.length === 0 ? (
        <View style={styles.emptyState}>
          <CalendarX size={40} color={color.faint} />
          <Text style={styles.emptyTitle}>{tr('meetups.noMeetupsYet')}</Text>
          <Text style={styles.emptySub}>
            {tr('meetups.createMeetupPlanGetTogetherFriendsTrip')}
          </Text>
          <Pressable style={styles.emptyBtn} onPress={() => setShowCreate(true)}>
            <Plus size={16} color={color.onInk} />
            <Text style={styles.emptyBtnText}>{tr('meetups.createYourFirstMeetup')}</Text>
          </Pressable>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={[styles.list, { paddingBottom: bottomInset }]}
          refreshControl={
            <RefreshControl refreshing={loading} onRefresh={load} tintColor={color.signal} />
          }
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
        >
          {error ? (
            <View style={styles.staleNotice}>
              <Text style={styles.staleText}>{joinSentences(notice, error)}</Text>
              <Pressable accessibilityRole="button" onPress={load} style={styles.retryBtn}>
                <Text style={styles.retryText}>{tr('common.retry')}</Text>
              </Pressable>
            </View>
          ) : null}
          {upcoming.length > 0 && (
            <>
              <SectionHeader title={tr('meetups.upcoming')} count={upcoming.length} />
              {upcoming.map((m) => <MeetupRow key={m.id} meetup={m} />)}
            </>
          )}

          {past.length > 0 && (
            <>
              <SectionHeader title={tr('meetups.past')} count={past.length} />
              {past.map((m) => <MeetupRow key={m.id} meetup={m} />)}
            </>
          )}
        </ScrollView>
      )}

      {/* Create meetup sheet */}
      {showCreate && (
        <MeetupCreationSheet
          onDismiss={() => setShowCreate(false)}
          onCreated={(_, closed) => { if (!closed) setShowCreate(false); load(); }} // closed: another sheet may be open now
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: color.paper,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
    backgroundColor: color.paperRaised,
    gap: space.md,
  },
  backBtn: {
    padding: 4,
  },
  headerTitle: {
    ...t.title,
    color: color.ink,
    fontWeight: '800',
    flex: 1,
  },
  createBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: color.ink,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
  },
  createBtnText: {
    ...t.small,
    color: color.onInk,
    fontWeight: '700',
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.xxl,
    gap: space.md,
  },
  errorText: {
    ...t.body,
    color: color.mute,
    textAlign: 'center',
  },
  staleNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
  },
  staleText: {
    ...t.small,
    color: color.mute,
    flex: 1,
  },
  retryBtn: {
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    backgroundColor: color.signal,
    borderRadius: radius.pill,
  },
  retryText: {
    ...t.small,
    color: color.onInk,
    fontWeight: '700',
  },
  emptyState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.xxl,
    gap: space.md,
  },
  emptyTitle: {
    ...t.title,
    color: color.ink,
    fontSize: 20,
    fontWeight: '800',
  },
  emptySub: {
    ...t.body,
    color: color.mute,
    textAlign: 'center',
    maxWidth: 280,
  },
  emptyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: color.signal,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderRadius: radius.pill,
    marginTop: space.sm,
    ...shadow.card,
  },
  emptyBtnText: {
    ...t.body,
    color: color.onInk,
    fontWeight: '700', flexShrink: 1,
  },
  list: {
    padding: space.lg,
    gap: space.md,
    paddingBottom: space.xxxl,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingVertical: space.sm,
  },
  sectionTitle: {
    ...t.bodyStrong,
    color: color.ink,
    fontWeight: '700',
    fontSize: 13,
    textTransform: 'uppercase',
    letterSpacing: 0.5, flexShrink: 1,
  },
  sectionCount: {
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: color.haze,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  sectionCountText: {
    ...t.stamp,
    color: color.mute,
    fontSize: 11,
    fontWeight: '700',
  },
  row: {
    flexDirection: 'row',
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    overflow: 'hidden',
    ...shadow.card,
  },
  stripe: {
    width: 4,
  },
  rowBody: {
    flex: 1,
    padding: space.md,
    gap: 6,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  rowTitle: {
    ...t.bodyStrong,
    color: color.ink,
    fontWeight: '700',
    flex: 1,
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: radius.pill,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '700',
    lineHeight: 16,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexWrap: 'nowrap',
  },
  meta: {
    ...t.small,
    color: color.mute,
  },
  metaDot: {
    ...t.small,
    color: color.faint,
  },
  rsvpBar: {
    flex: 1,
  },
  footRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
  },
});

/**
 * LayoverSessionProvider owns a single getActiveLayoverSession call per focus
 * event, so both the pill clearance (useLayoverAwareBottomInset) and any future
 * pill-render on this screen share one fetch instead of each firing their own.
 */
export default function MeetupsScreen() {
  return (
    <LayoverSessionProvider>
      <MeetupsScreenInner />
    </LayoverSessionProvider>
  );
}

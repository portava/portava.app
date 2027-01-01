/**
 * Meetups list screen — /meetups
 *
 * Shows all meetups the user created or was invited to,
 * grouped into Upcoming and Past sections.
 * Header has a "Create Meetup" button using MeetupCreationSheet.
 */
import React, { useCallback, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet, RefreshControl } from 'react-native';
import { router, useFocusEffect } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { FEED_FOCUS_TTL_MS } from '../../src/hooks/usePosts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Crown, Mail, Plus, CalendarX } from 'lucide-react-native';
import { getMyMeetups, type MeetupListItem, type MeetupStatus, type RsvpStatus } from '../../src/services/meetups';
import { showMeetupDayTime } from '../../src/lib/meetupTime.ts';
import { meetupIsPast, tripsThatDecide } from '../../src/lib/meetupPast.ts';
import { readTripZones, type TripZones } from '../../src/services/calendar.ts';
import { MeetupCreationSheet } from '../../src/components/MeetupCreationSheet';
import { RsvpBar } from '../../src/components/RsvpBar';
import { useSession } from '../../src/context/SessionContext';
import { brand } from '../../src/theme/brand';
import { FAULT, PAGE_EDGE, PillButton, RoundButton } from '../../src/components/events/EventKit';
import { ANSWER_ICON, rowText } from '../../src/components/events/EventRow';
import { ListFault, ListHeading, ListPage, ListWaiting } from '../../src/components/events/ListKit';
import { MeetupDay } from '../../src/components/meetups/MeetupDay';
import { EmptyState } from '../../src/components/ui/EmptyState';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { useLayoverAwareBottomInset } from '../../src/hooks/useBottomInset';
import { LayoverSessionProvider } from '../../src/context/LayoverSessionContext'; import { errorCopy } from '../../src/lib/errorCopy.ts';

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatDate(m: MeetupListItem): string {
  const start = showMeetupDayTime(m.startsAt);
  if (start) return start;
  if (m.approximateDate) {
    return new Date(m.approximateDate + 'T12:00:00').toLocaleDateString(undefined, {
      weekday: 'short', month: 'short', day: 'numeric',
    });
  }
  return 'Date TBD';
}

const STATUS_WORD: Record<MeetupStatus, string> = {
  active:    'Active',
  confirmed: 'Confirmed',
  draft:     'Draft',
  cancelled: 'Cancelled',
};

const RSVP_WORD: Record<string, string> = {
  going:    'Going',
  maybe:    'Maybe',
  declined: "Can't go",
  pending:  'Invited',
};
/** `Mail` stands for an invitation that waits for an answer. */
const RSVP_ICON: Record<string, typeof Mail> = { going: ANSWER_ICON.going, maybe: ANSWER_ICON.maybe, declined: ANSWER_ICON.cant_go, pending: Mail };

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
  if (refused.length === 2) return 'This list may be out of date.';
  const half = refused[0] === 'past' ? 'past' : 'upcoming';
  return before[half] ? `The ${half} meetups may be out of date.` : `Some ${half} meetups could not be loaded.`;
}

// ── MeetupRow ─────────────────────────────────────────────────────────────────

function MeetupRow({ meetup, past }: { meetup: MeetupListItem; past?: boolean }) {
  const status = STATUS_WORD[meetup.status] ?? STATUS_WORD.active;
  const off = past || meetup.status === 'cancelled';
  const totalAttendees = meetup.counts.going + meetup.counts.maybe + meetup.counts.pending;

  const mine = meetup.isCreator ? null : (meetup.myRsvp ?? (meetup.canManage ? null : 'pending')); // an organizer who took it over was not invited
  const word = meetup.isCreator ? 'Host' : mine ? RSVP_WORD[mine] : null;
  const Icon = meetup.isCreator ? Crown : mine ? RSVP_ICON[mine] : null;

  return (
    <Pressable accessibilityRole="button"
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      onPress={() => router.push(`/meetup/${meetup.id}` as any)}
    >
      <MeetupDay startsAt={meetup.startsAt} approximateDate={meetup.approximateDate} quiet={off} />

      <View style={styles.rowBody}>
        <View style={styles.marks}>
          {/* The viewer's own part first: it decides whether anything is to be done */}
          {word && Icon ? (
            <View style={[styles.mine, mine === 'pending' && !off && styles.mineOpen]}>
              <Icon size={15} color={brand.ink} strokeWidth={2.6} />
              <Text style={styles.mineText}>{word}</Text>
            </View>
          ) : null}
          <Text style={[styles.status, meetup.status === 'cancelled' && styles.statusOff]}>{status}</Text>
        </View>

        <Text style={[rowText.title, off && styles.titleOff]} numberOfLines={3}>{meetup.title}</Text>
        <Text style={rowText.when}>{formatDate(meetup)}</Text>
        {meetup.locationName ? <Text style={rowText.quiet} numberOfLines={2}>{meetup.locationName}</Text> : null}

        <RsvpBar
          onPaper
          style={styles.rsvpBar}
          going={meetup.counts.going}
          maybe={meetup.counts.maybe}
          pending={meetup.counts.pending}
          total={totalAttendees}
        />
      </View>
    </Pressable>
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
      setError(errorCopy(refused.message, 'Failed to load meetups'));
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
    <>
      <ListPage
        top={insets.top}
        bottom={bottomInset}
        onBack={() => returnToPreviousScreen('/')}
        lead="Your"
        accent="meetups"
        label="Meetups"
        actions={
          <>
            <RoundButton icon={Mail} label="Meetup invites" onPress={() => router.push('/meetups/invites' as any)} testID="meetups-invites-link" />
            <PillButton small tone="ink" icon={Plus} label="Create" onPress={() => setShowCreate(true)} />
          </>
        }
        refreshControl={
          <RefreshControl refreshing={loading} onRefresh={load} tintColor={brand.orange} />
        }
        onScroll={navBarScrollHandler}
        scrollEventThrottle={16}
      >
        {/* Content */}
        {loading ? (
          <ListWaiting photo={false} />
        ) : error && meetups.length === 0 ? (
          <ListFault onRetry={load}>{error}</ListFault>
        ) : meetups.length === 0 ? (
          <View style={styles.empty}>
            <EmptyState
              icon={CalendarX}
              title="No meetups yet"
              description="Create a meetup to plan a get-together with friends or trip members."
              primaryAction={{ label: 'Create your first meetup', onPress: () => setShowCreate(true) }}
            />
          </View>
        ) : (
          <>
            {error ? <ListFault slim onRetry={load}>{`${notice} ${error}`}</ListFault> : null}
            {upcoming.length > 0 && (
              <>
                <ListHeading count={upcoming.length}>Upcoming</ListHeading>
                {upcoming.map((m) => <MeetupRow key={m.id} meetup={m} />)}
              </>
            )}

            {past.length > 0 && (
              <>
                <ListHeading count={past.length}>Past</ListHeading>
                {past.map((m) => <MeetupRow key={m.id} meetup={m} past />)}
              </>
            )}
          </>
        )}
      </ListPage>

      {/* Create meetup sheet */}
      {showCreate && (
        <MeetupCreationSheet
          onDismiss={() => setShowCreate(false)}
          onCreated={(_, closed) => { if (!closed) setShowCreate(false); load(); }} // closed: another sheet may be open now
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  empty:     { marginHorizontal: -PAGE_EDGE },
  pressed:   { transform: [{ scale: 0.985 }], opacity: 0.88 },
  row:       { flexDirection: 'row', gap: 16 },
  rowBody:   { flex: 1, gap: 3 },
  marks:     { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 4, marginBottom: 3 },
  mine:      { flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 14, paddingLeft: 9, paddingRight: 11, paddingVertical: 5, backgroundColor: brand.soft },
  mineOpen:  { backgroundColor: brand.orange },
  mineText:  { fontSize: 14, lineHeight: 18, fontWeight: '800', letterSpacing: -0.2, color: brand.ink },
  status:    { fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.2, color: brand.secondary },
  statusOff: { color: FAULT },
  titleOff:  { color: brand.secondary },
  rsvpBar:   { marginTop: 9 },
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

/**
 * Rent a Buddy — Admin safety alerts.
 *
 * "I feel unsafe", the emergency phrase, the Buddy's emergency button, an early
 * end for safety reasons and distress in a check-in are stored as safety events.
 * This is where an administrator reads them and works each one to its end:
 * open → being handled → closed with a note.
 *
 * Owner, 2026-12-18: only authorized administrators may see the reporter and
 * what was reported. So nothing here is stored on the device, and the server
 * leaves out every alert on a booking of the administrator who reads.
 *
 * A failed read is an error with retry, never an empty list. A step the server
 * did not confirm is reported and the list is read again. While the open list is
 * on screen and the app is in front it is read again every minute, as far down
 * as it was read before, and what the reader looks at stays where it is.
 */
import React, { useCallback, useRef, useState } from 'react';
import { View, Text, FlatList, Pressable, Alert, AppState, RefreshControl, ActivityIndicator, StyleSheet} from 'react-native'; import { Modal, DraftInput, DraftDismiss } from '../../../src/components/ui/Modal.tsx';
import { router, useFocusEffect } from 'expo-router';
import { color, space, radius, type as t } from '../../../src/theme/tokens'; import { primaryIdentityText, withoutHandleAsName } from '../../../src/lib/displayIdentity';
import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import { KeyboardSafeScrollView } from '../../../src/components/ui/KeyboardSafeView';
import {
  listSafetyAlerts, actOnSafetyAlert,
  type SafetyAlert, type SafetyAlertPerson, type SafetyAlertStatus, type SafetyAlertStep,
} from '../../../src/services/rentABuddyAdmin';
import { bookingErrorCopy, noReply } from '../../../src/services/rentABuddyBookingErrors';
import { RabAdminScaffold, adminListState, adminCard as c } from '../../../src/components/rentabuddy/RabAdminScaffold';

const TABS: ReadonlyArray<{ key: SafetyAlertStatus; label: string }> = [
  { key: 'open', label: 'Open' },
  { key: 'reviewing', label: 'Being handled' },
  { key: 'resolved', label: 'Closed' },
];
const EMPTY: Record<SafetyAlertStatus, [string, string]> = {
  open: ['No open alerts', 'When someone on a booking asks for help, it appears here.'],
  reviewing: ['Nobody is handling an alert', 'Alerts an administrator has taken appear here.'],
  resolved: ['No closed alerts', 'Alerts move here once an administrator has closed them.'],
};

const AGAIN_MS = 60_000;
const URGENT = ['emergency_phrase_triggered', 'feel_unsafe'];
const BUDDY_BUTTON = 'Emergency button pressed from Safety Tools.';
const KIND: Record<string, string> = {
  emergency_phrase_triggered: 'Emergency phrase',
  feel_unsafe: '"I feel unsafe"',
  end_early: 'Ended the booking early for safety',
  comfort_check_distress: 'Distress in a check-in',
  harassment_reported: 'Harassment reported',
  nightlife_unsafe_end: 'Unsafe end of a night out',
  private_meetup_violation: 'Asked to meet in private',
  abandoned_booking: 'Left alone during the booking',
  no_show: 'No-show reported',
  unapproved_extra_guest: 'Extra guest without approval',
  off_app_payment_attempt: 'Payment outside the app',
  venue_scam_complaint: 'Venue scam reported',
  route_change_unapproved: 'Route change waiting for the traveller',
};
const STEP: Record<string, string> = {
  safety_alert_taken: 'Taken', safety_alert_released: 'Put back', safety_alert_resolved: 'Closed', safety_alert_reopened: 'Opened again',
};
const ROLE = { traveler: 'Traveller', buddy: 'Buddy' } as const;
/** The server puts the bare handle in `name` for somebody without one. That is said as "@handle". */
const called = (person: SafetyAlertPerson | null | undefined, nobody: string) => primaryIdentityText(person && withoutHandleAsName(person), nobody);

/** What the server noted about the booking of an alert when the button was pressed (metadata.about). Its status can be another one by now. */
function noted(item: SafetyAlert): string | null {
  // The server writes this for these two kinds of alert only. On another kind a person sent it.
  const about = (URGENT.includes(item.event_type) ? item.metadata?.about : undefined) as {
    session?: unknown; unverified_booking_id?: unknown; kind?: string; chosen?: unknown; certain?: unknown; named_status?: unknown; named_booking_id?: unknown; others?: unknown;
  } | undefined;
  /** Person and date, or the id when the server gave neither. */
  const which = (id: unknown) => {
    const n = item.noted?.find((x) => x.booking_id === id);
    return n?.booking_date ? `${called(n.person, 'somebody without a name')}, ${n.booking_date}${n.start_time ? ` at ${n.start_time.slice(0, 5)}` : ''}` : String(id);
  };
  const others = (Array.isArray(about?.others) ? about.others : []).filter((o) => o?.booking_id && o.booking_id !== about?.named_booking_id)
    .map((o) => `${which(o.booking_id)}${KIND_THEN[o.kind] ? ` (${KIND_THEN[o.kind]})` : ''}`).join('; ');
  const status = about?.named_booking_id ? '' : String(about?.named_status ?? ''); // of the booking the alert is about
  const lines = !item.booking_id ? [
    about?.unverified_booking_id && about.chosen ? 'The person chose a booking that could not be read yet. It is looked up again.'
      : about?.session === 'unreadable' ? 'No booking was named: the bookings could not be read at that moment.' : 'No booking was named: no running session was found at that moment.',
    about?.named_booking_id ? `The app named a booking that was cancelled (${which(about.named_booking_id)}).` : null,
    others ? `It may be about: ${others}.` : null,
  ] : [
    about?.chosen ? 'The person sent it from this booking or chose it.' : null,
    about?.named_booking_id ? `The app named another booking (${which(about.named_booking_id)}). The alert is about the session of that moment.` : null,
    THEN[about?.kind ?? ''] ?? (['pending', 'requested'].includes(status) ? 'This booking had not been accepted.' : ['confirmed', 'scheduled'].includes(status) ? 'Nobody had pressed Start.'
      : status.startsWith('cancelled') ? 'This booking had been cancelled.' : null),
    about?.certain === false ? 'It is not certain that this is the right booking.' : null,
    about?.session === 'unreadable' ? 'The other bookings of that moment could not be read yet.' : null,
    others ? `${about?.certain === false ? 'It may also be about' : 'At that moment there was also'}: ${others}.` : null,
  ];
  return lines.filter(Boolean).join(' ') || null;
}
/** The app sends an ordinary alert after an emergency phrase that got no answer, so one press can leave two alerts. */
const maybeOnePress = (a: SafetyAlert, b: SafetyAlert) => a.id !== b.id && URGENT.includes(a.event_type) && URGENT.includes(b.event_type) && a.event_type !== b.event_type
  && !!a.reporter && a.reporter.id === b.reporter?.id && (!a.booking_id || !b.booking_id || a.booking_id === b.booking_id) && Math.abs(Date.parse(a.created_at) - Date.parse(b.created_at)) <= 60_000;
/** Where the booking of an alert stood at the moment of the press (the server's lib/rentBuddySessionNow.ts). Not more than is known: nobody pressed Start does not say that they had not met. */
const THEN: Record<string, string> = {
  now: 'Nobody had pressed Start. The booked time was running at that moment.', near: 'Nobody had pressed Start. It was booked for about that time.',
  next: 'This session had not begun when the button was pressed.', open: 'This is an old session that was started and never closed.', cancelled: 'This booking had been cancelled shortly before, and its booked time was running.',
};
/** The same for another booking beside it. */
const KIND_THEN: Record<string, string> = {
  running: 'running', now: 'booked for that time, nobody had pressed Start', ended: 'had just ended', near: 'booked for about that time, nobody had pressed Start', today: 'had ended that day', open: 'started and never closed',
  cancelled: 'cancelled shortly before, booked for that time',
};

const plain = (s: string) => (/^[a-z]+(_[a-z]+)*$/.test(s) ? s.replace(/_/g, ' ') : s);

/** What the person wrote or chose. The phrase itself, ids and the fixed text of a button are not their words. */
function words(metadata: Record<string, unknown> | null): string[] {
  return Object.entries(metadata ?? {})
    .filter(([key, v]) => typeof v === 'string' && v.trim() !== '' && v !== BUDDY_BUTTON && !/^(phrase|checkin_?type)$|_?id$/i.test(key))
    .map(([, v]) => plain((v as string).trim()));
}

function ago(iso: string): string {
  const min = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  return min < 48 * 60 ? `${Math.round(min / 60)} h ago` : `${Math.round(min / 1440)} days ago`;
}

function Person({ label, person }: { label: string; person: SafetyAlertPerson | null }) {
  if (!person) return <Text style={c.meta}>{label}: not known</Text>;
  const name = called(person, 'No name');
  const who = `${name}${person.role ? ` (${ROLE[person.role]})` : ''}`;
  return (
    <View style={c.row}>
      <Text style={[c.body, { flex: 1 }]}>{label}: {who}</Text>
      {person.handle ? (
        <Pressable
          style={c.btn}
          onPress={() => router.push(`/u/${person.handle}` as any)}
          accessibilityRole="button"
          accessibilityLabel={`Contact ${name}`}
          accessibilityHint="Opens the profile, with the Message button"
          testID={`contact-${person.id}`}
        >
          <Text style={c.btnText}>Contact</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const nameOfKind = (item: SafetyAlert) => (item.metadata?.details === BUDDY_BUTTON ? "The Buddy's emergency button" : KIND[item.event_type] ?? plain(item.event_type));
/** Which alert a button belongs to, for someone who hears it without seeing the card. */
const which = (item: SafetyAlert) => `${nameOfKind(item)}, reported by ${called(item.reporter, 'somebody without a name')}`;

const stepLine = (s: SafetyAlertStep) =>
  `${STEP[s.action] ?? plain(s.action)} by ${s.by_me ? 'you' : s.by ?? 'an administrator'} · ${new Date(s.at).toLocaleString()}${s.note ? ` · ${s.note}` : ''}`;

export default function AdminSafetyAlerts() {
  useRequireAdmin();
  const [tab, setTab] = useState<SafetyAlertStatus>('open');
  const [rows, setRows] = useState<SafetyAlert[]>([]);
  const [total, setTotal] = useState(0);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState<'idle' | 'loading' | 'failed'>('idle');
  const [closing, setClosing] = useState<SafetyAlert | null>(null);
  const [note, setNote] = useState('');
  const [acting, setActing] = useState<string | null>(null);
  /** When the list on screen was read, if reading it again has failed since. */
  const [staleSince, setStaleSince] = useState<string | null>(null);
  const lock = useRef(false);
  const paging = useRef(false);
  /** What is on screen. Null until a tab has been read. */
  const shown = useRef<{ tab: SafetyAlertStatus; rows: SafetyAlert[]; at: string } | null>(null);
  /** Only the newest read may write: an answer for the tab just left must not fill this one. */
  const read = useRef(0);

  const load = useCallback(async () => {
    const mine = ++read.current;
    const before = shown.current?.tab === tab ? shown.current : null;
    if (!before) { shown.current = null; setLoading(true); setRows([]); setStaleSince(null); }
    setMore('idle');
    const all: SafetyAlert[] = [];
    let res = await listSafetyAlerts(tab);
    while (mine === read.current && res.ok) {
      all.push(...res.data.events.filter((e) => !all.some((o) => o.id === e.id)));
      if (!res.data.next || all.length >= (before?.rows.length ?? 0)) break;
      res = await listSafetyAlerts(tab, res.data.next);
    }
    if (mine !== read.current) return;
    setLoading(false);
    if (!res.ok) {
      // What is on screen stays, marked as old. An old "none" must not stay, and neither may a list this account may no longer read.
      if (before?.rows.length && res.error !== 'forbidden') { setStaleSince(before.at); return; }
      shown.current = null;
      setRows([]);
      setError(res.error);
      return;
    }
    shown.current = { tab, rows: all, at: new Date().toLocaleTimeString() };
    setError(null);
    setStaleSince(null);
    setRows(all);
    setTotal(res.data.total);
    setNext(res.data.next);
  }, [tab]);

  useFocusEffect(useCallback(() => {
    void load();
    if (tab !== 'open') return undefined;
    const again = () => {
      if (['background', 'inactive'].includes(AppState.currentState) || lock.current || paging.current) return;
      void load();
    };
    const timer = setInterval(again, AGAIN_MS);
    const back = AppState.addEventListener('change', (s) => { if (s === 'active') again(); });
    return () => { clearInterval(timer); back.remove(); };
  }, [load, tab]));

  const loadMore = useCallback(async () => {
    if (!next || paging.current) return;
    const mine = read.current;
    paging.current = true;
    setMore('loading');
    const res = await listSafetyAlerts(tab, next);
    paging.current = false;
    if (mine !== read.current || !shown.current) return;
    if (!res.ok) { setMore('failed'); return; }
    const old = shown.current.rows;
    const all = [...old, ...res.data.events.filter((e) => !old.some((o) => o.id === e.id))];
    shown.current = { ...shown.current, rows: all };
    setRows(all);
    setTotal(res.data.total);
    setNext(res.data.next);
    setMore('idle');
  }, [tab, next]);

  const act = useCallback(async (id: string, action: Parameters<typeof actOnSafetyAlert>[1], text?: string) => {
    if (lock.current) return;
    lock.current = true;
    setActing(id);
    try {
      const r = await actOnSafetyAlert(id, action, text);
      if (r.ok) { setClosing(null); setNote(''); }
      else if (noReply(r)) Alert.alert('No reply yet', bookingErrorCopy('no_answer')); // the list is read again below
      else Alert.alert("That didn't save", bookingErrorCopy(r.error, r.error === 'forbidden' ? 'This account is not an administrator.' : 'Please try again.'));
      await load();
    } finally {
      lock.current = false;
      setActing(null);
    }
  }, [load]);

  const state = adminListState({
    loading, error, count: rows.length, onRetry: () => { void load(); },
    loadingLabel: 'Loading safety alerts…', emptyTitle: EMPTY[tab][0], emptySub: EMPTY[tab][1],
  });

  const button = (item: SafetyAlert, label: string, onPress: () => void, testID: string, primary = false) => (
    <Pressable
      style={[c.btn, primary && c.btnPrimary]} disabled={acting !== null} onPress={onPress}
      accessibilityRole="button" accessibilityLabel={`${label}. ${which(item)}`}
      accessibilityState={{ disabled: acting !== null, busy: acting === item.id }} testID={`${testID}-${item.id}`}
    >
      <Text style={primary ? c.btnTextPrimary : c.btnText}>{label}</Text>
    </Pressable>
  );

  const card = ({ item }: { item: SafetyAlert }) => {
    const when = `${ago(item.created_at)} · ${new Date(item.created_at).toLocaleString()}`;
    const said = words(item.metadata);
    const b = item.booking;
    const held = item.history[0];
    const twin = rows.find((o) => maybeOnePress(o, item));
    return (
      <View style={c.card} testID={`alert-${item.id}`}>
        <View style={c.row}>
          <Text style={c.title} accessibilityRole="header">{nameOfKind(item)}</Text>
          {URGENT.includes(item.event_type) ? <Text style={[c.pill, { color: color.signal }]}>Urgent</Text> : null}
          {item.held_long ? <Text style={[c.pill, { color: color.signal }]}>Held for more than an hour</Text> : null}
        </View>
        <Text style={c.meta}>{when}</Text>
        {said.length ? said.map((w, i) => <Text key={i} style={c.body}>“{w}”</Text>) : <Text style={c.meta}>(No words given)</Text>}
        <Person label="Reported by" person={item.reporter} />
        <Person label="Other person" person={item.other_person} />
        {b ? (
          <Text style={c.meta}>
            {[b.city, b.zone, b.booking_date, b.start_time ? `${b.start_time.slice(0, 5)} local time` : null, b.duration_h ? `${b.duration_h} h` : null, `booking ${plain(b.status)}`]
              .filter(Boolean).join(' · ')}
          </Text>
        ) : item.booking_id ? <Text style={c.meta}>The booking no longer exists.</Text> : null}
        {noted(item) ? <Text style={c.body}>{noted(item)}</Text> : null}
        {twin ? <Text style={c.body}>Within a minute the same person also sent: {nameOfKind(twin)}. Both can be about the same moment.</Text> : null}
        {item.booking_id ? <Text style={c.meta} selectable>Booking {item.booking_id}</Text> : null}
        {item.history.map((s, i) => <Text key={i} style={c.meta}>{stepLine(s)}</Text>)}
        <View style={c.actions}>
          {item.event_status === 'open' ? button(item, 'I am handling this', () => { void act(item.id, 'take'); }, 'alert-take', true) : null}
          {item.event_status === 'reviewing' ? <>
            {!held || held.by_me || held.action !== 'safety_alert_taken'
              ? button(item, 'Close with a note', () => { setNote(''); setClosing(item); }, 'alert-close', true) : null}
            {button(item, 'Put back in the open list', () => { void act(item.id, 'release'); }, 'alert-release')}
          </> : null}
          {item.event_status === 'resolved' ? button(item, 'Open again', () => { void act(item.id, 'reopen'); }, 'alert-reopen') : null}
        </View>
      </View>
    );
  };

  return (
    <RabAdminScaffold
      title="Safety alerts"
      subtitle={!loading && !error ? `${total} in this list · most urgent first` : undefined}
      tabs={TABS}
      activeTab={tab}
      onTab={(k) => setTab(k as SafetyAlertStatus)}
    >
      {state ?? (
        <FlatList
          testID="alerts-list"
          data={rows}
          keyExtractor={(e) => e.id}
          contentContainerStyle={c.list}
          maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 40 }}
          ListHeaderComponent={staleSince ? (
            <Text style={c.body} accessibilityLiveRegion="polite">This list could not be read again. It is from {staleSince}. Pull down to try once more.</Text>
          ) : null}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
          renderItem={card}
          ListFooterComponent={next ? (
            <View style={{ gap: space.xs }}>
              {more === 'failed' ? <Text style={c.body} accessibilityLiveRegion="polite">The next alerts could not be loaded. There are more than you see here.</Text> : null}
              <Pressable style={c.btn} onPress={() => { void loadMore(); }} disabled={more === 'loading'} accessibilityRole="button" accessibilityLabel={more === 'failed' ? 'Try again' : 'Show more'} accessibilityState={{ busy: more === 'loading' }} testID="alerts-more">
                {more === 'loading' ? <ActivityIndicator color={color.ink} /> : <Text style={c.btnText}>{more === 'failed' ? 'Try again' : 'Show more'}</Text>}
              </Pressable>
            </View>
          ) : null}
        />
      )}
      <Modal visible={closing !== null} transparent animationType="slide" onRequestClose={() => setClosing(null)}>
        <KeyboardSafeScrollView>
          <View style={m.overlay}>
            <View style={m.sheet}>
              <Text style={m.title} accessibilityRole="header">Close this alert</Text>
              {closing ? <Text style={c.meta}>{which(closing)}</Text> : null}
              <DraftInput
                style={m.input} value={note} onChangeText={setNote} multiline maxLength={2000}
                placeholder="What was done? Only administrators see this." placeholderTextColor={color.mute}
                accessibilityLabel="What was done" testID="alert-note"
              />
              <View style={c.actions}>
                <DraftDismiss style={[c.btn, { flex: 1 }]} onPress={() => setClosing(null)} accessibilityRole="button"><Text style={c.btnText}>Cancel</Text></DraftDismiss>
                <Pressable
                  style={[c.btn, c.btnPrimary, { flex: 1 }, !note.trim() && { opacity: 0.5 }]}
                  disabled={!note.trim() || acting !== null}
                  onPress={() => { if (closing) void act(closing.id, 'resolve', note.trim()); }}
                  accessibilityRole="button" accessibilityState={{ disabled: !note.trim() || acting !== null }} testID="alert-save"
                >
                  <Text style={c.btnTextPrimary}>Close alert</Text>
                </Pressable>
              </View>
            </View>
          </View>
        </KeyboardSafeScrollView>
      </Modal>
    </RabAdminScaffold>
  );
}

const m = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: color.paper, padding: space.lg, gap: space.md, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg },
  title: { ...t.title, color: color.ink },
  input: { minHeight: 80, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, padding: space.md, color: color.ink, textAlignVertical: 'top' },
});

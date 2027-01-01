import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, FlatList, StyleSheet, Pressable, Alert,
  RefreshControl, AppState,
} from 'react-native'; import { Modal, DraftChoices, DraftInput } from '../../../src/components/ui/Modal.tsx'; import { ClockRoom } from '../../../src/components/ui/ClockRoom.tsx';
import { router, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { useReadAfterLeaving } from '../../../src/hooks/useRefreshOnReturn.ts';
import { useOnScreen } from '../../../src/hooks/useIsOnScreen.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CalendarDays, Inbox, MapPin, PencilLine, ShieldCheck, Star, UserRound } from 'lucide-react-native';
import { GlobalPlacePicker } from '../../../src/components/selectors/GlobalPlacePicker';
import { KeyboardSafeView } from '../../../src/components/ui/KeyboardSafeView';
import type { Place } from '../../../src/lib/location/placeTypes';
import { TravelErrorState } from '../../../src/components/primitives';
import { EmptyState } from '../../../src/components/ui/EmptyState.tsx';
import { TicketTear } from '../../../src/components/ui/Ticket.tsx';
import { FieldLabel, RadioMark, SettingsButton, SettingsSheetHeader } from '../../../src/components/settings/SettingsUI.tsx';
import { PickField } from '../../../src/components/rentabuddy/BookingForm.tsx';
import { Big, DayBlock, PAD, column } from '../../../src/components/rentabuddy/BookingKit.tsx';
import { BuddyPageHeader } from '../../../src/components/rentabuddy/BuddyPageHeader';
import { useMinuteClock } from '../../../src/components/pulse/useMinuteClock.ts';
import { ServicePhoto, TimeLeft, WorkLoading, answerTime, bookingFacts } from '../../../src/components/buddyWork/WorkKit.tsx';
import { countOf } from '../../../src/features/trips/shared/tripWords.ts';
import { DatePickerField } from '../../../src/components/DateTimePickerField';
import { GlobalCalendarPicker } from '../../../src/components/selectors/GlobalCalendarPicker';
import { formatISODay, toISODate, fromISODate } from '../../../src/lib/dateTime/formatters';
import { brand, corner, voice } from '../../../src/theme/brand.ts';
import { buddyServiceName } from '../../../src/lib/buddyServices.ts';
import * as rentABuddy from '../../../src/services/rentABuddy';
import type { BuddyBooking } from '../../../src/services/rentABuddy';
import { bookingErrorCopy, changeNotice, changeRefusedCopy, findLate, noReply } from '../../../src/services/rentABuddyBookingErrors'; import { isTemporaryFailure } from '../../../src/lib/refreshFailure'; import { StaleNote } from '../../../src/components/rentabuddy/StaleNote';
import { showClock } from '../../../src/lib/meetupTime.ts'; import { typedNumber } from '../../../src/lib/typedNumber.ts';
import { webState } from '../../../src/lib/spokenOnWeb.ts';

const DECLINE_REASONS = [
  'Unavailable on this date',
  'Category not a match',
  'Location too far',
  'Group size too large',
  'Not enough notice',
  'Other',
];

// ── Decline sheet ─────────────────────────────────────────────────────────────

function DeclineSheet({
  bookingId, onClose, onConfirm,
}: {
  /** The request that is being declined, or null while the sheet is closed. */
  bookingId: string | null;
  onClose: () => void;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');
  const [custom, setCustom] = useState('');
  const [about, setAbout] = useState(bookingId);
  const insets = useSafeAreaInsets();
  const clear = () => { setReason(''); setCustom(''); };
  // A reason that was not sent is there for another try, but never for the request of somebody else.
  if (bookingId !== null && bookingId !== about) { setAbout(bookingId); clear(); }
  const close = () => { clear(); onClose(); };
  return (
    <Modal visible={bookingId !== null} dirty={custom !== ''} draftFor={bookingId ?? undefined} animationType="slide" presentationStyle="pageSheet" onRequestClose={close}><ClockRoom sheet />
      <View style={[modal.wrap, { paddingBottom: insets.bottom + 16 }]}>
        <SettingsSheetHeader title="Decline booking" onClose={close} />
        <KeyboardSafeView offset={insets.top} contentContainerStyle={[column, modal.body]}>
          <Text style={modal.sub}>Help us improve by sharing why you're declining.</Text>
          <View style={{ gap: 6 }}>
            {DECLINE_REASONS.map((r) => (
              <Pressable accessibilityRole="radio" accessibilityState={{ checked: reason === r }} {...webState({ checked: reason === r }, 'radio')}
                key={r}
                style={({ pressed }) => [modal.option, reason === r && modal.optionOn, pressed && modal.pressed]}
                onPress={() => setReason(r)}
              >
                <Text style={[modal.optionText, reason === r && modal.optionTextOn]}>{r}</Text>
                <RadioMark on={reason === r} />
              </Pressable>
            ))}
          </View>
          {reason === 'Other' && (
            <DraftInput saved=""
              style={[modal.input, modal.multiline]}
              value={custom}
              onChangeText={setCustom}
              placeholder="Tell us more (optional)…" accessibilityLabel="Tell us more (optional)"
              placeholderTextColor={brand.secondary}
              multiline
            />
          )}
          <SettingsButton
            label={reason ? 'Decline request' : 'Select a reason'}
            tone={reason ? 'ink' : 'quiet'}
            onPress={() => {
              if (!reason) return;
              onConfirm(reason === 'Other' ? (custom || reason) : reason);
            }}
          />
        </KeyboardSafeView>
      </View>
    </Modal>
  );
}

// ── Suggest changes sheet ─────────────────────────────────────────────────────

type Suggested = Parameters<typeof rentABuddy.suggestChanges>[1];

/** `typed`: a suggestion that was not sent, to send it again. */
function SuggestSheet({
  booking,
  typed,
  onClose,
  onConfirm,
}: {
  booking: BuddyBooking;
  typed?: Suggested;
  onClose: () => void;
  onConfirm: (payload: Suggested) => void;
}) {
  'use no memo'; const [date, setDate] = useState(typed?.proposedDate ?? booking.bookingDate.slice(0, 10));
  const [time, setTime] = useState(typed?.proposedTime ?? booking.startTime ?? '');
  const [duration, setDuration] = useState(String(typed?.proposedDurationH ?? booking.durationH));
  const [location, setLocation] = useState(typed?.proposedLocation ?? booking.meetingPlace ?? '');
  const [locationPickerOpen, setLocationPickerOpen] = useState(false);
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [message, setMessage] = useState(typed?.message ?? '');
  const [blockedDates, setBlockedDates] = useState<string[]>([]);
  const insets = useSafeAreaInsets();

  // Grey out the buddy's own blocked/vacation dates so a suggested
  // reschedule can't land on them.
  useEffect(() => {
    let alive = true;
    rentABuddy.getBuddyBlockedDates(booking.buddyId).then((res) => {
      if (!alive || !res.ok) return;
      const out: string[] = [];
      for (const r of res.data.blocked ?? []) {
        const start = fromISODate(r.startDate);
        const end = fromISODate(r.endDate) ?? start;
        if (!start || !end) continue;
        const d = new Date(start);
        for (let i = 0; i <= 366 && d <= end; i++) {
          out.push(toISODate(d));
          d.setDate(d.getDate() + 1);
        }
      }
      setBlockedDates(out);
    });
    return () => { alive = false; };
  }, [booking.buddyId]);

  const dateLabel = (() => {
    const d = fromISODate(date);
    return d ? d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : date;
  })();

  function canSend() {
    return date.trim().length > 0;
  }

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}><ClockRoom sheet />
      <DraftChoices now={[date, time, location]} saved={[booking.bookingDate.slice(0, 10), booking.startTime ?? '', booking.meetingPlace ?? '']} />
      <View style={[modal.wrap, { paddingBottom: insets.bottom + 16 }]}>
        <SettingsSheetHeader title="Suggest changes" onClose={onClose} />
        <KeyboardSafeView offset={insets.top} contentContainerStyle={[column, modal.body]}>
          <Text style={modal.sub}>Propose alternative details. The traveler can accept or decline your suggestion.</Text>

          <View style={modal.field}>
            <FieldLabel>Proposed date</FieldLabel>
            <PickField icon={CalendarDays} value={date ? dateLabel : null} empty="Select date" onPress={() => setDatePickerOpen(true)} />
          </View>
          <GlobalCalendarPicker
            visible={datePickerOpen}
            mode="single"
            value={date || null}
            minDate={toISODate(new Date())}
            title="Proposed date"
            disabledDates={blockedDates}
            disabledDatesNote="Crossed-out dates are blocked in your availability."
            onConfirm={(v) => { setDate(v ?? ''); setDatePickerOpen(false); }}
            onCancel={() => setDatePickerOpen(false)}
          />

          <View style={modal.pair}>
            <View style={[modal.field, modal.half]}>
              <FieldLabel>Start time</FieldLabel>
              <DatePickerField
                mode="time"
                value={time ? new Date(`1970-01-01T${time.length === 5 ? time : time.slice(0,5)}:00`) : null}
                onChange={(d) => setTime(`${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`)}
                label="Start time" placeholder="Select start time"
              />
            </View>
            <View style={[modal.field, modal.half]}>
              <FieldLabel>Duration (hours)</FieldLabel>
              <DraftInput saved={String(booking.durationH)}
                style={modal.input}
                value={duration}
                onChangeText={setDuration}
                placeholder="e.g. 3" accessibilityLabel="Duration (hours)"
                placeholderTextColor={brand.secondary}
                keyboardType="numeric"
              />
            </View>
          </View>

          <View style={modal.field}>
            <FieldLabel>Meetup location</FieldLabel>
            <PickField icon={MapPin} value={location || null} empty="A public place, such as a landmark" onPress={() => setLocationPickerOpen(true)} />
          </View>
          <GlobalPlacePicker
            visible={locationPickerOpen}
            onClose={() => setLocationPickerOpen(false)}
            onSelect={(place: Place) => { if (place.type === 'city' || place.name === place.city) Alert.alert('Choose a place', `${place.name} is a city. Choose the place in it where you want to meet.`); else setLocation(place.city ? `${place.name}, ${place.city}` : place.name); }}
            title="Meetup location"
            placeholder="Venue or landmark…"
            usedFor="buddy_meetup_location"
          />

          <View style={modal.field}>
            <FieldLabel>Message to traveler</FieldLabel>
            <DraftInput saved=""
              style={[modal.input, modal.multiline]}
              value={message}
              onChangeText={setMessage}
              placeholder="Explain the suggested change…" accessibilityLabel="Message to traveler"
              placeholderTextColor={brand.secondary}
              multiline
            />
          </View>

          <SettingsButton
            label={canSend() ? 'Send suggestion' : 'Enter a date to continue'}
            tone={canSend() ? 'main' : 'quiet'}
            onPress={() => {
              if (!canSend()) return;
              onConfirm({
                proposedDate: date,
                proposedTime: time || undefined,
                proposedDurationH: typedNumber(duration) || undefined,
                proposedLocation: location !== (booking.meetingPlace ?? '') ? location : undefined,
                message: message || undefined,
              });
            }}
          />
        </KeyboardSafeView>
      </View>
    </Modal>
  );
}

// ── Request card ──────────────────────────────────────────────────────────────

const requestDay = (booking: BuddyBooking) => formatISODay(booking.bookingDate, 'en-US', { weekday: 'long', month: 'short', day: 'numeric' });

function RequestCard({
  booking,
  now,
  photo,
  onAccept,
  onDecline,
  onSuggest,
  looking, shut,
}: {
  booking: BuddyBooking; /** An answer to one of the requests is on its way, or this one is being looked for. */ shut: boolean;
  now: number;
  /** The first request of a city shows it. The next ones of the same city are told apart by their words. */
  photo: boolean;
  /** A suggestion got no reply, and the app is looking whether it arrived. */
  looking: boolean;
  onAccept: (id: string) => void;
  onDecline: (id: string) => void;
  onSuggest: (booking: BuddyBooking) => void;
}) {
  return (
    <View style={rc.pass}>
      <View style={[rc.head, photo && rc.headPhoto]}>
        {photo ? <ServicePhoto service={booking.category} city={booking.city} style={StyleSheet.absoluteFill} /> : null}
        <TimeLeft time={answerTime(booking.answerBy, now)} />
        <View style={rc.when}>
          <DayBlock date={booking.bookingDate} tone="paper" />
          <View style={rc.words}>
            <Big byDay most={38} inset={24 + 36 + 14 + 70} style={rc.service}>{buddyServiceName(booking.category)}</Big>
            <Text style={rc.facts}>{bookingFacts(booking)}</Text>
          </View>
        </View>
      </View>

      <View style={rc.body}>
        <Fact icon={MapPin}>{booking.meetingPlace ?? booking.city}</Fact>
        <Fact icon={UserRound}>Traveler</Fact>
        {booking.notes ? (
          <View style={rc.notes}>
            <Text style={rc.notesLabel}>Traveler notes</Text>
            <Text style={rc.notesBody}>{booking.notes}</Text>
          </View>
        ) : null}
        <View style={rc.policy}>
          <ShieldCheck size={18} strokeWidth={2.2} color={brand.onInk} />
          <Text style={rc.policyText}>Non-dating policy applies · Traveler has read safety guidelines</Text>
        </View>
      </View>

      <TicketTear ground={brand.paper} line="#6B6B73" />

      <View style={rc.stub}>
        <View style={rc.earn}>
          <Text style={rc.earnLabel}>You earn (estimated)</Text>
          <YourShare booking={booking} />
        </View>

        {looking && <Text accessibilityRole="alert" style={rc.looking}>Rumazi did not answer. Checking whether your suggestion was sent. This can take a moment…</Text>}

        <View style={rc.actions}>
          <Answer label="Decline" tone="paper" disabled={shut} onPress={() => onDecline(booking.id)} />
          <Answer label="Accept" tone="orange" wide disabled={shut} onPress={() => onAccept(booking.id)} />
        </View>
        {!booking.quoteVersion && <Answer label="Suggest changes" tone="ink" icon={<PencilLine size={18} strokeWidth={2.3} color={brand.paper} />} disabled={shut} onPress={() => onSuggest(booking)} />}
      </View>
    </View>
  );
}

function Fact({ icon: Icon, children }: { icon: typeof Star; children: string }) {
  return (
    <View style={rc.fact}>
      <Icon size={21} strokeWidth={2.2} color={brand.paper} />
      <View style={rc.words}>
        <Text style={rc.factText}>{children}</Text>
      </View>
    </View>
  );
}

const ANSWER = { orange: [brand.orange, brand.ink], paper: [brand.paper, brand.ink], ink: ['#2A2A2F', brand.paper] } as const;
/** One of the answers to a request. While none can be given it looks shut. */
function Answer({ label, tone, wide, icon, disabled, onPress }: { label: string; tone: keyof typeof ANSWER; wide?: boolean; icon?: React.ReactNode; disabled: boolean; onPress: () => void }) {
  const [ground, words] = ANSWER[tone];
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [rc.answer, { backgroundColor: ground }, tone !== 'ink' && (wide ? rc.answerWide : rc.answerHalf), pressed && rc.pressed, disabled && rc.answerShut]}>
      {icon}
      <Text style={[rc.answerText, { color: words }]}>{label}</Text>
    </Pressable>
  );
}

// ── Which requests may still be answered ──────────────────────────────────────

/**
 * Still waiting for this Buddy's answer at `nowMs`. `answerBy` is the server's
 * own close (api-server lib/rentBuddyAnswerWindow.ts: the earlier of the answer
 * deadline and the service date). The dashboard reader already withholds a
 * closed request; this repeats the check for a request already on screen,
 * because the screen can outlive the window it was loaded in.
 */
function awaitingAnswer(r: BuddyBooking, nowMs: number): boolean {
  return (r.status === 'requested' || r.status === 'pending') && !r.buddyAccepted && !r.quoteRetired
    && (r.answerBy == null || Date.parse(r.answerBy) > nowMs);
}

/** Server refusals meaning the request is no longer waiting, not that the answer failed. */
const NO_LONGER_WAITING = new Set(['request_expired', 'stale_appointment_quote', 'invalid_transition', 'not_found']);
const NO_LONGER_WAITING_COPY = 'This request is no longer waiting for your answer.';

// ── Screen ────────────────────────────────────────────────────────────────────

export default function BuddyRequests() {
  const insets = useSafeAreaInsets(), now = useMinuteClock(useOnScreen());
  const { decline } = useLocalSearchParams<{ decline?: string }>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [requests, setRequests] = useState<BuddyBooking[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [declineId, setDeclineId] = useState<string | null>(null);
  const [suggestBooking, setSuggestBooking] = useState<BuddyBooking | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  const [looking, setLooking] = useState<readonly string[]>([]); // the requests whose suggestion is being looked for
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  const actingLockRef = useRef(false), loaded = useRef(false), unsure = useRef(new Map<string, { payload: Suggested; at: number; gaveUpAt: number }>()), unsent = useRef(new Map<string, Suggested>()), [stale, setStale] = useState(false); // unsure: a suggestion got no answer; unsent: it did not arrive

  // A form is open. A second one would take its place with what was typed into it, and an iPhone shows no two at a time.
  const formOpen = useRef(false);
  useEffect(() => { formOpen.current = declineId != null || suggestBooking != null; }, [declineId, suggestBooking]);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    const res = await rentABuddy.getDashboardRequests(); setStale(loaded.current && isTemporaryFailure(res));
    if (!silent) setLoading(false); if (res.ok) loaded.current = true;
    if (res.ok) {
      setRequests(res.data.requests.filter((r) => awaitingAnswer(r, Date.now()))); // both waiting statuses (rebook writes pending), still inside their answer window
    } else if (!loaded.current || !isTemporaryFailure(res)) { // without an answer the requests that were read stay
      setError(bookingErrorCopy(res.error, 'Please try again.'));
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  useReadAfterLeaving(useCallback(() => { void load(true); }, [load]));

  // Resume: a request shown before the app went to the background may have
  // closed meanwhile (deadline or service date passed, a newer quote replaced
  // it, the traveller cancelled). Re-read the list when the app is active again.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => { if (next === 'active') void load(true); });
    return () => sub.remove();
  }, [load]);

  // A request that closed while it was on screen: take it off, say so, re-read.
  const dropClosed = useCallback((id: string) => {
    setRequests((prev) => prev.filter((r) => r.id !== id));
    Alert.alert('Request closed', NO_LONGER_WAITING_COPY);
    void load(true);
  }, [load]);

  // `decline=<booking id>` (Live Pulse's "Decline") opens that request's own
  // Decline sheet, with its reason, once the list has loaded. A request that
  // is no longer waiting for an answer is not in the list, so say so.
  const declineArrival = useRef(typeof decline === 'string' && decline ? decline : null);
  useEffect(() => {
    const target = declineArrival.current;
    if (!target || loading || error) return;
    declineArrival.current = null;
    if (requests.some((r) => r.id === target)) setDeclineId(target);
    else Alert.alert('Request not found', 'This request is no longer waiting for your answer.');
  }, [loading, error, requests]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load(true);
    setRefreshing(false);
  }, [load]);

  const handleAccept = useCallback(async (id: string) => {
    if (actingLockRef.current) return;
    actingLockRef.current = true;
    setActing(id);
    try {
      const booking = requests.find(row => row.id === id);
      // Confirmation recheck: never send an answer for a request that has closed on screen.
      if (!booking || !awaitingAnswer(booking, Date.now())) { dropClosed(id); return; }
      const res = booking.quoteVersion ? await rentABuddy.appointmentAction(booking, 'accept') : await rentABuddy.acceptBooking(id);
      if (!res.ok) {
        if (NO_LONGER_WAITING.has(res.error)) { dropClosed(id); return; }
        if (noReply(res)) await load(true); // the server takes one answer only
        Alert.alert(...changeNotice(res, 'There was a problem', 'Could not accept booking.', WAITING_IF_LISTED));
        return;
      }
      setRequests((prev) => prev.filter((r) => r.id !== id));
      if (booking?.quoteVersion) Alert.alert('Offer accepted', 'The traveler can now confirm this appointment.');
      else Alert.alert('Booking accepted!', 'The traveler has been notified. Check upcoming bookings in your dashboard.');
    } finally {
      actingLockRef.current = false;
      setActing(null);
    }
  }, [requests, dropClosed, load]);

  const handleDecline = useCallback(async (reason: string) => {
    if (!declineId) return;
    if (actingLockRef.current) return;
    const id = declineId;
    actingLockRef.current = true;
    setDeclineId(null);
    setActing(id);
    try {
      const booking = requests.find(row=>row.id===id);
      if (!booking || !awaitingAnswer(booking, Date.now())) { dropClosed(id); return; }
      const res = booking.quoteVersion ? await rentABuddy.appointmentAction(booking,'withdraw') : await rentABuddy.declineBooking(id, reason || undefined);
      if (!res.ok) {
        if (NO_LONGER_WAITING.has(res.error)) { dropClosed(id); return; }
        if (noReply(res)) await load(true);
        Alert.alert(...changeNotice(res, 'There was a problem', 'Could not decline booking.', WAITING_IF_LISTED));
        return;
      }
      setRequests((prev) => prev.filter((r) => r.id !== id));
    } finally {
      actingLockRef.current = false;
      setActing(null);
    }
  }, [declineId, requests, dropClosed, load]);

  // The server files every suggestion it gets, so no second one leaves before the first was looked for.
  const findSuggestion = useCallback(async (booking: BuddyBooking): Promise<void> => {
    const { id } = booking, last = unsure.current.get(id);
    if (!last) return;
    setLooking((ids) => [...ids, id]);
    const found = await findLate(async () => { const res = await rentABuddy.getBookingChangeRequests(id); return res.ok ? rentABuddy.sentSuggestion(res, last.payload, last.at) : undefined; }, last.gaveUpAt);
    setLooking((ids) => ids.filter((one) => one !== id));
    const keep = () => { unsure.current.delete(id); unsent.current.set(id, last.payload); };
    const which = `the request for ${requestDay(booking)}${booking.startTime ? ` at ${showClock(booking.startTime, 'numeric')}` : ''}`;
    const later = `Send or close this form first, then press “Suggest changes” on ${which}. If you close the form, what you typed in it is lost.`, kept = `That suggestion is kept. ${later}`;
    const reopen = () => { keep(); if (formOpen.current) Alert.alert('Another form is open', kept); else setSuggestBooking(booking); };
    if (found === undefined) { Alert.alert('No reply yet', 'Your suggestion may or may not have been sent, and that could not be checked. Try again to check it.'); return; }
    if (typeof found === 'string') {
      unsure.current.delete(id);
      setRequests((prev) => prev.filter((r) => r.id !== id));
      Alert.alert('Suggestion sent', 'The traveler has been notified of your proposed changes.');
      return;
    }
    if (found) {
      if (here.current && formOpen.current) { Alert.alert('Not known yet', `Rumazi did not answer. It has a suggestion of yours for a request, but that may be an earlier one. ${later}`); return; }
      Alert.alert('Not known yet', 'Rumazi did not answer. It has a suggestion of yours for this request, but that may be an earlier one. Open the booking and look before you send another.', [
        { text: 'Not now', style: 'cancel' },
        { text: 'Open booking', onPress: () => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id } }) },
        ...(here.current ? [{ text: 'Send another', onPress: reopen }] : []),
      ]);
      return;
    }
    keep();
    if (here.current && formOpen.current) { Alert.alert('Suggestion not sent', `Rumazi does not have it. ${kept}`); return; }
    Alert.alert('Suggestion not sent', 'Rumazi does not have your suggestion. You can send it again.', here.current ? [{ text: 'Not now', style: 'cancel' }, { text: 'Send it again', onPress: reopen }] : undefined); // the page with the form can be gone
  }, []);

  const handleSuggest = useCallback(async (payload: Suggested) => {
    if (!suggestBooking) return;
    if (actingLockRef.current) return;
    const id = suggestBooking.id;
    actingLockRef.current = true;
    setSuggestBooking(null);
    setActing(id);
    try {
      // A suggestion answers the request too: the same recheck as Accept and Decline.
      const booking = requests.find(row => row.id === id);
      if (!booking || !awaitingAnswer(booking, Date.now())) { dropClosed(id); return; }
      const at = Date.now(), res = await rentABuddy.suggestChanges(id, payload);
      if (!res.ok) {
        if (NO_LONGER_WAITING.has(res.error)) { dropClosed(id); return; }
        if (noReply(res)) { unsure.current.set(id, { payload, at, gaveUpAt: Date.now() }); void findSuggestion(booking); return; } // the look takes a while: other requests can be answered meanwhile
        if (res.error === 'invalid_location') { unsent.current.set(id, payload); setSuggestBooking(booking); Alert.alert('Choose a public place', 'Nothing was sent. The meeting has to be at a public place, such as a hotel lobby, a landmark or a café.'); return; } Alert.alert('There was a problem', bookingErrorCopy(res.error, changeRefusedCopy(res.error, 'Could not send suggestion.')));
        return;
      }
      unsent.current.delete(id);
      setRequests((prev) => prev.filter((r) => r.id !== id));
      Alert.alert('Suggestion sent', 'The traveler has been notified of your proposed changes.');
    } finally {
      actingLockRef.current = false;
      setActing(null);
    }
  }, [suggestBooking, requests, dropClosed, findSuggestion]);

  return (
    <View style={s.wrap}>
      <BuddyPageHeader inColumn title="Booking requests" onBack={() => returnToPreviousScreen('/(rent-a-buddy)/buddy-dashboard')}>
        {requests.length > 0 ? (
          <View accessible accessibilityLabel={`${countOf(requests.length, 'request')} waiting`} style={s.countBadge}>
            <Text style={s.countText}>{requests.length}</Text>
          </View>
        ) : null}
      </BuddyPageHeader>
      <StaleNote show={stale} onRetry={() => { void load(true); }} />

      {loading ? (
        <WorkLoading label="Loading requests…" tall={360} rows={1} />
      ) : error ? (
        <TravelErrorState title="Couldn't load requests" sub={error} onRetry={() => load()} />
      ) : (
        <FlatList
          data={requests}
          keyExtractor={(item) => item.id}
          renderItem={({ item, index }) => (
            <RequestCard
              booking={item} now={now} photo={requests.findIndex((r) => r.city === item.city) === index}
              onAccept={(id) => acting !== id && handleAccept(id)}
              onDecline={(id) => setDeclineId(id)}
              looking={looking.includes(item.id)} shut={acting !== null || looking.includes(item.id)}
              onSuggest={(bk) => { if (looking.includes(bk.id)) return; if (!unsure.current.has(bk.id)) setSuggestBooking(bk); else void findSuggestion(bk); }}
            />
          )}
          contentContainerStyle={[column, s.list, { paddingBottom: insets.bottom + 48 }]}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />
          }
          ListEmptyComponent={
            <EmptyState icon={Inbox} title="No pending requests" description="New booking requests from travelers will appear here." />
          }
          showsVerticalScrollIndicator={false}
        />
      )}

      <DeclineSheet
        bookingId={declineId}
        onClose={() => setDeclineId(null)}
        onConfirm={handleDecline}
      />
      {suggestBooking && (
        <SuggestSheet
          booking={suggestBooking}
          typed={unsent.current.get(suggestBooking.id)}
          onClose={() => { unsent.current.delete(suggestBooking.id); setSuggestBooking(null); }} // dropped is dropped
          onConfirm={handleSuggest}
        />
      )}
    </View>
  );
}

/** A sum to show, or null when there is none to show. Nothing known is never written as $0.00. */
const knownSum = (usd: number | null | undefined) => (typeof usd === 'number' && Number.isFinite(usd) && usd >= 0.01 ? `$${usd.toFixed(2)}` : null);

/**
 * What the server says this Buddy would earn, and what the traveller pays. Only the server knows the fee, so without its
 * number (null, or an older server that sends none) there is no sum here: the page says so and works nothing out itself.
 * It does not say when or how the fee is taken: a booking paid in cash is handed over whole, and is never charged in the app.
 */
function YourShare({ booking }: { booking: BuddyBooking }) {
  const share = knownSum(booking.earningsEstimateUsd), price = knownSum(booking.totalUsd);
  if (!share && !price) return <Text style={rc.earnUnknown}>No price is set for this request.</Text>;
  const pays = price ? `The traveler pays ${price}. ` : '';
  return (
    <>
      {share ? <Big most={44} inset={2 * PAD + 36} style={rc.earnSum}>{share}</Big> : <Text style={rc.earnUnknown}>We cannot show your share of this booking.</Text>}
      <Text style={rc.factBelow}>{share ? `${pays}This is your part after our fee. Tips, refunds and taxes are not counted.` : `${pays}Your share is that price less our fee.`}</Text>
    </>
  );
}

const s = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: brand.paper },
  countBadge: { minWidth: 38, minHeight: 38, borderRadius: 19, backgroundColor: brand.orange, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 11 },
  countText: { fontVariant: ['tabular-nums'], fontSize: 18, lineHeight: 23, fontWeight: '900', color: brand.ink },
  list: { flexGrow: 1, paddingHorizontal: 12, paddingTop: 10, gap: 14 },
});

const rc = StyleSheet.create({
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  words: { flex: 1, gap: 1 },
  pass: { borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink },
  head: { padding: 18, paddingBottom: 6, gap: 20, justifyContent: 'space-between' },
  headPhoto: { minHeight: 248, paddingBottom: 14 },
  when: { flexDirection: 'row', alignItems: 'flex-end', gap: 14 },

  body: { paddingHorizontal: 18, paddingTop: 16, paddingBottom: 8, gap: 15 },
  service: { color: brand.paper },
  facts: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.paper },
  fact: { flexDirection: 'row', gap: 12 },
  factText: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.paper },
  factBelow: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.onInk },
  notes: { borderRadius: 18, padding: 15, gap: 3, backgroundColor: '#26262B' },
  notesLabel: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.15, color: brand.onInk },
  notesBody: { fontSize: 17, lineHeight: 24, fontWeight: '500', letterSpacing: -0.3, color: brand.paper },
  policy: { flexDirection: 'row', gap: 10 },
  policyText: { flex: 1, fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: brand.onInk },

  stub: { paddingHorizontal: 18, paddingTop: 8, paddingBottom: 18, gap: 10 },
  earn: { gap: 3, marginBottom: 6 },
  earnUnknown: { fontSize: 19, lineHeight: 25, fontWeight: '700', letterSpacing: -0.4, color: brand.paper },
  earnLabel: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.onInk },
  earnSum: { color: brand.accent, fontVariant: ['tabular-nums'] },
  looking: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: brand.paper },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  answer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, minHeight: 56, borderRadius: 28, paddingHorizontal: 20, paddingVertical: 12 },
  answerHalf: { flexGrow: 1, flexBasis: 110 },
  answerWide: { flexGrow: 2, flexBasis: 150 },
  answerText: { ...voice.button, fontSize: 17, textAlign: 'center', flexShrink: 1 },
  answerShut: { opacity: 0.45 },
});

const modal = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: brand.paper },
  body: { paddingHorizontal: PAD, paddingBottom: 24, gap: 18 },
  pressed: { opacity: 0.88 },
  sub: { fontSize: 17, lineHeight: 25, letterSpacing: -0.3, color: '#5E5E65' },
  option: {
    flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 60,
    borderRadius: 20, paddingHorizontal: 18, paddingVertical: 14, backgroundColor: brand.soft,
  },
  optionOn: { backgroundColor: brand.ink },
  optionText: { flex: 1, fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  optionTextOn: { color: brand.paper },
  field: { gap: 7 },
  pair: { flexDirection: 'row', flexWrap: 'wrap', gap: 14 },
  half: { flexGrow: 1, flexBasis: 140 },
  input: {
    borderWidth: 1.5, borderColor: '#8A8A92', borderRadius: 16, paddingHorizontal: 16, paddingVertical: 12,
    fontSize: 17, minHeight: 58, color: brand.ink, backgroundColor: brand.paper,
  },
  multiline: { minHeight: 120, textAlignVertical: 'top' },
});

const WAITING_IF_LISTED = 'Rumazi did not answer, so your answer may or may not have arrived. If the request is still in this list, you can answer it again.';

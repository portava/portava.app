import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, FlatList, StyleSheet, Pressable, Alert,
  RefreshControl, ScrollView, AppState,
} from 'react-native'; import { Modal, DraftChoices, DraftDismiss, DraftInput } from '../../../src/components/ui/Modal.tsx'; import { ClockRoom } from '../../../src/components/ui/ClockRoom.tsx';
import { router, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { useReadAfterLeaving } from '../../../src/hooks/useRefreshOnReturn.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { FrontStatusBar } from '../../../src/components/ui/FrontStatusBar.tsx';
import { ArrowLeft, Star, X, Check, Edit2, AlertCircle } from 'lucide-react-native';
import { GlobalPlacePicker } from '../../../src/components/selectors/GlobalPlacePicker';
import { KeyboardSafeView } from '../../../src/components/ui/KeyboardSafeView';
import type { Place } from '../../../src/lib/location/placeTypes';
import {
  TravelButton, TravelCard, TravelLoadingState,
  TravelErrorState, TravelEmptyState,
} from '../../../src/components/primitives';
import { DatePickerField } from '../../../src/components/DateTimePickerField';
import { GlobalCalendarPicker } from '../../../src/components/selectors/GlobalCalendarPicker';
import { formatISODay, toISODate, fromISODate } from '../../../src/lib/dateTime/formatters';
import { color, space, radius, type as t, icon, avatar, dot } from '../../../src/theme/tokens';
import { buddyServiceName } from '../../../src/lib/buddyServices.ts';
import * as rentABuddy from '../../../src/services/rentABuddy';
import type { BuddyBooking } from '../../../src/services/rentABuddy';
import { bookingErrorCopy, changeNotice, changeRefusedCopy, findLate, noReply } from '../../../src/services/rentABuddyBookingErrors'; import { isTemporaryFailure } from '../../../src/lib/refreshFailure'; import { StaleNote } from '../../../src/components/rentabuddy/StaleNote';
import { showClock } from '../../../src/lib/meetupTime.ts'; import { typedNumber } from '../../../src/lib/typedNumber.ts';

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
      <View style={[modal.wrap, { paddingBottom: insets.bottom + space.lg }]}>
        <View style={modal.header}>
          <Text style={modal.title}>Decline booking</Text>
          <DraftDismiss accessibilityRole="button" accessibilityLabel="Close" onPress={close} hitSlop={{ top: 19, bottom: 5, left: 12, right: 12 }}>
            <X size={20} color={color.mute} />
          </DraftDismiss>
        </View>
        <KeyboardSafeView offset={insets.top}>
          <Text style={modal.sub}>Help us improve by sharing why you're declining.</Text>
          {DECLINE_REASONS.map((r) => (
            <Pressable accessibilityRole="radio" accessibilityState={{ checked: reason === r }}
              key={r}
              style={modal.option}
              onPress={() => setReason(r)}
            >
              <View style={[modal.radio, reason === r && modal.radioOn]}>
                {reason === r && <View style={modal.radioDot} />}
              </View>
              <Text style={[modal.optionText, reason === r && modal.optionActive]}>{r}</Text>
            </Pressable>
          ))}
          {reason === 'Other' && (
            <DraftInput saved=""
              style={modal.input}
              value={custom}
              onChangeText={setCustom}
              placeholder="Tell us more (optional)…" accessibilityLabel="Tell us more (optional)"
              placeholderTextColor={color.mute}
              multiline
            />
          )}
          <TravelButton
            label={reason ? 'Decline request' : 'Select a reason'}
            variant={reason ? 'secondary' : 'ghost'}
            full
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
      <View style={[modal.wrap, { paddingBottom: insets.bottom + space.lg }]}>
        <View style={modal.header}>
          <Text style={modal.title}>Suggest changes</Text>
          <DraftDismiss accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={{ top: 19, bottom: 5, left: 12, right: 12 }}>
            <X size={20} color={color.mute} />
          </DraftDismiss>
        </View>
        <KeyboardSafeView offset={insets.top}>
          <Text style={modal.sub}>Propose alternative details. The traveller can accept or decline your suggestion.</Text>

          <Text style={modal.fieldLabel}>Proposed date</Text>
          <Pressable accessibilityRole="button" onPress={() => setDatePickerOpen(true)}>
            <Text style={[modal.input, { marginBottom: space.lg }, !date && { color: color.mute }]} numberOfLines={1}>
              {date ? dateLabel : 'Select date'}
            </Text>
          </Pressable>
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

          <View style={{ flexDirection: 'row', gap: space.sm, marginBottom: space.lg }}>
            <View style={{ flex: 1 }}>
              <Text style={modal.fieldLabel}>Start time</Text>
              <DatePickerField
                mode="time"
                value={time ? new Date(`1970-01-01T${time.length === 5 ? time : time.slice(0,5)}:00`) : null}
                onChange={(d) => setTime(`${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`)}
                label="Start time" placeholder="Select start time"
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={modal.fieldLabel}>Duration (hours)</Text>
              <DraftInput saved={String(booking.durationH)}
                style={modal.input}
                value={duration}
                onChangeText={setDuration}
                placeholder="e.g. 3" accessibilityLabel="Duration (hours)"
                placeholderTextColor={color.mute}
                keyboardType="numeric"
              />
            </View>
          </View>

          <Text style={modal.fieldLabel}>Meetup location</Text>
          <Pressable accessibilityRole="button" onPress={() => setLocationPickerOpen(true)}>
            <Text style={[modal.input, { marginBottom: space.lg }, !location && { color: color.mute }]} numberOfLines={1}>
              {location || 'A public place, such as a landmark'}
            </Text>
          </Pressable>
          <GlobalPlacePicker
            visible={locationPickerOpen}
            onClose={() => setLocationPickerOpen(false)}
            onSelect={(place: Place) => { if (place.type === 'city' || place.name === place.city) Alert.alert('Choose a place', `${place.name} is a city. Choose the place in it where you want to meet.`); else setLocation(place.city ? `${place.name}, ${place.city}` : place.name); }}
            title="Meetup location"
            placeholder="Venue or landmark…"
            usedFor="buddy_meetup_location"
          />

          <Text style={modal.fieldLabel}>Message to traveller</Text>
          <DraftInput saved=""
            style={[modal.input, modal.multiline, { marginBottom: space.lg }]}
            value={message}
            onChangeText={setMessage}
            placeholder="Explain the suggested change…" accessibilityLabel="Message to traveller"
            placeholderTextColor={color.mute}
            multiline
          />

          <TravelButton
            label={canSend() ? 'Send suggestion' : 'Enter a date to continue'}
            variant={canSend() ? 'primary' : 'ghost'}
            full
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
  onAccept,
  onDecline,
  onSuggest,
  looking, shut,
}: {
  booking: BuddyBooking; /** An answer to one of the requests is on its way, or this one is being looked for. */ shut: boolean;
  /** A suggestion got no reply, and the app is looking whether it arrived. */
  looking: boolean;
  onAccept: (id: string) => void;
  onDecline: (id: string) => void;
  onSuggest: (booking: BuddyBooking) => void;
}) {
  const dateStr = requestDay(booking);

  const isCashPayment = false;
  const cashBalanceDue = 0;

  return (
    <TravelCard style={{ padding: space.lg }}>
      {/* Traveller row */}
      <View style={rc.topRow}>
        <View style={rc.avatar}>
          <Text style={rc.avatarText}>T</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={rc.travelerName}>Traveller</Text>
          <View style={rc.trustRow}>
            <Star size={12} color={color.warn} fill={color.warn} />
            <Text style={rc.trustScore}>Trust Score visible after approval</Text>
          </View>
        </View>
        <View style={[rc.pill, { backgroundColor: '#EEF6FF' }]}>
          <Text style={[rc.pillText, { color: color.deep }]}>{buddyServiceName(booking.category)}</Text>
        </View>
      </View>

      {/* Details grid */}
      <View style={rc.details}>
        {[
          { label: 'Date', value: dateStr },
          { label: 'Duration', value: `${booking.durationH}h` },
          { label: 'Group size', value: `${booking.groupSize} ${booking.groupSize === 1 ? 'person' : 'people'}` },
          { label: 'Location', value: booking.meetingPlace ?? booking.city },
          ...(booking.startTime ? [{ label: 'Start time', value: showClock(booking.startTime, 'numeric') }] : []),
        ].map(({ label, value }) => (
          <View key={label} style={rc.detailRow}>
            <Text style={rc.detailLabel}>{label}</Text>
            <Text style={rc.detailValue}>{value}</Text>
          </View>
        ))}
      </View>

      {/* Cash balance callout */}
      {cashBalanceDue > 0 && (
        <View style={rc.cashBanner}>
          <AlertCircle size={14} color={color.warn} />
          <Text style={rc.cashText}>
            Cash balance due: ${cashBalanceDue.toFixed(2)} — collect in person
          </Text>
        </View>
      )}

      {/* Safety preferences summary */}
      <View style={rc.safetyRow}>
        <AlertCircle size={12} color={color.deep} />
        <Text style={rc.safetyText}>Non-dating policy applies · Traveller has read safety guidelines</Text>
      </View>

      {/* Earnings estimate */}
      <View style={rc.totalRow}>
        <Text style={rc.totalLabel}>You earn (estimated)</Text>
        <Text style={rc.totalValue}>${(booking.totalUsd * 0.9).toFixed(2)}</Text>
      </View>

      {/* Traveller notes */}
      {booking.notes ? (
        <View style={rc.notesWrap}>
          <Text style={rc.notesLabel}>TRAVELLER NOTES</Text>
          <Text style={rc.notesBody}>{booking.notes}</Text>
        </View>
      ) : null}

      {looking && <Text accessibilityRole="alert" style={rc.notesBody}>Rumazi did not answer. Checking whether your suggestion was sent. This can take a moment…</Text>}

      {/* Actions */}
      <View style={rc.actions}>
        <TravelButton
          label="Decline"
          variant="secondary"
          onPress={() => onDecline(booking.id)}
          full disabled={shut}
        />
        {!booking.quoteVersion && <TravelButton
          label="Suggest changes"
          variant="ghost"
          onPress={() => onSuggest(booking)}
          full disabled={shut}
          icon={<Edit2 size={13} color={color.ink} />}
        />}
        <TravelButton
          label="Accept"
          variant="primary"
          onPress={() => onAccept(booking.id)}
          full disabled={shut}
          icon={<Check size={14} color={color.onInk} />}
        />
      </View>
    </TravelCard>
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
  const insets = useSafeAreaInsets();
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
        Alert.alert(...changeNotice(res, 'Error', 'Could not accept booking.', WAITING_IF_LISTED));
        return;
      }
      setRequests((prev) => prev.filter((r) => r.id !== id));
      if (booking?.quoteVersion) Alert.alert('Offer accepted', 'The traveler can now confirm this appointment.');
      else Alert.alert('Booking accepted!', 'The traveller has been notified. Check upcoming bookings in your dashboard.');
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
        Alert.alert(...changeNotice(res, 'Error', 'Could not decline booking.', WAITING_IF_LISTED));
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
      Alert.alert('Suggestion sent', 'The traveller has been notified of your proposed changes.');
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
        if (res.error === 'invalid_location') { unsent.current.set(id, payload); setSuggestBooking(booking); Alert.alert('Choose a public place', 'Nothing was sent. The meeting has to be at a public place, such as a hotel lobby, a landmark or a café.'); return; } Alert.alert('Error', bookingErrorCopy(res.error, changeRefusedCopy(res.error, 'Could not send suggestion.')));
        return;
      }
      unsent.current.delete(id);
      setRequests((prev) => prev.filter((r) => r.id !== id));
      Alert.alert('Suggestion sent', 'The traveller has been notified of your proposed changes.');
    } finally {
      actingLockRef.current = false;
      setActing(null);
    }
  }, [suggestBooking, requests, dropClosed, findSuggestion]);

  return (
    <View style={s.wrap}>
      <View style={[s.header, { paddingTop: insets.top + space.md }]}><FrontStatusBar style="light" />
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => returnToPreviousScreen('/(rent-a-buddy)/buddy-dashboard')} hitSlop={12}>
          <ArrowLeft size={20} color={color.onInk} />
        </Pressable>
        <Text style={s.headerTitle}>Booking Requests</Text>
        {requests.length > 0 && (
          <View style={s.countBadge}>
            <Text style={s.countText}>{requests.length}</Text>
          </View>
        )}
      </View>
      <StaleNote show={stale} onRetry={() => { void load(true); }} />

      {loading ? (
        <TravelLoadingState label="Loading requests…" />
      ) : error ? (
        <TravelErrorState title="Couldn't load requests" sub={error} onRetry={() => load()} />
      ) : (
        <FlatList
          data={requests}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => (
            <RequestCard
              booking={item}
              onAccept={(id) => acting !== id && handleAccept(id)}
              onDecline={(id) => setDeclineId(id)}
              looking={looking.includes(item.id)} shut={acting !== null || looking.includes(item.id)}
              onSuggest={(bk) => { if (looking.includes(bk.id)) return; if (!unsure.current.has(bk.id)) setSuggestBooking(bk); else void findSuggestion(bk); }}
            />
          )}
          contentContainerStyle={{
            padding: space.lg,
            paddingBottom: insets.bottom + 48,
            gap: space.md,
          }}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={color.signal} />
          }
          ListEmptyComponent={
            <TravelEmptyState
              title="No pending requests"
              sub="New booking requests from travellers will appear here."
            />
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

const s = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: color.paper },
  header: {
    backgroundColor: color.ink, flexDirection: 'row',
    alignItems: 'center', gap: space.md,
    paddingHorizontal: space.lg, paddingBottom: space.lg,
  },
  headerTitle: { ...t.heading, color: color.onInk, flex: 1 },
  countBadge: {
    minWidth: 26, height: 26, borderRadius: 13,
    backgroundColor: color.signal, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6,
  },
  countText: { fontFamily: 'Courier', fontSize: 12, fontWeight: '700', color: color.onInk },
});

const rc = StyleSheet.create({
  topRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, marginBottom: space.md },
  avatar: {
    width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2,
    backgroundColor: color.haze, alignItems: 'center', justifyContent: 'center',
  },
  avatarText: { ...t.bodyStrong, color: color.mute },
  travelerName: { ...t.bodyStrong, color: color.ink },
  trustRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  trustScore: { ...t.small, color: color.mute },
  pill: { paddingHorizontal: space.sm, paddingVertical: 4, borderRadius: radius.pill },
  pillText: { fontFamily: 'Courier', fontSize: 9, fontWeight: '700', letterSpacing: 0.5 },
  details: { gap: 6, marginBottom: space.md },
  detailRow: { flexDirection: 'row', justifyContent: 'space-between' },
  detailLabel: { ...t.small, color: color.mute },
  detailValue: { ...t.small, fontWeight: '600', color: color.ink },
  cashBanner: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: '#FFF8ED', borderRadius: radius.sm,
    padding: space.md, marginBottom: space.sm,
    borderWidth: 1, borderColor: '#F5D090',
  },
  cashText: { ...t.small, color: color.warn, fontWeight: '600', flex: 1 },
  safetyRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.xs,
    marginBottom: space.md,
  },
  safetyText: { ...t.small, color: color.deep, flex: 1 },
  totalRow: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    paddingTop: space.md, borderTopWidth: 1, borderTopColor: color.haze, marginBottom: space.md,
  },
  totalLabel: { ...t.bodyStrong, color: color.mute },
  totalValue: { ...t.heading, color: color.success },
  notesWrap: { backgroundColor: color.paper, borderRadius: radius.sm, padding: space.md, marginBottom: space.md },
  notesLabel: { fontFamily: 'Courier', fontSize: 9, color: color.mute, letterSpacing: 1, marginBottom: 4 },
  notesBody: { ...t.small, color: color.ink, lineHeight: 18 },
  actions: { flexDirection: 'row', gap: space.xs, marginTop: space.xs },
});

const modal = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: color.paper, padding: space.xl },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: space.xs },
  title: { ...t.heading, color: color.ink },
  sub: { ...t.body, color: color.mute, marginBottom: space.lg, lineHeight: 22 },
  option: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: color.haze,
  },
  optionText: { ...t.body, color: color.ink },
  optionActive: { color: color.signal, fontWeight: '600' },
  radio: {
    width: icon.s20, height: icon.s20, borderRadius: icon.s20 / 2, borderWidth: 1.5,
    borderColor: color.haze, alignItems: 'center', justifyContent: 'center',
  },
  radioOn: { borderColor: color.signal },
  radioDot: { width: dot.s10, height: dot.s10, borderRadius: dot.s10 / 2, backgroundColor: color.signal },
  input: {
    borderWidth: 1.5, borderColor: color.haze, borderRadius: radius.md,
    paddingHorizontal: space.md, paddingVertical: space.md,
    ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink, backgroundColor: color.paperRaised,
  },
  multiline: { height: 80, textAlignVertical: 'top' },
  fieldLabel: { ...t.bodyStrong, color: color.ink, fontSize: 13, marginBottom: space.xs },
});

const WAITING_IF_LISTED = 'Rumazi did not answer, so your answer may or may not have arrived. If the request is still in this list, you can answer it again.';

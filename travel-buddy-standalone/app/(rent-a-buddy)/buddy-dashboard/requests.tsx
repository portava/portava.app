import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, FlatList, StyleSheet, Pressable, Alert,
  TextInput, Modal, RefreshControl, ScrollView, AppState,
} from 'react-native'; import { ClockRoom } from '../../../src/components/ui/ClockRoom.tsx';
import { router, useLocalSearchParams } from 'expo-router';
import { useReadAfterLeaving } from '../../../src/hooks/useRefreshOnReturn.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { FrontStatusBar } from '../../../src/components/ui/FrontStatusBar.tsx';
import { Star, X, Check, Edit2, AlertCircle } from 'lucide-react-native'; import { ArrowLeft } from '../../../src/components/icons/directional';
import { GlobalPlacePicker } from '../../../src/components/selectors/GlobalPlacePicker';
import { KeyboardSafeView } from '../../../src/components/ui/KeyboardSafeView';
import type { Place } from '../../../src/lib/location/placeTypes';
import {
  TravelButton, TravelCard, TravelLoadingState,
  TravelErrorState, TravelEmptyState,
} from '../../../src/components/primitives';
import { DatePickerField } from '../../../src/components/DateTimePickerField';
import { GlobalCalendarPicker } from '../../../src/components/selectors/GlobalCalendarPicker';
import { formatISODay, toISODate, fromHHmm, fromISODate } from '../../../src/lib/dateTime/formatters';
import { color, space, radius, type as t, icon, avatar, dot } from '../../../src/theme/tokens';
import { buddyServiceName } from '../../../src/lib/buddyServices.ts';
import * as rentABuddy from '../../../src/services/rentABuddy';
import type { BuddyBooking } from '../../../src/services/rentABuddy';
import { bookingErrorCopy, changeNotice, findLate, noReply } from '../../../src/services/rentABuddyBookingErrors'; import { isTemporaryFailure } from '../../../src/lib/refreshFailure'; import { StaleNote } from '../../../src/components/rentabuddy/StaleNote';
import { showClock } from '../../../src/lib/meetupTime.ts'; import { meetingPlaceText } from '../../../src/lib/rentBuddyPublicZones.ts'; import { asTyped, formatDate, formatSpan, formatUsd, numberProblem, parseTypedNumber, tr } from '../../../src/i18n/index.ts'; import { letterOf } from '../../../src/lib/signNames.ts';

const DECLINE_REASONS = { // what is sent: what the Buddy reads
  'Unavailable on this date': tr('buddyHost.declineUnavailable'),
  'Category not a match': tr('buddyHost.declineCategory'),
  'Location too far': tr('buddyHost.declineTooFar'),
  'Group size too large': tr('buddyHost.declineGroupTooLarge'),
  'Not enough notice': tr('buddyHost.declineShortNotice'),
  Other: tr('buddyHost.reasonOther'),
};

// ── Decline sheet ─────────────────────────────────────────────────────────────

function DeclineSheet({
  visible, onClose, onConfirm,
}: {
  visible: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');
  const [custom, setCustom] = useState('');
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}><ClockRoom sheet />
      <View style={[modal.wrap, { paddingBottom: insets.bottom + space.lg }]}>
        <View style={modal.header}>
          <Text style={modal.title}>{tr('buddyHost.declineBooking')}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('common.close')} onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <X size={20} color={color.mute} />
          </Pressable>
        </View>
        <KeyboardSafeView offset={insets.top}>
          <Text style={modal.sub}>{tr('buddyHost.helpUsImproveSharingWhyYoureDeclining')}</Text>
          {Object.entries(DECLINE_REASONS).map(([r, shown]) => (
            <Pressable
              key={r}
              style={modal.option}
              onPress={() => setReason(r)}
            >
              <View style={[modal.radio, reason === r && modal.radioOn]}>
                {reason === r && <View style={modal.radioDot} />}
              </View>
              <Text style={[modal.optionText, reason === r && modal.optionActive]}>{shown}</Text>
            </Pressable>
          ))}
          {reason === 'Other' && (
            <TextInput
              style={modal.input}
              value={custom}
              onChangeText={setCustom}
              placeholder={tr('buddyHost.tellUsMoreOptional')}
              placeholderTextColor={color.mute}
              multiline
            />
          )}
          <TravelButton
            label={reason ? tr('buddyHost.declineRequest') : tr('buddyHost.selectAReason')}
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
  const [duration, setDuration] = useState(asTyped(typed?.proposedDurationH ?? booking.durationH, 2));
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
    return d ? formatDate(d, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : date;
  })();

  function canSend() {
    return date.trim().length > 0;
  }

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}><ClockRoom sheet />
      <View style={[modal.wrap, { paddingBottom: insets.bottom + space.lg }]}>
        <View style={modal.header}>
          <Text style={modal.title}>{tr('buddyHost.suggestChanges')}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('common.close')} onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <X size={20} color={color.mute} />
          </Pressable>
        </View>
        <KeyboardSafeView offset={insets.top}>
          <Text style={modal.sub}>{tr('buddyHost.proposeAlternativeDetailsTravellerCan')}</Text>

          <Text style={modal.fieldLabel}>{tr('buddyHost.proposedDate')}</Text>
          <Pressable onPress={() => setDatePickerOpen(true)}>
            <Text style={[modal.input, { marginBottom: space.lg }, !date && { color: color.mute }]} numberOfLines={1}>
              {date ? dateLabel : tr('buddyHost.selectDate')}
            </Text>
          </Pressable>
          <GlobalCalendarPicker
            visible={datePickerOpen}
            mode="single"
            value={date || null}
            minDate={toISODate(new Date())}
            title={tr('buddyHost.proposedDate')}
            disabledDates={blockedDates}
            disabledDatesNote={tr('buddyHost.crossedOutDatesBlockedAvailability')}
            onConfirm={(v) => { setDate(v ?? ''); setDatePickerOpen(false); }}
            onCancel={() => setDatePickerOpen(false)}
          />

          <View style={{ flexDirection: 'row', gap: space.sm, marginBottom: space.lg }}>
            <View style={{ flex: 1 }}>
              <Text style={modal.fieldLabel}>{tr('buddyHost.startTime')}</Text>
              <DatePickerField
                mode="time"
                value={fromHHmm(time.slice(0, 5))}
                onChange={(d) => setTime(`${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`)}
                placeholder={tr('buddyHost.selectStartTime')}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={modal.fieldLabel}>{tr('buddyHost.durationHours')}</Text>
              <TextInput
                style={modal.input}
                value={duration}
                onChangeText={setDuration}
                placeholder={tr('buddyHost.forExample', { value: 3 })}
                placeholderTextColor={color.mute}
                keyboardType="numeric"
              />
            </View>
          </View>

          <Text style={modal.fieldLabel}>{tr('buddyHost.meetupLocation')}</Text>
          <Pressable onPress={() => setLocationPickerOpen(true)}>
            <Text style={[modal.input, { marginBottom: space.lg }, !location && { color: color.mute }]} numberOfLines={1}>
              {location ? meetingPlaceText(location) : tr('buddyHost.publicPlaceLandmark')}
            </Text>
          </Pressable>
          <GlobalPlacePicker
            visible={locationPickerOpen}
            onClose={() => setLocationPickerOpen(false)}
            onSelect={(place: Place) => { if (place.type === 'city' || place.name === place.city) Alert.alert(tr('buddyHost.chooseAPlace'), tr('buddyHost.isACityChoosePlaceInIt', { city: place.name })); else setLocation(place.city ? `${place.name}, ${place.city}` : place.name); }}
            title={tr('buddyHost.meetupLocation')}
            placeholder={tr('buddyHost.venueOrLandmark')}
            usedFor="buddy_meetup_location"
          />

          <Text style={modal.fieldLabel}>{tr('buddyHost.messageToTraveller')}</Text>
          <TextInput
            style={[modal.input, modal.multiline, { marginBottom: space.lg }]}
            value={message}
            onChangeText={setMessage}
            placeholder={tr('buddyHost.explainTheSuggestedChange')}
            placeholderTextColor={color.mute}
            multiline
          />

          <TravelButton
            label={canSend() ? tr('buddyHost.sendSuggestion') : tr('buddyHost.enterDateContinue')}
            variant={canSend() ? 'primary' : 'ghost'}
            full
            onPress={() => {
              if (!canSend()) return; const unread = numberProblem([tr('buddyHost.durationHours'), duration, 2]); if (unread) { Alert.alert(tr('common.error'), unread); return; }
              onConfirm({
                proposedDate: date,
                proposedTime: time || undefined,
                proposedDurationH: parseTypedNumber(duration, 2) || undefined,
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

const requestDay = (booking: BuddyBooking) => formatISODay(booking.bookingDate, { weekday: 'long', month: 'short', day: 'numeric' });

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
          <Text style={rc.avatarText}>{letterOf(tr('buddyHost.traveller'))}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={rc.travelerName}>{tr('buddyHost.traveller')}</Text>
          <View style={rc.trustRow}>
            <Star size={12} color={color.warn} fill={color.warn} />
            <Text style={rc.trustScore}>{tr('buddyHost.trustScoreVisibleAfterApproval')}</Text>
          </View>
        </View>
        <View style={[rc.pill, { backgroundColor: '#EEF6FF' }]}>
          <Text style={[rc.pillText, { color: color.deep }]}>{buddyServiceName(booking.category)}</Text>
        </View>
      </View>

      {/* Details grid */}
      <View style={rc.details}>
        {[
          { label: tr('buddyHost.date'), value: dateStr },
          { label: tr('buddyHost.duration'), value: formatSpan(booking.durationH, 'hour') },
          { label: tr('buddyHost.groupSize'), value: tr('buddyHost.people', { count: booking.groupSize }) },
          { label: tr('buddyHost.location'), value: booking.meetingPlace ? meetingPlaceText(booking.meetingPlace) : booking.city },
          ...(booking.startTime ? [{ label: tr('buddyHost.startTime'), value: showClock(booking.startTime, 'numeric') }] : []),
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
            {tr('buddyHost.cashBalanceDueCollectPerson', { usd: formatUsd(cashBalanceDue.toFixed(2)) })}
          </Text>
        </View>
      )}

      {/* Safety preferences summary */}
      <View style={rc.safetyRow}>
        <AlertCircle size={12} color={color.deep} />
        <Text style={rc.safetyText}>{tr('buddyHost.nonDatingPolicyAppliesTravellerHasRead')}</Text>
      </View>

      {/* Earnings estimate */}
      <View style={rc.totalRow}>
        <Text style={rc.totalLabel}>{tr('buddyHost.youEarnEstimated')}</Text>
        <Text style={rc.totalValue}>{formatUsd((booking.totalUsd * 0.9).toFixed(2))}</Text>
      </View>

      {/* Traveller notes */}
      {booking.notes ? (
        <View style={rc.notesWrap}>
          <Text style={rc.notesLabel}>{tr('buddyHost.travellerNotes')}</Text>
          <Text style={rc.notesBody}>{booking.notes}</Text>
        </View>
      ) : null}

      {looking && <Text accessibilityRole="alert" style={rc.notesBody}>{tr('buddyHost.portavaDidNotAnswerCheckingWhetherSuggestion')}</Text>}

      {/* Actions */}
      <View style={rc.actions}>
        <TravelButton
          label={tr('common.decline')}
          variant="secondary"
          onPress={() => onDecline(booking.id)}
          full disabled={shut}
        />
        {!booking.quoteVersion && <TravelButton
          label={tr('buddyHost.suggestChanges')}
          variant="ghost"
          onPress={() => onSuggest(booking)}
          full disabled={shut}
          icon={<Edit2 size={13} color={color.ink} />}
        />}
        <TravelButton
          label={tr('common.accept')}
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
const NO_LONGER_WAITING_COPY = tr('buddyHost.thisRequestNoLongerWaitingAnswer');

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
      setError(bookingErrorCopy(res.error, tr('common.pleaseTryAgain')));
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
    Alert.alert(tr('buddyHost.requestClosed'), NO_LONGER_WAITING_COPY);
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
    else Alert.alert(tr('buddyHost.requestNotFound'), tr('buddyHost.thisRequestNoLongerWaitingAnswer'));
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
        Alert.alert(...changeNotice(res, tr('common.error'), tr('buddyHost.couldNotAcceptBooking'), WAITING_IF_LISTED));
        return;
      }
      setRequests((prev) => prev.filter((r) => r.id !== id));
      if (booking?.quoteVersion) Alert.alert(tr('buddyHost.offerAccepted'), tr('buddyHost.theTravelerCanNowConfirmAppointment'));
      else Alert.alert(tr('buddyHost.bookingAccepted'), tr('buddyHost.theTravellerHasBeenNotifiedCheckUpcoming'));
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
        Alert.alert(...changeNotice(res, tr('common.error'), tr('buddyHost.couldNotDeclineBooking'), WAITING_IF_LISTED));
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
    const day = requestDay(booking), which = booking.startTime ? tr('buddyHost.theRequestForAt', { day, time: showClock(booking.startTime, 'numeric') }) : tr('buddyHost.theRequestFor', { day });
    const later = tr('buddyHost.sendCloseFormFirstThenPressSuggest', { which }), kept = tr('buddyHost.thatSuggestionIsKept', { later });
    const reopen = () => { keep(); if (formOpen.current) Alert.alert(tr('buddyHost.anotherFormIsOpen'), kept); else setSuggestBooking(booking); };
    if (found === undefined) { Alert.alert(tr('buddyHost.noReplyYet'), tr('buddyHost.yourSuggestionMayMayNotHaveBeen')); return; }
    if (typeof found === 'string') {
      unsure.current.delete(id);
      setRequests((prev) => prev.filter((r) => r.id !== id));
      Alert.alert(tr('buddyHost.suggestionSent'), tr('buddyHost.theTravellerHasBeenNotifiedProposed'));
      return;
    }
    if (found) {
      if (here.current && formOpen.current) { Alert.alert(tr('buddyHost.notKnownYet'), tr('buddyHost.portavaDidNotAnswerHasSuggestionYours', { later })); return; }
      Alert.alert(tr('buddyHost.notKnownYet'), tr('buddyHost.portavaDidNotAnswerHasSuggestionYours2'), [
        { text: tr('common.notNow'), style: 'cancel' },
        { text: tr('buddyHost.openBooking'), onPress: () => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id } }) },
        ...(here.current ? [{ text: tr('buddyHost.sendAnother'), onPress: reopen }] : []),
      ]);
      return;
    }
    keep();
    if (here.current && formOpen.current) { Alert.alert(tr('buddyHost.suggestionNotSent'), tr('buddyHost.portavaDoesNotHave', { kept })); return; }
    Alert.alert(tr('buddyHost.suggestionNotSent'), tr('buddyHost.portavaDoesNotHaveSuggestionCanSend'), here.current ? [{ text: tr('common.notNow'), style: 'cancel' }, { text: tr('buddyHost.sendItAgain'), onPress: reopen }] : undefined); // the page with the form can be gone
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
        if (res.error === 'invalid_location') { unsent.current.set(id, payload); setSuggestBooking(booking); Alert.alert(tr('buddyHost.chooseAPublicPlace'), tr('buddyHost.nothingSentPublicPlace')); return; } Alert.alert(tr('common.error'), bookingErrorCopy(res.error, tr('buddyHost.couldNotSendSuggestion')));
        return;
      }
      unsent.current.delete(id);
      setRequests((prev) => prev.filter((r) => r.id !== id));
      Alert.alert(tr('buddyHost.suggestionSent'), tr('buddyHost.theTravellerHasBeenNotifiedProposed'));
    } finally {
      actingLockRef.current = false;
      setActing(null);
    }
  }, [suggestBooking, requests, dropClosed, findSuggestion]);

  return (
    <View style={s.wrap}>
      <View style={[s.header, { paddingTop: insets.top + space.md }]}><FrontStatusBar style="light" />
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.back()} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
          <ArrowLeft size={20} color={color.onInk} />
        </Pressable>
        <Text style={s.headerTitle}>{tr('buddyHost.bookingRequests2')}</Text>
        {requests.length > 0 && (
          <View style={s.countBadge}>
            <Text style={s.countText}>{requests.length}</Text>
          </View>
        )}
      </View>
      <StaleNote show={stale} onRetry={() => { void load(true); }} />

      {loading ? (
        <TravelLoadingState label={tr('buddyHost.loadingRequests')} />
      ) : error ? (
        <TravelErrorState title={tr('buddyHost.couldntLoadRequests')} sub={error} onRetry={() => load()} />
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
              title={tr('buddyHost.noPendingRequests')}
              sub={tr('buddyHost.newBookingRequestsFromTravellersWill')}
            />
          }
          showsVerticalScrollIndicator={false}
        />
      )}

      <DeclineSheet
        visible={declineId != null}
        onClose={() => setDeclineId(null)}
        onConfirm={handleDecline}
      />
      {suggestBooking && (
        <SuggestSheet
          booking={suggestBooking}
          typed={unsent.current.get(suggestBooking.id)}
          onClose={() => setSuggestBooking(null)}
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
  trustScore: { ...t.small, color: color.mute, flexShrink: 1 },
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
  title: { ...t.heading, color: color.ink, flexShrink: 1 },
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

const WAITING_IF_LISTED = tr('buddyHost.portavaDidNotAnswerSoAnswerMay');

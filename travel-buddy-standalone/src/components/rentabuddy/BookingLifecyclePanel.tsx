/**
 * BookingLifecyclePanel — the controls that move a booking through its life.
 *
 * Testing mode (lane tm-rab, WP-01; PLAT-F43, PLAT-F45). The server routes all
 * existed, but nothing in the app called them, so a booking could never be
 * started, completed or confirmed from the app, check-ins had no button, and a
 * buddy's "suggest another time" could be sent but never seen or answered.
 *
 * Which controls appear is `lifecycleActions` (services/rentABuddyLifecycle.ts),
 * mirroring the server's guards. Every control posts to a route that re-checks
 * party and status; the panel never changes local status optimistically — it
 * asks the screen to reload (`onChanged`) after the server says yes.
 *
 * A gate refusal (the master switch, for these routes) renders as its own
 * state (RabGateRefusalState), not an error Alert. A failed read of the
 * suggestions is an error with a retry, never "no suggestions".
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, TextInput, Pressable, StyleSheet, Alert, Modal, ActivityIndicator } from 'react-native';
import { Play, CheckCircle, MapPin, ThumbsUp, Clock, Calendar, UserX, MessageSquare } from 'lucide-react-native';
import { color, space, radius, type as t, layout } from '../../theme/tokens.ts';
import {
  startBooking,
  completeBooking,
  travelerConfirmComplete,
  submitCheckIn,
  suggestChanges,
  getBookingChangeRequests,
  respondToChangeRequest,
  reportNoShow,
  reportBooking,
  bookingErrorCopy,
  type BuddyBooking,
  type BookingChangeRequest,
  type CheckInStatus,
} from '../../services/rentABuddy.ts';
import { changeNotice, noReply } from '../../services/rentABuddyBookingErrors.ts';
import { describeGateRefusal, type GateRefusal } from '../../services/rentABuddyGates.ts';
import { bookingTimeCame, lifecycleActions, describeChangeRequest, type BookingParty } from '../../services/rentABuddyLifecycle.ts';
import { RabGateRefusalState } from './RabGateRefusalState.tsx';
import { GlobalCalendarPicker } from '../selectors/GlobalCalendarPicker.tsx';
import { GlobalTimePicker } from '../selectors/GlobalTimePicker.tsx';
import { KeyboardSafeScrollView } from '../ui/KeyboardSafeView.tsx'; import { formatStoredClock, formatStoredDay, tr } from '../../i18n/index.ts'; import { localTodayKey } from '../../utils/localDate.ts';

type Failure = { ok: false; error: string; gate?: string; transportFailed?: boolean; httpStatus?: number };

function SuggestTimeModal({ visible, onClose, onSend }: {
  visible: boolean;
  onClose: () => void;
  onSend: (p: { proposedDate?: string; proposedTime?: string }) => void;
}) {
  'use no memo'; const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [showDate, setShowDate] = useState(false);
  const [showTime, setShowTime] = useState(false);
  const today = localTodayKey();
  const ready = date.length > 0 || time.length > 0;
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={m.overlay}>
        <View style={m.sheet}>
          <Text style={m.title}>{tr('buddyBooking.suggestAnotherTime')}</Text>
          <Text style={m.sub}>{tr('buddyBooking.theOtherSideSeesSuggestionBookingCan')}</Text>
          <Pressable style={m.field} onPress={() => setShowDate(true)} testID="suggest-date">
            <Calendar size={14} color={date ? color.ink : color.mute} />
            <Text style={{ color: date ? color.ink : color.mute, flexShrink: 1 }}>{formatStoredDay(date) || tr('buddyBooking.newDateOptional')}</Text>
          </Pressable>
          <Pressable style={m.field} onPress={() => setShowTime(true)} testID="suggest-time">
            <Clock size={14} color={time ? color.ink : color.mute} />
            <Text style={{ color: time ? color.ink : color.mute, flexShrink: 1 }}>{formatStoredClock(time) || tr('buddyBooking.newStartTimeOptional')}</Text>
          </Pressable>
          <GlobalCalendarPicker
            visible={showDate}
            mode="single"
            value={date || null}
            minDate={today}
            title={tr('buddyBooking.suggestedDate')}
            onConfirm={(v) => { setDate(v ?? ''); setShowDate(false); }}
            onCancel={() => setShowDate(false)}
          />
          <GlobalTimePicker
            visible={showTime}
            value={time || null}
            title={tr('buddyBooking.suggestedStartTime')}
            onChange={(v) => setTime(v ?? '')}
            onClose={() => setShowTime(false)}
          />
          <View style={m.actions}>
            <Pressable style={m.cancel} onPress={onClose}><Text style={m.cancelText}>{tr('buddyBooking.neverMind')}</Text></Pressable>
            <Pressable
              style={[m.send, !ready && { opacity: 0.4 }]}
              disabled={!ready}
              onPress={() => onSend({ ...(date ? { proposedDate: date } : {}), ...(time ? { proposedTime: time } : {}) })}
              testID="suggest-send"
            >
              <Text style={m.sendText}>{tr('buddyBooking.sendSuggestion')}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

/** Each side's own words on a reported no-show. They go to the support team, never to the other side. */
function NoShowAccountModal({ visible, busy, onClose, onSend }: {
  visible: boolean; busy: boolean; onClose: () => void; onSend: (account: string) => void;
}) {
  const [account, setAccount] = useState('');
  const ready = account.trim().length > 0 && !busy;
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardSafeScrollView>
        <View style={m.overlay}>
          <View style={m.sheet}>
            <Text style={m.title}>{tr('telegraph.whatHappened')}</Text>
            <Text style={m.sub}>{tr('buddyBooking.supportReadsOtherSideDoesNot')}</Text>
            <TextInput
              style={[m.field, m.account]} value={account} onChangeText={setAccount} multiline maxLength={1000}
              placeholder={tr('buddyBooking.whereWereYouWhenHowReach')} placeholderTextColor={color.mute}
              accessibilityLabel={tr('buddyBooking.whatHappened')} testID="no-show-account"
            />
            <View style={m.actions}>
              <Pressable style={m.cancel} onPress={onClose} accessibilityRole="button"><Text style={m.cancelText}>{tr('buddyBooking.neverMind')}</Text></Pressable>
              <Pressable
                style={[m.send, !ready && { opacity: 0.4 }]} disabled={!ready} accessibilityRole="button"
                onPress={() => onSend(account.trim())} testID="no-show-account-send"
              >
                <Text style={m.sendText}>{busy ? tr('common.sending') : tr('common.send')}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

export function BookingLifecyclePanel({
  booking,
  party,
  onChanged,
  onOpenDispute,
}: {
  booking: BuddyBooking;
  party: BookingParty | null;
  /** Reload the booking: after the server accepted a transition, or when no answer came and it may have. */
  onChanged: () => void;
  /** Open the screen's dispute sheet (traveller, awaiting confirmation). */
  onOpenDispute?: () => void;
}) {
  const actions = lifecycleActions(booking.status, party);
  const [busy, setBusy] = useState<string | null>(null);
  const lock = useRef(false);
  const [gate, setGate] = useState<GateRefusal | null>(null);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);

  const [changes, setChanges] = useState<BookingChangeRequest[] | null>(null);
  const [changesLoading, setChangesLoading] = useState(false);
  const [changesError, setChangesError] = useState<string | null>(null);
  const [unsure, setUnsure] = useState(false); // a suggestion got no answer: a second one would be a second suggestion
  const showChanges = actions.suggestChange || actions.respondToChange;

  const loadChanges = useCallback(async () => {
    if (!showChanges) return;
    setChangesLoading(true);
    setChangesError(null);
    const res = await getBookingChangeRequests(booking.id);
    setChangesLoading(false);
    if (res.ok) { setChanges(res.data.changeRequests); setUnsure(false); return; }
    const g = describeGateRefusal(res.error, res.gate);
    if (g) { setGate(g); setChanges(null); return; }
    setChangesError(bookingErrorCopy(res.error, tr('buddyBooking.couldntLoadSuggestionsBooking')));
  }, [booking.id, showChanges]);

  useEffect(() => { void loadChanges(); }, [loadChanges]);

  /** One control at a time; a refusal by a gate becomes the gate state, anything else an Alert. */
  const run = useCallback(async (
    key: string,
    call: () => Promise<{ ok: true } | Failure | { ok: boolean }>,
    success: { title: string; body: string },
    fallback: string,
  ) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(key);
    try {
      const res = await call() as { ok: true } | Failure;
      if (res.ok) {
        setGate(null);
        Alert.alert(success.title, success.body);
        onChanged();
        void loadChanges();
        return;
      }
      const g = describeGateRefusal(res.error, res.gate);
      if (g) { setGate(g); return; }
      Alert.alert(...changeNotice(res, tr('buddyBooking.thatDidntGoThrough'), fallback));
      if (noReply(res)) { if (key === 'suggest') setUnsure(true); onChanged(); void loadChanges(); } // read what the server holds; never sent again by itself
    } finally {
      lock.current = false;
      setBusy(null);
    }
  }, [onChanged, loadChanges]);

  const checkIn = (type: CheckInStatus, label: string) => run(
    `checkin-${type}`,
    () => submitCheckIn(booking.id, type, booking.city),
    { title: tr('buddyBooking.checkInRecorded'), body: tr('buddyBooking.savedBookingsSafetyLog', { label }) },
    tr('buddyBooking.couldNotRecordCheck'),
  );

  const pending = (changes ?? []).filter((c) => c.status === 'pending');

  const awaitingTraveler = booking.status === 'completed_pending_traveler_confirmation' && party === 'buddy';
  const noShowReported = booking.status === 'no_show_pending' && party !== null;
  const canReportNoShow = actions.reportNoShow && bookingTimeCame(booking);
  const didNotCome = party === 'traveler' ? tr('buddyBooking.didYourBuddyNotCome') : tr('buddyBooking.didTheTravellerNotCome');
  const anything = noShowReported || actions.start || actions.complete || actions.confirmCompletion || actions.checkIn || showChanges || awaitingTraveler;
  if (!anything && !gate) return null;

  return (
    <View style={p.wrap} testID="booking-lifecycle-panel">
      <Text style={p.heading}>{tr('buddyBooking.session')}</Text>

      {gate ? <RabGateRefusalState refusal={gate} compact onRetry={() => { setGate(null); onChanged(); void loadChanges(); }} testID="lifecycle-gate" /> : null}

      {actions.start ? (
        <Pressable
          style={({ pressed }) => [p.btn, p.primary, pressed && { opacity: layout.pressedOpacity }]}
          disabled={busy !== null}
          testID="lifecycle-start"
          onPress={() => Alert.alert(
            tr('buddyBooking.startTheSession'),
            tr('buddyBooking.startOnlyOnceTravellerHaveMetPublic'),
            [
              { text: tr('buddyBooking.notYet'), style: 'cancel' },
              {
                text: tr('buddyBooking.startSession'),
                onPress: () => run('start', () => startBooking(booking.id),
                  { title: tr('buddyBooking.sessionStarted'), body: tr('buddyBooking.theTravellerCanSeeSessionLive') },
                  tr('buddyBooking.couldNotStartSession')),
              },
            ],
          )}
        >
          {busy === 'start' ? <ActivityIndicator color={color.onInk} /> : <Play size={16} color={color.onInk} />}
          <Text style={p.primaryText}>{tr('buddyBooking.startSession')}</Text>
        </Pressable>
      ) : null}

      {actions.complete ? (
        <Pressable
          style={({ pressed }) => [p.btn, p.primary, pressed && { opacity: layout.pressedOpacity }]}
          disabled={busy !== null}
          testID="lifecycle-complete"
          onPress={() => Alert.alert(
            tr('buddyBooking.markTheSessionComplete'),
            party === 'buddy'
              ? tr('buddyBooking.theTravellerThenConfirmsWentAheadThey')
              : tr('buddyBooking.thisEndsSessionMarksCompleteSettleAny'),
            [
              { text: tr('buddyBooking.keepGoing'), style: 'cancel' },
              {
                text: tr('buddyBooking.complete'),
                onPress: () => run('complete', () => completeBooking(booking.id),
                  party === 'buddy'
                    ? { title: tr('buddyBooking.markedComplete'), body: tr('buddyBooking.waitingTravellerConfirm') }
                    : { title: tr('buddyBooking.sessionComplete'), body: tr('buddyBooking.thanksCanLeaveReviewNow') },
                  tr('buddyBooking.couldNotCompleteSession')),
              },
            ],
          )}
        >
          {busy === 'complete' ? <ActivityIndicator color={color.onInk} /> : <CheckCircle size={16} color={color.onInk} />}
          <Text style={p.primaryText}>{tr('buddyBooking.completeSession')}</Text>
        </Pressable>
      ) : null}

      {awaitingTraveler ? (
        <Text style={p.note} testID="lifecycle-awaiting-traveler">{tr('buddyBooking.youMarkedSessionCompleteWaitingTraveller')}</Text>
      ) : null}

      {actions.confirmCompletion ? (
        <View style={p.confirmBox} testID="lifecycle-confirm-box">
          <Text style={p.note}>{tr('buddyBooking.yourBuddyMarkedSessionCompleteConfirm')}</Text>
          <View style={p.row}>
            <Pressable
              style={({ pressed }) => [p.btn, p.primary, { flex: 1 }, pressed && { opacity: layout.pressedOpacity }]}
              disabled={busy !== null}
              testID="lifecycle-confirm"
              onPress={() => run('confirm', () => travelerConfirmComplete(booking.id),
                { title: tr('buddyBooking.confirmed'), body: tr('buddyBooking.theBookingCompleteCanLeaveReviewNow') },
                tr('buddyBooking.couldNotConfirmBooking'))}
            >
              {busy === 'confirm' ? <ActivityIndicator color={color.onInk} /> : <ThumbsUp size={16} color={color.onInk} />}
              <Text style={p.primaryText}>{tr('common.confirm')}</Text>
            </Pressable>
            {onOpenDispute ? (
              <Pressable style={({ pressed }) => [p.btn, { flex: 1 }, pressed && { opacity: layout.pressedOpacity }]} onPress={onOpenDispute}>
                <Text style={p.btnText}>{tr('buddyBooking.openADispute')}</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}

      {actions.checkIn ? (
        <View style={p.row}>
          <Pressable
            style={({ pressed }) => [p.btn, { flex: 1 }, pressed && { opacity: layout.pressedOpacity }]}
            disabled={busy !== null}
            testID="lifecycle-checkin-arrival"
            onPress={() => checkIn('arrival', tr('buddyBooking.youveArrived'))}
          >
            <MapPin size={15} color={color.deep} />
            <Text style={p.btnText}>{tr('buddyBooking.iveArrived')}</Text>
          </Pressable>
          <Pressable
            style={({ pressed }) => [p.btn, { flex: 1 }, pressed && { opacity: layout.pressedOpacity }]}
            disabled={busy !== null}
            testID="lifecycle-checkin-ok"
            onPress={() => checkIn('check_ok', tr('buddyBooking.allGood'))}
          >
            <ThumbsUp size={15} color={color.deep} />
            <Text style={p.btnText}>{tr('buddyBooking.allGood')}</Text>
          </Pressable>
        </View>
      ) : null}

      {canReportNoShow ? (
        <Pressable
          style={({ pressed }) => [p.btn, pressed && { opacity: layout.pressedOpacity }]}
          disabled={busy !== null}
          accessibilityRole="button"
          testID="lifecycle-no-show"
          onPress={() => Alert.alert(
            didNotCome,
            tr('buddyBooking.reportOnlyAfterYouWaited'),
            [
              { text: tr('buddyBooking.notYet'), style: 'cancel' },
              {
                text: tr('buddyBooking.sendIssueReport'),
                style: 'destructive',
                onPress: () => run('no-show', () => reportNoShow(booking.id),
                  { title: tr('buddyBooking.noShowReportSent'), body: tr('buddyBooking.otherSideHasTwoHours') },
                  tr('buddyBooking.couldNotSendYourReport')),
              },
            ],
          )}
        >
          {busy === 'no-show' ? <ActivityIndicator color={color.signal} /> : <UserX size={15} color={color.signal} />}
          <Text style={[p.btnText, { color: color.signal }]}>{party === 'traveler' ? tr('buddyBooking.myBuddyDidNotCome') : tr('buddyBooking.theTravellerDidNotCome')}</Text>
        </Pressable>
      ) : null}

      {noShowReported ? (
        <View style={p.confirmBox} testID="lifecycle-no-show-reported">
          <Text style={p.note}>{tr('buddyBooking.noShowWasReportedBothSides')}</Text>
          <Pressable
            style={({ pressed }) => [p.btn, pressed && { opacity: layout.pressedOpacity }]}
            disabled={busy !== null} accessibilityRole="button" onPress={() => setAccountOpen(true)}
          >
            <MessageSquare size={15} color={color.deep} />
            <Text style={p.btnText}>{tr('buddyBooking.sayWhatHappened')}</Text>
          </Pressable>
        </View>
      ) : null}

      {showChanges ? (
        <View style={p.changes} testID="lifecycle-changes">
          <View style={p.changesHead}>
            <Text style={p.subheading}>{tr('buddyBooking.suggestedChanges')}</Text>
            {actions.suggestChange ? (
              <Pressable onPress={() => setSuggestOpen(true)} disabled={unsure} accessibilityState={{ disabled: unsure }} testID="lifecycle-suggest" hitSlop={8}>
                <Text style={p.link}>{tr('buddyBooking.suggestAnotherTime')}</Text>
              </Pressable>
            ) : null}
          </View>
          {changesLoading ? <ActivityIndicator color={color.deep} /> : null}
          {changesError ? (
            <View style={p.row} testID="lifecycle-changes-error">
              <Text style={[p.note, { flex: 1 }]}>{changesError}</Text>
              <Pressable onPress={() => void loadChanges()} hitSlop={8}><Text style={p.link}>{tr('common.tryAgain')}</Text></Pressable>
            </View>
          ) : null}
          {!changesLoading && !changesError && changes !== null && pending.length === 0 ? (
            <Text style={p.note} testID="lifecycle-changes-empty">{tr('buddyBooking.noPendingSuggestionsBooking')}</Text>
          ) : null}
          {pending.map((cr) => (
            <View key={cr.id} style={p.changeRow} testID={`change-${cr.id}`}>
              <Text style={p.changeText}>{describeChangeRequest(cr)}</Text>
              {cr.reason ? <Text style={p.note}>“{cr.reason}”</Text> : null}
              {cr.requestedByMe ? (
                <Text style={p.note}>{tr('buddyBooking.youSuggestedWaitingOtherSide')}</Text>
              ) : actions.respondToChange ? (
                <View style={p.row}>
                  <Pressable
                    style={({ pressed }) => [p.btn, p.primary, { flex: 1 }, pressed && { opacity: layout.pressedOpacity }]}
                    disabled={busy !== null}
                    testID={`change-accept-${cr.id}`}
                    onPress={() => run(`accept-${cr.id}`, () => respondToChangeRequest(booking.id, cr.id, 'accept'),
                      { title: tr('buddyBooking.changeAccepted'), body: tr('buddyBooking.theBookingHasBeenUpdated') },
                      tr('buddyBooking.couldNotAcceptChange'))}
                  >
                    <Text style={p.primaryText}>{tr('common.accept')}</Text>
                  </Pressable>
                  <Pressable
                    style={({ pressed }) => [p.btn, { flex: 1 }, pressed && { opacity: layout.pressedOpacity }]}
                    disabled={busy !== null}
                    testID={`change-decline-${cr.id}`}
                    onPress={() => run(`decline-${cr.id}`, () => respondToChangeRequest(booking.id, cr.id, 'decline'),
                      { title: tr('buddyBooking.changeDeclined'), body: tr('buddyBooking.theBookingStays') },
                      tr('buddyBooking.couldNotDeclineChange'))}
                  >
                    <Text style={p.btnText}>{tr('common.decline')}</Text>
                  </Pressable>
                </View>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}

      <NoShowAccountModal
        visible={accountOpen}
        busy={busy === 'account'}
        onClose={() => setAccountOpen(false)}
        onSend={(account) => {
          void run('account', async () => {
            // Not reason 'no_show': that one accuses the other side, and this may be the accused one's answer.
            const res = await reportBooking(booking.id, { reason: 'no_show_account', details: account });
            if (res.ok) setAccountOpen(false); // what was written stays until it has arrived
            return res;
          }, { title: tr('telegraph.sent'), body: tr('buddyBooking.supportReadsItWithReport') }, tr('buddyBooking.couldNotSendWhatYouWrote'));
        }}
      />

      <SuggestTimeModal
        visible={suggestOpen}
        onClose={() => setSuggestOpen(false)}
        onSend={(payload) => {
          setSuggestOpen(false);
          void run('suggest', () => suggestChanges(booking.id, payload),
            { title: tr('buddyBooking.suggestionSent'), body: tr('buddyBooking.theOtherSideHasBeenNotifiedCan') },
            tr('buddyBooking.couldNotSendSuggestion'));
        }}
      />
    </View>
  );
}

const p = StyleSheet.create({
  wrap: { paddingHorizontal: space.lg, marginTop: space.lg, gap: space.sm },
  heading: { ...t.bodyStrong, color: color.ink, fontSize: 16 },
  subheading: { ...t.bodyStrong, color: color.ink },
  row: { flexDirection: 'row', gap: space.sm, alignItems: 'center' },
  btn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.xs,
    borderWidth: 1, borderColor: color.haze, borderRadius: radius.md,
    paddingVertical: space.sm, paddingHorizontal: space.md, backgroundColor: color.paperRaised,
  },
  primary: { backgroundColor: color.ink, borderColor: color.ink },
  primaryText: { ...t.bodyStrong, color: color.onInk, flexShrink: 1 },
  btnText: { ...t.bodyStrong, color: color.ink, flexShrink: 1 },
  note: { ...t.small, color: color.mute, lineHeight: 18 },
  link: { ...t.small, color: color.signal, fontWeight: '700' },
  confirmBox: { gap: space.sm, padding: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  changes: { gap: space.sm, marginTop: space.sm },
  changesHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  changeRow: { gap: space.xs, padding: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  changeText: { ...t.body, color: color.ink },
});

const m = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  account: { ...t.body, color: color.ink, minHeight: 110, textAlignVertical: 'top' },
  sheet: { backgroundColor: color.paper, padding: space.lg, gap: space.md, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg },
  title: { ...t.title, color: color.ink },
  sub: { ...t.small, color: color.mute },
  field: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, padding: space.md },
  actions: { flexDirection: 'row', gap: space.sm, marginTop: space.sm },
  cancel: { flex: 1, alignItems: 'center', padding: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze },
  cancelText: { ...t.bodyStrong, color: color.ink },
  send: { flex: 1, alignItems: 'center', padding: space.md, borderRadius: radius.md, backgroundColor: color.ink },
  sendText: { ...t.bodyStrong, color: color.onInk },
});

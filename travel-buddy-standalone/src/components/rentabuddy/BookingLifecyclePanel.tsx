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
import { View, Text, Pressable, StyleSheet, Alert, ActivityIndicator, useWindowDimensions } from 'react-native'; import { Modal, DraftInput, DraftDismiss } from '../ui/Modal.tsx';
import { Play, CheckCircle, MapPin, ThumbsUp, Clock, Calendar, UserX, MessageSquare, type LucideIcon } from 'lucide-react-native';
import { color } from '../../theme/tokens.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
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
import { changeIsOver, changeNotice, changeRefusedCopy, noReply } from '../../services/rentABuddyBookingErrors.ts';
import { describeGateRefusal, type GateRefusal } from '../../services/rentABuddyGates.ts';
import { bookingTimeCame, lifecycleActions, describeChangeRequest, type BookingParty } from '../../services/rentABuddyLifecycle.ts';
import { RabGateRefusalState } from './RabGateRefusalState.tsx';
import { GlobalCalendarPicker } from '../selectors/GlobalCalendarPicker.tsx';
import { GlobalTimePicker } from '../selectors/GlobalTimePicker.tsx';
import { KeyboardSafeScrollView } from '../ui/KeyboardSafeView.tsx';
import { SheetButton, SheetEnd, SheetHandle, SheetHeader, sheetLook } from '../ui/SheetParts.tsx';
import { SettingsButton, fieldBox } from '../settings/SettingsUI.tsx';
import { PAD, Section, Words } from './BookingKit.tsx';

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
  const today = new Date().toISOString().slice(0, 10);
  const ready = date.length > 0 || time.length > 0;
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={sheetLook.scrimAround}>
        <View style={sheetLook.page}>
          <SheetHandle />
          <SheetHeader title="Suggest another time" />
          <View style={m.body}>
          <Words>The other side sees your suggestion on this booking and can accept or decline it. Nothing changes until they accept.</Words>
          <View style={m.pair}>
            <Pressable accessibilityRole="button" style={({ pressed }) => [m.pick, pressed && p.pressed]} onPress={() => setShowDate(true)} testID="suggest-date">
              <Calendar size={22} strokeWidth={2.3} color={brand.ink} />
              <Text style={[m.pickText, !date && m.pickOpen]}>{date || 'New date (optional)'}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={({ pressed }) => [m.pick, pressed && p.pressed]} onPress={() => setShowTime(true)} testID="suggest-time">
              <Clock size={22} strokeWidth={2.3} color={brand.ink} />
              <Text style={[m.pickText, !time && m.pickOpen]}>{time || 'New start time (optional)'}</Text>
            </Pressable>
          </View>
          <GlobalCalendarPicker
            visible={showDate}
            mode="single"
            value={date || null}
            minDate={today}
            title="Suggested date"
            onConfirm={(v) => { setDate(v ?? ''); setShowDate(false); }}
            onCancel={() => setShowDate(false)}
          />
          <GlobalTimePicker
            visible={showTime}
            value={time || null}
            title="Suggested start time"
            onChange={(v) => setTime(v ?? '')}
            onClose={() => setShowTime(false)}
          />
          <View style={m.actions}>
            <SheetButton label="Send suggestion" disabled={!ready} testID="suggest-send"
              onPress={() => onSend({ ...(date ? { proposedDate: date } : {}), ...(time ? { proposedTime: time } : {}) })} />
            <SheetButton tone="quiet" label="Never mind" onPress={onClose} />
          </View>
          </View>
          <SheetEnd />
        </View>
      </View>
    </Modal>
  );
}

/** Each side's own words on a reported no-show. They go to the support team, never to the other side. */
function NoShowAccountModal({ visible, busy, sent, onClose, onSend }: {
  visible: boolean; busy: boolean; /** How many have arrived. What has arrived is not there for the next one. */ sent: number; onClose: () => void; onSend: (account: string) => void;
}) {
  const [account, setAccount] = useState('');
  const ready = account.trim().length > 0 && !busy;
  useEffect(() => setAccount(''), [sent]);
  const close = () => { if (!busy) setAccount(''); onClose(); }; // on its way it is not dropped: it is there again if it did not arrive
  return (
    <Modal visible={visible} dirty={busy ? false : undefined} transparent animationType="slide" onRequestClose={close}>
      <KeyboardSafeScrollView>
        <View style={sheetLook.scrimAround}>
          <View style={sheetLook.page}>
            <SheetHandle />
            <SheetHeader title="What happened?" />
            <View style={m.body}>
              <Words>Our support team reads this together with the report. The other side does not see it.</Words>
              <DraftInput saved="" editable={!busy}
                style={[fieldBox, m.account]} value={account} onChangeText={setAccount} multiline maxLength={1000}
                placeholder="Where were you, when, and how did you try to reach each other?" placeholderTextColor={color.mute}
                accessibilityLabel="What happened" testID="no-show-account"
              />
              <View style={m.actions}>
                <SheetButton label={busy ? 'Sending…' : 'Send'} disabled={!ready} onPress={() => onSend(account.trim())} testID="no-show-account-send" />
                <DraftDismiss style={({ pressed }) => [m.never, pressed && p.pressed]} onPress={close} accessibilityRole="button"><Text style={m.neverText}>Never mind</Text></DraftDismiss>
              </View>
            </View>
            <SheetEnd />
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
  const [accountOpen, setAccountOpen] = useState(false); const [accountsSent, setAccountsSent] = useState(0);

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
    setChangesError(bookingErrorCopy(res.error, "Couldn't load suggestions for this booking."));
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
      const aboutChange = /^(accept|decline)-|^suggest$/.test(key);
      Alert.alert(...changeNotice(res, "That didn't go through", aboutChange ? changeRefusedCopy(res.error, fallback) : fallback));
      if (noReply(res) || (aboutChange && changeIsOver(res.error))) { if (key === 'suggest' && noReply(res)) setUnsure(true); onChanged(); void loadChanges(); } // read what the server holds; never sent again by itself
    } finally {
      lock.current = false;
      setBusy(null);
    }
  }, [onChanged, loadChanges]);

  const checkIn = (type: CheckInStatus, label: string) => run(
    `checkin-${type}`,
    () => submitCheckIn(booking.id, type, booking.city),
    { title: 'Check-in recorded', body: `${label}. Saved to this booking's safety log.` },
    'Could not record your check-in.',
  );

  const pending = (changes ?? []).filter((c) => c.status === 'pending');

  const awaitingTraveler = booking.status === 'completed_pending_traveler_confirmation' && party === 'buddy';
  const noShowReported = booking.status === 'no_show_pending' && party !== null;
  const canReportNoShow = actions.reportNoShow && bookingTimeCame(booking);
  const theirName = party === 'traveler' ? 'your Buddy' : 'the traveler';
  const anything = noShowReported || actions.start || actions.complete || actions.confirmCompletion || actions.checkIn || showChanges || awaitingTraveler;
  if (!anything && !gate) return null;

  return (
    <Section title="Session" testID="booking-lifecycle-panel">

      {gate ? <RabGateRefusalState refusal={gate} compact onRetry={() => { setGate(null); onChanged(); void loadChanges(); }} testID="lifecycle-gate" /> : null}

      {actions.start ? (
        <SettingsButton tone="main" icon={Play} label="Start session" busy={busy === 'start'}
          disabled={busy !== null}
          testID="lifecycle-start"
          onPress={() => Alert.alert(
            'Start the session?',
            'Start only once you and the traveler have met at the public meetup point.',
            [
              { text: 'Not yet', style: 'cancel' },
              {
                text: 'Start session',
                onPress: () => run('start', () => startBooking(booking.id),
                  { title: 'Session started', body: 'The traveler can see the session is live.' },
                  'Could not start the session.'),
              },
            ],
          )}
        />
      ) : null}

      {actions.complete ? (
        <SettingsButton tone={party === 'buddy' ? 'main' : 'quiet'} icon={CheckCircle} label="Complete session" busy={busy === 'complete'}
          disabled={busy !== null}
          testID="lifecycle-complete"
          onPress={() => Alert.alert(
            'Mark the session complete?',
            party === 'buddy'
              ? 'The traveler then confirms it went ahead (they have 24 hours to confirm or raise a problem).'
              : 'This ends the session and marks it complete. Settle any cash balance with your Buddy first.',
            [
              { text: 'Keep going', style: 'cancel' },
              {
                text: 'Complete',
                onPress: () => run('complete', () => completeBooking(booking.id),
                  party === 'buddy'
                    ? { title: 'Marked complete', body: 'Waiting for the traveler to confirm.' }
                    : { title: 'Session complete', body: `Thanks. ${REVIEW_IS_HERE}` },
                  'Could not complete the session.'),
              },
            ],
          )}
        />
      ) : null}

      {awaitingTraveler ? (
        <Text style={p.said} testID="lifecycle-awaiting-traveler">You marked this session complete. Waiting for the traveler to confirm.</Text>
      ) : null}

      {actions.confirmCompletion ? (
        <View style={p.stack} testID="lifecycle-confirm-box">
          <Text style={p.said}>Your Buddy marked this session complete. Confirm it went ahead or, if something was wrong, open a dispute instead.</Text>
          <SettingsButton tone="main" icon={ThumbsUp} label="Confirm" busy={busy === 'confirm'}
            disabled={busy !== null}
            testID="lifecycle-confirm"
            onPress={() => run('confirm', () => travelerConfirmComplete(booking.id),
              { title: 'Confirmed', body: `The booking is complete. ${REVIEW_IS_HERE}` },
              'Could not confirm the booking.')}
          />
          {onOpenDispute ? <SettingsButton tone="quiet" label="Open a dispute" onPress={onOpenDispute} /> : null}
        </View>
      ) : null}

      {actions.checkIn ? (
        <View style={p.tiles}>
          <Tile icon={MapPin} label="I've arrived" disabled={busy !== null} testID="lifecycle-checkin-arrival" onPress={() => checkIn('arrival', "You've arrived")} />
          <Tile icon={ThumbsUp} label="All good" disabled={busy !== null} testID="lifecycle-checkin-ok" onPress={() => checkIn('check_ok', 'All good')} />
        </View>
      ) : null}

      {canReportNoShow ? (
        <SettingsButton tone="danger" icon={UserX} label={party === 'traveler' ? 'My Buddy did not come' : 'The traveler did not come'} busy={busy === 'no-show'}
          disabled={busy !== null}
          testID="lifecycle-no-show"
          onPress={() => Alert.alert(
            `Did ${theirName} not come?`,
            'Report it only after you waited at the agreed place. The other side then has two hours to say what happened. After that it becomes a dispute.',
            [
              { text: 'Not yet', style: 'cancel' },
              {
                text: 'Report',
                style: 'destructive',
                onPress: () => run('no-show', () => reportNoShow(booking.id),
                  { title: 'Report sent', body: 'The other side has two hours to say what happened. You can add your own account on this page.' },
                  'Could not send your report.'),
              },
            ],
          )}
        />
      ) : null}

      {noShowReported ? (
        <View style={p.stack} testID="lifecycle-no-show-reported">
          <Text style={p.said}>A no-show was reported for this booking. Both sides have two hours to say what happened. After that it becomes a dispute, and our support team decides.</Text>
          <SettingsButton tone="main" icon={MessageSquare} label="Say what happened" disabled={busy !== null} onPress={() => setAccountOpen(true)} />
        </View>
      ) : null}

      {showChanges ? (
        <View style={p.changes} testID="lifecycle-changes">
          <View style={p.changesHead}>
            <Text accessibilityRole="header" style={p.subheading}>Suggested changes</Text>
            {actions.suggestChange ? (
              <Pressable accessibilityRole="button" onPress={() => setSuggestOpen(true)} disabled={unsure} accessibilityState={{ disabled: unsure }} testID="lifecycle-suggest"
                style={({ pressed }) => [p.suggest, unsure && { opacity: 0.45 }, pressed && p.pressed]}>
                <Text style={p.suggestText}>Suggest another time</Text>
              </Pressable>
            ) : null}
          </View>
          {changesLoading ? <ActivityIndicator color={brand.ink} style={{ alignSelf: 'flex-start' }} /> : null}
          {changesError ? (
            <View style={p.stack} testID="lifecycle-changes-error">
              <Words>{changesError}</Words>
              <SettingsButton small tone="ink" label="Try again" onPress={() => void loadChanges()} />
            </View>
          ) : null}
          {!changesLoading && !changesError && changes !== null && pending.length === 0 ? (
            <Text style={p.none} testID="lifecycle-changes-empty">No pending suggestions on this booking.</Text>
          ) : null}
          {pending.map((cr) => (
            <View key={cr.id} style={p.change} testID={`change-${cr.id}`}>
              <Text style={p.changeText}>{describeChangeRequest(cr)}</Text>
              {cr.reason ? <Words>“{cr.reason}”</Words> : null}
              {cr.requestedByMe ? (
                <Words>You suggested this and are waiting for the other side.</Words>
              ) : actions.respondToChange ? (
                <View style={p.answers}>
                  <SettingsButton tone="ink" label="Accept" disabled={busy !== null} busy={busy === `accept-${cr.id}`} style={p.answer}
                    testID={`change-accept-${cr.id}`}
                    onPress={() => run(`accept-${cr.id}`, () => respondToChangeRequest(booking.id, cr.id, 'accept'),
                      { title: 'Change accepted', body: 'The booking has been updated.' },
                      'Could not accept the change.')}
                  />
                  <SettingsButton tone="paper" label="Decline" disabled={busy !== null} busy={busy === `decline-${cr.id}`} style={p.answer}
                    testID={`change-decline-${cr.id}`}
                    onPress={() => run(`decline-${cr.id}`, () => respondToChangeRequest(booking.id, cr.id, 'decline'),
                      { title: 'Change declined', body: 'The booking stays as it was.' },
                      'Could not decline the change.')}
                  />
                </View>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}

      <NoShowAccountModal
        visible={accountOpen}
        busy={busy === 'account'} sent={accountsSent}
        onClose={() => setAccountOpen(false)}
        onSend={(account) => {
          void run('account', async () => {
            // Not reason 'no_show': that one accuses the other side, and this may be the accused one's answer.
            const res = await reportBooking(booking.id, { reason: 'no_show_account', details: account });
            if (res.ok) { setAccountOpen(false); setAccountsSent((n) => n + 1); } // what was written stays until it has arrived
            return res;
          }, { title: 'Sent', body: 'Our support team reads it together with the report.' }, 'Could not send what you wrote.');
        }}
      />

      <SuggestTimeModal
        visible={suggestOpen}
        onClose={() => setSuggestOpen(false)}
        onSend={(payload) => {
          setSuggestOpen(false);
          void run('suggest', () => suggestChanges(booking.id, payload),
            { title: 'Suggestion sent', body: 'The other side has been notified and can accept or decline it here.' },
            'Could not send your suggestion.');
        }}
      />
    </Section>
  );
}

/** One tap that says how it goes. */
function Tile({ icon: Icon, label, onPress, disabled, testID }: { icon: LucideIcon; label: string; onPress: () => void; disabled: boolean; testID: string }) {
  const large = useWindowDimensions().fontScale > 1.6; // then one below the other: beside each other their words break
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} testID={testID} onPress={onPress} style={({ pressed }) => [p.tile, large && { flexBasis: '100%' }, disabled && { opacity: 0.45 }, pressed && p.pressed]}>
      <Icon size={26} strokeWidth={2.3} color={brand.ink} />
      <Text style={p.tileText}>{label}</Text>
    </Pressable>
  );
}

const p = StyleSheet.create({
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  stack: { gap: 12 },
  said: { fontSize: 18, lineHeight: 26, fontWeight: '600', letterSpacing: -0.35, color: brand.ink },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  tile: { flexGrow: 1, flexBasis: 130, minHeight: 104, borderRadius: corner.tile, padding: 16, justifyContent: 'space-between', gap: 12, backgroundColor: brand.soft },
  tileText: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  changes: { gap: 12, marginTop: 14 },
  changesHead: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', columnGap: 12, rowGap: 8 },
  subheading: { ...voice.card, color: brand.ink, flexShrink: 1 },
  suggest: { minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 18, paddingVertical: 8, backgroundColor: brand.soft },
  suggestText: { ...voice.button, fontSize: 15, color: brand.ink },
  none: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: '#5E5E65' },
  change: { gap: 10, borderRadius: corner.card, padding: PAD, backgroundColor: brand.tint },
  changeText: { ...voice.card, color: brand.ink },
  answers: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 4 },
  answer: { flexGrow: 1, flexBasis: 120 },
});

const m = StyleSheet.create({
  body: { paddingHorizontal: PAD, gap: 16 },
  pair: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  pick: { flexGrow: 1, flexBasis: 140, minHeight: 104, borderRadius: corner.tile, padding: 16, justifyContent: 'space-between', gap: 12, backgroundColor: brand.soft },
  pickText: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  pickOpen: { color: brand.strong },
  account: { minHeight: 130, textAlignVertical: 'top' },
  actions: { gap: 10, marginTop: 6 },
  never: { minHeight: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24, paddingVertical: 12, backgroundColor: brand.soft },
  neverText: { ...voice.button, color: brand.ink, textAlign: 'center' },
});

/** Whether there is a review only the server knows. The booking page asks it and shows the button (ServiceReceiptPanel). */
const REVIEW_IS_HERE = 'If this booking can be reviewed, "Leave a review" is on this page.';

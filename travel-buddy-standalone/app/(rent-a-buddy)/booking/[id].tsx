import {ProductTerms} from '../../../src/components/rentabuddy/ProductTerms'
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, Pressable, StyleSheet, Alert, Modal,
  TextInput,
} from 'react-native'; import { FormScrollView } from '../../../src/components/ui/FormScrollView.tsx';
import { router, useLocalSearchParams } from 'expo-router';
import { useReadAfterLeaving } from '../../../src/hooks/useRefreshOnReturn.ts';
import {
  MessageCircle, Clock, MapPin, Shield,
  CheckCircle, AlertTriangle, Star, Flag, ChevronDown, ChevronUp,
  X, Users, Calendar, Plus, Route, Info,
} from 'lucide-react-native';
import { KeyboardSafeScrollView } from '../../../src/components/ui/KeyboardSafeView';
import { color, space, radius, type as t, shadow, layout, avatar, dot, icon } from '../../../src/theme/tokens';
import { buddyServiceName } from '../../../src/lib/buddyServices.ts';
import { TravelLoadingState, TravelErrorState, TravelCard } from '../../../src/components/primitives';
import { ServiceReceiptPanel } from '../../../src/components/rentabuddy/ServiceReceiptPanel';
import { ApproachPanel } from '../../../src/components/rentabuddy/ApproachPanel';
import { ServicePlanPanel } from '../../../src/components/rentabuddy/ServicePlanPanel';
import { LateRescuePanel } from '../../../src/components/rentabuddy/LateRescuePanel';
import { BookingRecoveryOptions } from '../../../src/components/rentabuddy/BookingRecoveryOptions';
import { Stamp } from '../../../src/components/ui';
import { appointmentAction, getBooking, cancelBooking, getOrCreateBookingThread, addExtraTime, optInStayConnected, reportBooking, rebookBooking, getBuddyBlockedDates, openDispute, findSentBooking, isBookingUnavailable, needsAnotherPlace, bookingErrorCopy, type BuddyBooking, type BuddyBlockedRange, type DisputeReason } from '../../../src/services/rentABuddy';
import { changeNotice, noReply } from '../../../src/services/rentABuddyBookingErrors';
import { isTemporaryFailure } from '../../../src/lib/refreshFailure';
import { SentCheckNotice, useSentCheck } from '../../../src/components/rentabuddy/SentCheck';
import { StaleNote } from '../../../src/components/rentabuddy/StaleNote';
import { disputeErrorMessage } from '../../../src/lib/disputeErrorMessage';
import { openMapsNavigation } from '../../../src/lib/maps';
import { buddyCancelledPaymentText, buddyPaymentSettled } from '../../../src/lib/buddyCancelledPayment';
import { GlobalCalendarPicker } from '../../../src/components/selectors/GlobalCalendarPicker';
import { GlobalTimePicker } from '../../../src/components/selectors/GlobalTimePicker';
import { formatDisplayDate, formatISODay, fromISODate, fromHHmm, formatDisplayTime, toISODate } from '../../../src/lib/dateTime/formatters';
import { BuddyPageHeader } from '../../../src/components/rentabuddy/BuddyPageHeader';
import { usePlainBottomInset } from '../../../src/hooks/useBottomInset'; import { localTodayKey } from '../../../src/utils/localDate'; import { bookingNotesText, meetingPlaceText } from '../../../src/lib/rentBuddyPublicZones';
import { useOneAtATime } from '../../../src/hooks/useOneAtATime';
import { OfflineMeetingCard } from '../../../src/components/rentBuddy/OfflineMeetingCard';
import { updateMeetingCard, forgetMeetingCard } from '../../../src/services/rabMeetingCard';
import { SessionAgendaEditor } from '../../../src/components/rentBuddy/SessionAgendaEditor';
import { useSession } from '../../../src/context/SessionContext';
import { BookingLifecyclePanel } from '../../../src/components/rentabuddy/BookingLifecyclePanel';
import { RabGateRefusalState } from '../../../src/components/rentabuddy/RabGateRefusalState';
import { bookingParty, bookingStatusLabel } from '../../../src/services/rentABuddyLifecycle';
import { describeGateRefusal, type GateRefusal } from '../../../src/services/rentABuddyGates';
import { dayTime } from '../../../src/lib/dateTime/dayTime.ts';
import { SmallButton } from '../../../src/components/ui/SmallButton.tsx';
import { showClock, zoneWords } from '../../../src/lib/meetupTime.ts'; import { formatSpan, formatWithCode, formatUsd, isolate, tr, joinSentences } from '../../../src/i18n/index.ts'; import { dotted } from '../../../src/lib/inLine.ts';

type BookingStatus = BuddyBooking['status'];

// Labels come from rentABuddyLifecycle.bookingStatusLabel, which covers every
// status the server writes (this map had 8 of 14, so e.g.
// completed_pending_traveler_confirmation rendered as a blank badge).
const STATUS_COLORS: Partial<Record<BookingStatus, string>> = {
  pending: color.warn,
  confirmed: color.deep,
  completed_pending_traveler_confirmation: color.deep,
  requested: color.warn,
  scheduled: color.deep,
  in_progress: color.success,
  completed: color.mute,
  cancelled: color.haze,
  disputed: color.signal,
  expired: color.haze,
  no_show_pending: color.signal,
};

/**
 * Statuses for which the backend permits thread creation/retrieval.
 * Mirrors the server's THREAD_ALLOWED_STATUSES (lib/rentBuddyBookingStatus.ts).
 * Any status NOT in this list must not call getOrCreateBookingThread — the API
 * returns an error and the UI would show a confusing dead-end alert.
 */
const THREAD_ELIGIBLE_STATUSES: BookingStatus[] = [
  'confirmed',
  'scheduled',
  'in_progress',
  'completed_pending_traveler_confirmation',
  'completed',
  'no_show_pending',
  'disputed',
];

function StatusBadge({ status }: { status: BookingStatus }) {
  const col = STATUS_COLORS[status] ?? color.mute;
  return (
    <View style={[sb.pill, { borderColor: col }]}>
      <View style={[sb.dot, { backgroundColor: col }]} />
      <Text style={[sb.text, { color: col }]}>{bookingStatusLabel(status)}</Text>
    </View>
  );
}

function BuddySummaryRow({ buddyId, city, asBuddy }: { buddyId: string; city: string; asBuddy: boolean }) {
  if (asBuddy) return (
    <View style={buddy.row}>
      <View style={buddy.avatar}>
        <Text style={buddy.initial}>T</Text>
      </View>
      <View style={{ flex: 1 }}>
        <Text style={buddy.name}>{tr('buddyBooking.yourTraveller')}</Text>
        <Text style={buddy.city}>{city}</Text>
      </View>
    </View>
  );
  return (
    <Pressable
      accessibilityRole="button"
      style={buddy.row}
      onPress={() => router.push(`/(rent-a-buddy)/buddy/${buddyId}` as any)}
    >
      <View style={buddy.avatar}>
        <Text style={buddy.initial}>B</Text>
      </View>
      <View style={{ flex: 1 }}>
        <Text style={buddy.name}>{tr('buddyBooking.yourBuddy2')}</Text>
        <Text style={buddy.city}>{city}</Text>
      </View>
      <View style={buddy.ratingPill}>
        <Star size={11} color={color.warn} fill={color.warn} />
        <Text style={buddy.ratingText}>{tr('common.viewProfile')}</Text>
      </View>
    </Pressable>
  );
}

/** Nothing more happens on these: no place to agree on, no steps to follow. */
const OVER: ReadonlySet<string> = new Set(['completed', 'cancelled', 'cancelled_by_traveler', 'cancelled_by_buddy', 'declined', 'expired']);

function MeetupBlock({ city, meetingPlace, asBuddy, over, agreed }: { city: string; meetingPlace?: string; asBuddy: boolean; /** The booking has ended: nobody will agree on a place any more. */ over: boolean; /** The Buddy accepted. */ agreed: boolean }) {
  const agreedNote = meetingPlace && !agreed ? tr('buddyBooking.placeInRequest') : meetingPlace ? tr(asBuddy ? 'buddyBooking.agreedWithTraveller' : 'buddyBooking.agreedWithBuddy') : tr(asBuddy ? 'buddyBooking.agreeWithTravellerFirst' : 'buddyBooking.agreeWithBuddyFirst');
  return (
    <View style={{ paddingHorizontal: space.lg, marginTop: space.lg }}>
      <Text style={styles.sectionHeading}>{tr('buddyBooking.meetupPlan')}</Text>

      <Pressable
        style={map.place}
        disabled={!meetingPlace}
        onPress={() => { if (meetingPlace) openMapsNavigation({ name: meetingPlace, city }); }}
        accessibilityRole={meetingPlace ? 'button' : undefined}
        accessibilityHint={meetingPlace ? tr('buddyBooking.opensInYourMapsApp') : undefined}
      >
        <MapPin size={20} color={color.deep} />
        <View style={{ flex: 1 }}>
          <Text style={map.placeLabel}>{meetingPlace ? agreed ? tr('buddyBooking.agreedPublicMeetingPlace') : tr('buddyBooking.meetingPlaceInRequest') : over ? tr('buddyBooking.noMeetingPlaceWasAgreed') : tr('buddyBooking.meetingPlaceNotAgreedYet')}</Text>
          <Text style={map.placeName}>{meetingPlace == null ? city : meetingPlaceText(meetingPlace)}</Text>
          {meetingPlace || !over ? <Text style={map.placeHint}>
            {meetingPlace ? dotted(city, tr('buddyBooking.tapToOpenInMaps')) : asBuddy ? tr('buddyBooking.agreeMeetingSpotWithTraveller') : tr('buddyBooking.yourBuddyWillConfirmExactPublicMeeting')}
          </Text> : null}
        </View>
      </Pressable>

      {/* Route plan: how the day goes, so not for a booking that has ended */}
      {over ? null : <Text style={[styles.sectionHeading, { marginTop: space.lg }]}>{tr('buddyBooking.routePlan')}</Text>}
      {over ? null : [
        { step: 1, label: tr('buddyBooking.meetAtPublicZone'), note: agreedNote },
        { step: 2, label: tr('buddyBooking.reviewPlanTogether'), note: tr('buddyBooking.setBoundariesExpectations') },
        { step: 3, label: tr('buddyBooking.experienceBegins'), note: tr('buddyBooking.enjoySafetyFeaturesActive') },
        { step: 4, label: tr('buddyBooking.checkOutViaApp'), note: asBuddy ? tr('buddyHost.endTheSession') : tr('buddyBooking.rateBuddyEndSession') },
      ].map(item => (
        <View key={item.step} style={route.item}>
          <View style={route.stepBadge}>
            <Text style={route.stepNum}>{item.step}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={route.stepLabel}>{item.label}</Text>
            <Text style={route.stepNote}>{item.note}</Text>
          </View>
        </View>
      ))}
    </View>
  );
}

function SafetyPanel({ open, onToggle, onReport }: { open: boolean; onToggle: () => void; onReport: () => void }) {
  return (
    <View style={safety.wrap}>
      <Pressable style={safety.header} onPress={onToggle}>
        <Shield size={16} color={color.success} />
        <Text style={safety.title}>{tr('buddyBooking.safetyPanel')}</Text>
        {open ? <ChevronUp size={16} color={color.mute} /> : <ChevronDown size={16} color={color.mute} />}
      </Pressable>
      {open && (
        <View style={safety.body}>
          <View style={safety.item}>
            <CheckCircle size={13} color={color.success} />
            <Text style={safety.itemText}>{tr('buddyBooking.shareLocationTrustedCircle')}</Text>
          </View>
          <View style={safety.item}>
            <CheckCircle size={13} color={color.success} />
            <Text style={safety.itemText}>{tr('buddyBooking.meetupStartsPublicLocation')}</Text>
          </View>
          <View style={safety.item}>
            <AlertTriangle size={13} color={color.warn} />
            <Text style={safety.itemText}>{tr('buddyBooking.neverPayCashBeforeMeetupStarts')}</Text>
          </View>
          <Pressable style={safety.reportBtn} onPress={onReport}>
            <Flag size={12} color={color.signal} />
            <Text style={safety.reportText}>{tr('buddyBooking.reportAnIssue')}</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

function AddTimeModal({ visible, onClose, onAdd }: { visible: boolean; onClose: () => void; onAdd: (h: number) => void }) {
  const [hours, setHours] = useState(1);
  return (
    <Modal visible={visible} transparent animationType="slide">
      <KeyboardSafeScrollView>
      <View style={modal.overlay}>
        <View style={modal.sheet}>
          <Text style={modal.title}>{tr('buddyBooking.addMoreTime')}</Text>
          <Text style={modal.sub}>{tr('buddyBooking.extendSessionBuddy')}</Text>
          <View style={modal.stepper}>
            <Pressable accessibilityRole="button" accessibilityLabel={tr('buddyBooking.oneHourLess')} style={modal.stepBtn} onPress={() => setHours(h => Math.max(1, h - 1))}>
              <Text style={modal.stepBtnText}>−</Text>
            </Pressable>
            <Text style={modal.stepValue}>{formatSpan(hours, 'hour', 'long')}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={tr('buddyBooking.oneHourMore')} style={modal.stepBtn} onPress={() => setHours(h => Math.min(8, h + 1))}>
              <Text style={modal.stepBtnText}>+</Text>
            </Pressable>
          </View>
          <View style={modal.actions}>
            <Pressable style={modal.cancelBtn} onPress={onClose}>
              <Text style={modal.cancelBtnText}>{tr('buddyBooking.neverMind')}</Text>
            </Pressable>
            <Pressable style={modal.confirmBtn} onPress={() => { onAdd(hours); onClose(); }}>
              <Text style={modal.confirmBtnText}>{tr('buddyBooking.add', { span: formatSpan(hours, 'hour') })}</Text>
            </Pressable>
          </View>
        </View>
      </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

/** Expand blocked ranges into individual ISO dates (capped at 366 days per range). */
function expandBlockedRanges(ranges: BuddyBlockedRange[]): string[] {
  const out: string[] = [];
  for (const r of ranges) {
    const start = fromISODate(r.startDate);
    const end = fromISODate(r.endDate) ?? start;
    if (!start || !end) continue;
    const d = new Date(start);
    for (let i = 0; i <= 366 && d <= end; i++) {
      out.push(toISODate(d));
      d.setDate(d.getDate() + 1);
    }
  }
  return out;
}

function RebookModal({ visible, onClose, onRebook, disabledDates }: { visible: boolean; onClose: () => void; onRebook: (date: string, time: string) => void; disabledDates?: string[] }) {
  'use no memo'; const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [showTimePicker, setShowTimePicker] = useState(false);
  const today = localTodayKey();
  const dateValid = date.length > 0;
  const timeValid = time.length > 0;
  const dateLabel = date ? (() => { const d = fromISODate(date); return d ? formatDisplayDate(d) : date; })() : null;
  const timeLabel = time ? (() => { const d = fromHHmm(time); return d ? formatDisplayTime(d) : time; })() : null;
  return (
    <Modal visible={visible} transparent animationType="slide">
      <KeyboardSafeScrollView>
      <View style={modal.overlay}>
        <View style={modal.sheet}>
          <Text style={modal.title}>{tr('buddyBooking.bookAgain')}</Text>
          <Text style={modal.sub}>{tr('buddyBooking.sameBuddySameServiceChooseNewDate')}</Text>
          <Pressable style={modal.input} onPress={() => setShowDatePicker(true)}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Calendar size={14} color={date ? color.ink : color.haze} />
              <Text style={{ color: date ? color.ink : color.mute, flexShrink: 1 }}>
                {dateLabel ?? tr('buddyBooking.selectDate')}
              </Text>
            </View>
          </Pressable>
          <Pressable style={[modal.input, { marginTop: 8 }]} onPress={() => setShowTimePicker(true)}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Clock size={14} color={time ? color.ink : color.haze} />
              <Text style={{ color: time ? color.ink : color.mute, flexShrink: 1 }}>
                {timeLabel ?? tr('buddyBooking.selectStartTime')}
              </Text>
            </View>
          </Pressable>
          <GlobalCalendarPicker
            visible={showDatePicker}
            mode="single"
            value={date || null}
            minDate={today}
            title={tr('buddyBooking.newBookingDate')}
            disabledDates={disabledDates}
            disabledDatesNote={tr('buddyBooking.crossedOutDatesUnavailableBuddyAway')}
            onConfirm={(v) => { setDate(v ?? ''); setShowDatePicker(false); }}
            onCancel={() => setShowDatePicker(false)}
          />
          <GlobalTimePicker
            visible={showTimePicker}
            value={time || null}
            title={tr('buddyBooking.startTime2')}
            onChange={(v) => setTime(v ?? '')}
            onClose={() => setShowTimePicker(false)}
          />
          <View style={modal.actions}>
            <Pressable style={modal.cancelBtn} onPress={onClose}>
              <Text style={modal.cancelBtnText}>{tr('buddyBooking.neverMind')}</Text>
            </Pressable>
            <Pressable
              style={[modal.confirmBtn, !(dateValid && timeValid) && { opacity: 0.4 }]}
              onPress={() => {
                if (dateValid && timeValid) { onRebook(date, time); onClose(); }
              }}
            >
              <Text style={modal.confirmBtnText}>{tr('buddyBooking.book')}</Text>
            </Pressable>
          </View>
        </View>
      </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

function CancelModal({ visible, payer, terms, onClose, onConfirm }: { terms?: BuddyBooking['cancelTerms']; visible: boolean; payer: boolean; onClose: () => void; onConfirm: (reason: string) => void }) {
  const [reason, setReason] = useState('');
  return (
    <Modal visible={visible} transparent animationType="slide">
      <KeyboardSafeScrollView>
      <View style={modal.overlay}>
        <View style={modal.sheet}>
          <Text style={modal.title}>{tr('buddyBooking.cancelBooking')}</Text>
          <Text style={modal.sub}>{tr('buddyBooking.weAlsoAskPaymentProviderStopAny', { value: terms?.basis === 'review'
            ? tr('buddyBooking.aPersonWillReviewRefundBecauseService')
            : terms?.basis === 'full' ? tr('buddyBooking.theChangedTermsQualifyFullRefundDoes')
            : payer ? tr('buddyBooking.ifCancelBeforeServiceStartsAnyPayment') : tr('buddyBooking.theTravelerQualifiesFullRefundAnyPayment') })}</Text>
          <TextInput
            style={modal.input}
            value={reason}
            onChangeText={setReason}
            placeholder={tr('buddyBooking.reasonForCancellationOptional')}
            placeholderTextColor={color.mute}
            multiline
          />
          <View style={modal.actions}>
            <Pressable style={modal.cancelBtn} onPress={onClose}>
              <Text style={modal.cancelBtnText}>{tr('buddyBooking.keepBooking')}</Text>
            </Pressable>
            <Pressable style={modal.confirmBtn} onPress={() => onConfirm(reason)}>
              <Text style={modal.confirmBtnText}>{tr('buddyBooking.cancelBooking2')}</Text>
            </Pressable>
          </View>
        </View>
      </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

const DISPUTE_REASONS: { value: DisputeReason; label: string }[] = [
  { value: 'cash_balance_disagreement', label: tr('buddyBooking.cashBalanceDisagreement') },
  { value: 'no_show', label: tr('buddyBooking.buddyDidNotShowUp') },
  { value: 'harassment', label: tr('buddyBooking.harassment') },
  { value: 'policy_violation', label: tr('buddyBooking.policyViolation') },
  { value: 'route_violation', label: tr('buddyBooking.routeViolation') },
  { value: 'other', label: tr('buddyBooking.otherReason') },
];

function DisputeModal({ visible, party, submitting, onClose, onConfirm }: {
  visible: boolean;
  party: 'traveler' | 'buddy' | null;
  submitting: boolean;
  onClose: () => void;
  onConfirm: (reason: DisputeReason) => void;
}) {
  const [reason, setReason] = useState<DisputeReason | null>(null);
  return (
    <Modal visible={visible} transparent animationType="slide">
      <KeyboardSafeScrollView>
      <View style={modal.overlay}>
        <View style={modal.sheet}>
          <Text style={modal.title}>{tr('buddyBooking.openADispute2')}</Text>
          <Text style={modal.sub}>{tr('buddyBooking.thisMarksBookingDisputedPickReasonFits')}</Text>
          {DISPUTE_REASONS.map(opt => (
            <Pressable
              key={opt.value}
              style={[disputeStyles.reasonRow, reason === opt.value && disputeStyles.reasonRowActive]}
              onPress={() => setReason(opt.value)}
            >
              <View style={[disputeStyles.radio, reason === opt.value && disputeStyles.radioActive]} />
              <Text style={disputeStyles.reasonLabel}>{opt.value === 'no_show' && party === 'buddy' ? tr('buddyBooking.travelerDidNotShowUp') : opt.label}</Text>
            </Pressable>
          ))}
          <View style={modal.actions}>
            <Pressable style={modal.cancelBtn} onPress={onClose} disabled={submitting}>
              <Text style={modal.cancelBtnText}>{tr('buddyBooking.neverMind')}</Text>
            </Pressable>
            <Pressable
              style={[modal.confirmBtn, (!reason || submitting) && { opacity: 0.4 }]}
              disabled={!reason || submitting}
              onPress={() => { if (reason) onConfirm(reason); }}
            >
              <Text style={modal.confirmBtnText}>{submitting ? tr('common.submitting') : tr('buddyBooking.openDispute')}</Text>
            </Pressable>
          </View>
        </View>
      </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

const disputeStyles = StyleSheet.create({
  reasonRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    paddingVertical: space.sm, paddingHorizontal: space.sm,
    borderRadius: radius.md,
  },
  reasonRowActive: { backgroundColor: color.paper },
  radio: {
    width: icon.s16, height: icon.s16, borderRadius: icon.s16 / 2,
    borderWidth: 2, borderColor: color.haze,
  },
  radioActive: { borderColor: color.signal, backgroundColor: color.signal },
  reasonLabel: { ...t.body, color: color.ink, flexShrink: 1 },
});

export default function BookingDetail() {
  const {userId}=useSession();
  const {id}=useLocalSearchParams<{id:string}>();
  return <BookingForViewer key={[userId,id].join('/')} />;
}
/** Whether this page offers "Add time": a booking with an agreed price takes no more hours. */
function canAddTime(booking: BuddyBooking): boolean {
  return !booking.quoteVersion && ['in_progress', 'scheduled'].includes(booking.status);
}
/** The statuses this page offers "Cancel booking" for. */
function cancellable(booking: BuddyBooking): boolean {
  return ['pending', 'requested', 'confirmed', 'scheduled'].includes(booking.status); // the server's CANCELLABLE_STATUSES (a rebook is pending)
}

function BookingForViewer() {
  const plainInset = usePlainBottomInset();
  const { id, fromCheckout, intent } = useLocalSearchParams<{ id: string; fromCheckout?: string; intent?: string }>();
  const [planManagedBooking, setPlanManagedBooking] = useState<string|null>(null);
  const [confirmingOffer, setConfirmingOffer] = useState(false);
  const [booking, setBooking] = useState<BuddyBooking | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadGate, setLoadGate] = useState<GateRefusal | null>(null);
  const { userId } = useSession();
  const [confirmBannerVisible, setConfirmBannerVisible] = useState(fromCheckout === '1');
  const bannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [safetyOpen, setSafetyOpen] = useState(false);
  const [cancelReview, setCancelReview] = useState<BuddyBooking | null>(null);
  const [addTimeVisible, setAddTimeVisible] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [rebookVisible, setRebookVisible] = useState(false);
  const [disputeVisible, setDisputeVisible] = useState(false);
  const [disputeSubmitting, setDisputeSubmitting] = useState(false);
  const [blockedRanges, setBlockedRanges] = useState<BuddyBlockedRange[]>([]);

  const reads=useRef(0);
  /** 'old': the last read failed. 'checking': a change got no answer and the booking is being read. Either way a second "Add time" could add it twice. */
  const [stale,setStale]=useState<'old'|'checking'|null>(null);
  const shown=useRef(false); shown.current=!!booking;
  const rebooked=useSentCheck();
  const cancelOnce=useOneAtATime(), disputeOnce=useOneAtATime(), addTimeOnce=useOneAtATime(), rebookOnce=useOneAtATime(); // a slow one must not swallow the others
  const [offline,setOffline]=useState(false);
  const [cardNotice,setCardNotice]=useState('');
  const load = useCallback(async (saveCard=false): Promise<BuddyBooking | undefined> => {
    const generation=++reads.current;
    setOffline(false);
    if (!shown.current) setLoading(true); // a page that shows the booking keeps it while it is read again
    setError(null); setLoadGate(null);
    const res = await getBooking(id);
    if(generation!==reads.current)return;
    setLoading(false);
    if (!res.ok) {
      if (shown.current && isTemporaryFailure(res) && !describeGateRefusal(res.error, res.gate)) { setStale('old'); if (saveCard===true) setCardNotice(tr('buddyBooking.meetingCardCouldNotSaved')); return; }
      setBooking(null);
      setOffline(res.transportFailed===true);
      if(userId && !res.transportFailed && (res.gate || [401,403,404,410].includes(res.httpStatus??0) || ['forbidden','not_found','unauthorized','feature_disabled'].includes(res.error)))
        void forgetMeetingCard(userId,id).catch(()=>{});
      const g = describeGateRefusal(res.error, res.gate);
      if (g) { setLoadGate(g); return; }
      setError(bookingErrorCopy(res.error, tr('buddyBooking.couldntLoadThisBooking')));
      return;
    }
    setBooking(res.data.booking); setStale(null);
    if(userId && res.data.booking) {
      const saved=await updateMeetingCard(userId,res.data.booking,saveCard===true).catch(()=>false);
      if(generation===reads.current && saveCard===true)setCardNotice(saved?tr('buddyBooking.meetingCardSavedDevice'):tr('buddyBooking.meetingCardCouldNotSaved'));
    } else if(userId) await forgetMeetingCard(userId,id).catch(()=>{});
    return res.data.booking ?? undefined;
  }, [id,userId]);

  useEffect(() => { void load(); return ()=>{reads.current++;}; }, [load]);
  useReadAfterLeaving(useCallback(() => { void load(); }, [load])); // the session, a refund or a review may have changed it

  // `intent=cancel` (Live Pulse's "Cancel" on a pending request) opens this
  // page's own "Cancel booking?" confirmation once the booking has loaded, so
  // the button does what it says and nothing is cancelled until the traveller
  // confirms here. A booking this page would not offer to cancel says so.
  const cancelArrival = useRef(intent === 'cancel');
  useEffect(() => {
    if (!cancelArrival.current || !booking || booking.id !== id) return;
    cancelArrival.current = false;
    if (booking.cancelTerms?.basis === 'unavailable') Alert.alert(tr('buddyBooking.refundTermsUnavailable'), tr('buddyBooking.refreshBookingBeforeCancelling'));
    else if (cancellable(booking)) setCancelReview(booking);
    else Alert.alert(tr('buddyBooking.cannotCancelThisBooking'), tr('buddyBooking.thisBookingCanNoLongerCancelledCurrent'));
  }, [booking, id]);
  // `intent=add-time`: "Add Time" above the chat with the Buddy opens this page's own window for it.
  const addTimeArrival = useRef(intent === 'add-time');
  useEffect(() => {
    if (!addTimeArrival.current || !booking || booking.id !== id) return;
    addTimeArrival.current = false;
    if (canAddTime(booking)) setAddTimeVisible(true);
    else Alert.alert(tr('buddyBooking.cannotAddTime'), tr('buddyBooking.bookingCanNoLongerTakeMoreTime'));
  }, [booking, id]);

  // Auto-dismiss the post-checkout confirmation banner after 4 seconds.
  useEffect(() => {
    if (!confirmBannerVisible) return;
    bannerTimerRef.current = setTimeout(() => setConfirmBannerVisible(false), 4000);
    return () => { if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current); };
  }, [confirmBannerVisible]);

  // Load the buddy's blocked/vacation dates so reschedule pickers grey them out.
  useEffect(() => {
    const buddyId = booking?.buddyId;
    if (!buddyId) return;
    let alive = true;
    getBuddyBlockedDates(buddyId).then((res) => {
      if (alive && res.ok) setBlockedRanges(res.data.blocked ?? []);
    });
    return () => { alive = false; };
  }, [booking?.buddyId]);

  const blockedDates = React.useMemo(() => expandBlockedRanges(blockedRanges), [blockedRanges]);

  /** The server may have done it, so it is not called a failure: the booking is read again and shows what is true. */
  const unanswered = async (res: Parameters<typeof noReply>[0]) => {
    if (!noReply(res)) return false;
    setStale('checking');
    Alert.alert(tr('buddyBooking.noReplyYet'), tr('buddyBooking.itMayHaveGoneThroughCheckBooking'));
    await load();
    return true;
  };

  const askForRefund = () => router.push({ pathname: '/(rent-a-buddy)/refund-request' as any, params: { bookingId: id } });
  const handleCancel = async (reason: string) => {
    if (!booking || !cancelReview || cancelReview.id !== booking.id || booking.id !== id || cancelReview.cancelTerms?.basis === 'unavailable') return;
    setCancelling(true);
    const res = booking.quoteVersion && booking.viewerIsTraveler===false
      ? await appointmentAction(booking,booking.status==='requested' ? 'withdraw' : 'release')
      : cancelReview.cancelTerms ? await cancelBooking(booking.id, reason, cancelReview.cancelTerms)
      : await cancelBooking(booking.id, reason);
    setCancelling(false);
    setCancelReview(null);
    if (res.ok) {
      if(userId) await forgetMeetingCard(userId,id).catch(()=>{});
      const fresh = await load(); // read after the cancellation was answered, so it is the later word on the payment
      if (!fresh && !(booking.quoteVersion && booking.viewerIsTraveler===false)) setBooking(prev => prev ? { ...prev, status: 'cancelled' } : prev); // answered, only not read back
      const payment = fresh ? fresh.cancelledPayment : (res.data as { payment?: unknown } | undefined)?.payment, told = buddyCancelledPaymentText(payment), said = joinSentences(tr('buddyBooking.yourBookingHasBeenCancelled'), told);
      if (told && !buddyPaymentSettled(payment)) Alert.alert(tr('buddyBooking.bookingCancelled'), said, [{ text: tr('common.ok') }, { text: tr('buddyBooking.askForARefund'), onPress: askForRefund }]); else Alert.alert(tr('buddyBooking.bookingCancelled'), said);
    } else if (res.error === 'review_required' || res.error === 'terms_changed') {
      Alert.alert(tr('buddyBooking.reviewCancellationAgain'), tr('buddyBooking.theRefundTermsChangedNothingCancelled'));
      await load();
    } else if (res.error === 'rescue_review_required' || res.error === 'cancel_refused') {
      Alert.alert(tr('buddyBooking.bookingStillActive'), bookingErrorCopy(res.error));
      await load();
    } else if (res.error === 'cancel_unconfirmed') {
      Alert.alert(tr('buddyBooking.cancellationNotConfirmed'), tr('buddyBooking.theRequestMayHaveGoneThroughCheck'));
      await load();
    } else if (!await unanswered(res)) {
      Alert.alert(tr('common.error'), bookingErrorCopy(res.error));
      if (res.error === 'invalid_transition') await load(); // it moved without us: an earlier reply may have been lost
    }
  };

  const handleDispute = async (reason: DisputeReason) => {
    if (!booking) return;
    setDisputeSubmitting(true);
    const res = await openDispute(booking.id, reason);
    setDisputeSubmitting(false);
    setDisputeVisible(false);
    if (res.ok) {
      if(userId) await forgetMeetingCard(userId,id).catch(()=>{});
      setBooking(prev => prev ? { ...prev, status: 'disputed' } : prev);
      Alert.alert(tr('buddyBooking.disputeOpened'), tr('buddyBooking.thisBookingNowMarkedDisputed'));
    } else if (res.error === 'no_show_in_progress') {
      Alert.alert(
        tr('buddyBooking.noShowReportAlreadyOpen'),
        tr('buddyBooking.aNoShowReportAlreadyOpenWill'),
      );
    } else if (!await unanswered(res)) {
      Alert.alert(tr('buddyBooking.couldNotOpenDispute'), disputeErrorMessage(res.error));
    }
  };

  if (loading || loadGate || error || !booking) return (
    <View style={styles.page}>
      <BuddyPageHeader title={tr('buddyBooking.booking')} />
      {loading ? <TravelLoadingState label={tr('buddyBooking.loadingBooking')} />
        : loadGate ? <RabGateRefusalState refusal={loadGate} onRetry={load} />
        : <View style={{ paddingTop: space.lg }}>
          {offline && <OfflineMeetingCard bookingId={id}/>}
          <TravelErrorState title={tr('buddyBooking.couldntLoadBooking')} sub={error ?? undefined} onRetry={()=>void load()} />
        </View>}
    </View>
  );

  const party = bookingParty(booking, userId), payer = booking.viewerIsTraveler ?? party === 'traveler';
  const isActive = booking.status === 'in_progress';
  const isCompleted = booking.status === 'completed';
  const isCancellable = cancellable(booking);
  const cancelledPayment = buddyCancelledPaymentText(booking.cancelledPayment, booking.moneyBack);
  const cashBalance = booking.cashBalanceUsd ?? 0;
  const cashReminder = !booking.settlementHold && cashBalance > 0 && ['scheduled', 'confirmed', 'in_progress'].includes(booking.status)
    && !booking.cashBalanceConfirmedByBuddy && !booking.cashBalanceConfirmedByTraveler;

  return (
    <View style={styles.page}>
      <BuddyPageHeader title={tr('buddyBooking.booking')}><StatusBadge status={booking.status} /></BuddyPageHeader>

      {confirmBannerVisible && (
        <View style={styles.confirmBanner}>
          <CheckCircle size={16} color={color.success} />
          <Text style={styles.confirmBannerText}>{tr('buddyBooking.bookingRequestSent')}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('common.dismiss')} onPress={() => setConfirmBannerVisible(false)} hitSlop={8}>
            <X size={14} color={color.success} />
          </Pressable>
        </View>
      )}

      <StaleNote show={stale === 'old'} onRetry={() => void load()} />

      <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
        contentContainerStyle={{ paddingBottom: plainInset }}
        showsVerticalScrollIndicator={false}
        onScrollBeginDrag={() => { if (confirmBannerVisible) setConfirmBannerVisible(false); }}
      >
        {/* Buddy profile summary */}
        <BuddySummaryRow buddyId={booking.buddyId} city={booking.city} asBuddy={party === 'buddy'} />

        {/* Date / duration / group grid */}
        <View style={styles.infoGrid}>
          <View style={styles.infoCell}>
            <Calendar size={16} color={color.deep} />
            <Text style={styles.infoCellLabel}>{tr('buddyBooking.date')}</Text>
            <Text style={styles.infoCellVal}>{formatISODay(booking.bookingDate, { weekday: 'short', month: 'short', day: 'numeric' })}</Text>
            <Text style={styles.infoCellSub}>{booking.startTime ? tr('buddyBooking.startsAtClock', { time: showClock(booking.startTime, 'numeric') }) : tr('buddyBooking.noStartTime')}</Text>
          </View>
          <View style={styles.infoCellDivider} />
          <View style={styles.infoCell}>
            <Clock size={16} color={color.deep} />
            <Text style={styles.infoCellLabel}>{tr('buddyBooking.duration')}</Text>
            <Text style={styles.infoCellVal}>{formatSpan(booking.durationH, 'hour')}</Text>
          </View>
          <View style={styles.infoCellDivider} />
          <View style={styles.infoCell}>
            <Users size={16} color={color.deep} />
            <Text style={styles.infoCellLabel}>{tr('buddyBooking.group')}</Text>
            <Text style={styles.infoCellVal}>{booking.groupSize}</Text>
          </View>
        </View>

        {/* Category */}
        <View style={{ paddingHorizontal: space.lg, marginTop: space.md }}>
          <Stamp label={buddyServiceName(booking.category)} tone="deep" rotate={0} />
        </View>

        {!!booking.quoteVersion&&['scheduled','confirmed'].includes(booking.status)&&<ApproachPanel key={booking.id} booking={booking}/>}
        {/* Meetup plan: map placeholder + route steps */}
        <MeetupBlock city={booking.city} meetingPlace={booking.meetingPlace} asBuddy={party === 'buddy'} over={OVER.has(booking.status)} agreed={!['pending', 'requested', 'declined', 'expired'].includes(booking.status)} />
        {booking.quoteVersion ? (
          <View style={{ paddingHorizontal: space.lg }}>
            {booking.status === 'requested' && <Text>{booking.quoteRetired ? tr('buddyBooking.offerChangedReviewFreshOfferContinue') : booking.buddyAccepted ? tr('buddyBooking.buddyAcceptedThisOffer') : tr('buddyBooking.waitingForBuddyAcceptance')}</Text>}
            <Text>{tr('buddyBooking.travelers2', { storedDay: formatISODay(booking.bookingDate, { weekday: 'short', month: 'short', day: 'numeric' }), storedClock: booking.startTime ? showClock(booking.startTime, 'numeric') : '', timeZone: booking.timeZone ? zoneWords(booking.timeZone) : '', count: booking.groupSize, withCode: formatWithCode(booking.totalUsd.toFixed(2), 'USD') })}</Text>
            {booking.settlementTerms && <View>
              <Text>{tr('buddyBooking.tipBuddyBooking', { withCode: formatWithCode((booking.settlementTerms.tipMinor/100).toFixed(2), 'USD') })}</Text>
              {booking.settlementTerms.milestones.map(m=><Text key={m.id}>{isolate(m.label)} · {formatWithCode((m.amountMinor/100).toFixed(2), 'USD')}</Text>)}
            </View>}
            {booking.startsAt && <Text>{tr('buddyBooking.onThisPhonesClock', { dateTime: dayTime(booking.startsAt) })}</Text>}
            {booking.status === 'requested' && booking.quoteExpiresAt && <Text>{tr('buddyBooking.offerExpires', { dateTime: dayTime(booking.quoteExpiresAt) })}</Text>}
            {booking.status === 'requested' && booking.viewerIsTraveler && booking.buddyAccepted && !booking.quoteRetired && planManagedBooking!==booking.id && (
              <Pressable accessibilityRole="button" disabled={confirmingOffer} style={styles.actionBtn}
                onPress={async () => {
                  if (confirmingOffer) return;
                  setConfirmingOffer(true);
                  try {
                    const result = await appointmentAction(booking, 'confirm');
                    if (await unanswered(result)) return;
                    if (!result.ok) Alert.alert(tr('buddyBooking.appointmentNeedsReview'), bookingErrorCopy(result.error));
                    await load();
                  } finally { setConfirmingOffer(false); }
                }}>
                <Text>{confirmingOffer ? tr('buddyBooking.confirming') : tr('buddyBooking.confirmAppointment')}</Text>
              </Pressable>
            )}
          </View>
        ) : null}

        {booking.quoteVersion && booking.viewerIsTraveler && (
          <BookingRecoveryOptions key={[booking.id, booking.status, booking.quoteVersion, booking.generation].join('/')}
            booking={booking} reload={load} />
        )}

        {booking.quoteVersion && booking.viewerIsTraveler !== undefined && ['scheduled','confirmed','cancelled','cancelled_by_buddy','in_progress'].includes(booking.status) && (
          <LateRescuePanel key={booking.id + '/' + booking.generation + '/' + booking.status} booking={booking} reload={load} />
        )}

        {!!booking.quoteVersion && !booking.quoteRetired && ['scheduled','confirmed','in_progress'].includes(booking.status) && <View style={{padding:16}}>
          <SmallButton label={tr('buddyBooking.saveMyOfflineMeetingCard')} onPress={()=>void load(true)}/>
          <Text>{cardNotice || tr('buddyBooking.storesLatestSelectedMeetingDeviceUp')}</Text>
        </View>}
        {['confirmed','scheduled','in_progress'].includes(booking.status) &&
          <SessionAgendaEditor key={[userId,booking.id,booking.generation].join('/')} id={booking.id} />}
        {booking.quoteVersion && <ServicePlanPanel key={booking.id+'/'+booking.status} booking={booking} reload={load} onManaged={setPlanManagedBooking}/>}
        {booking.settlementHold && <Text style={{paddingHorizontal:space.lg}}>{tr('buddyBooking.paymentHoldOriginalQuoteAnyCollected')}</Text>}

        {/* Cash balance reminder */}
        {cashReminder && (
          <View style={[styles.cashBanner, { marginHorizontal: space.lg, marginTop: space.md }]}>
            <AlertTriangle size={16} color={color.warn} />
            <View style={{ flex: 1 }}>
              <Text style={styles.cashTitle}>{tr('buddyBooking.cashBalanceReminder')}</Text>
              <Text style={styles.cashSub}>
                {tr(party === 'buddy' ? 'buddyBooking.isDueCashToYouFromTraveller' : 'buddyBooking.isDueCashBuddyEndMeetupKeep', { usd: formatUsd(cashBalance.toFixed(2)) })}
              </Text>
            </View>
          </View>
        )}

        {/* Payment summary */}
        <View style={{ paddingHorizontal: space.lg, marginTop: space.lg }}>
          <Text style={styles.sectionHeading}>{tr('buddyBooking.paymentSummary')}</Text>
          <TravelCard style={{ marginTop: space.sm }}>
            <View style={styles.priceRow}>
              <Text style={[styles.priceKey, { flexShrink: 1 }]}>{tr('buddyBooking.bookingTotal')}</Text>
              <Text style={styles.priceVal}>{formatWithCode(booking.totalUsd.toFixed(2), 'USD')}</Text>
            </View>
            {!booking.settlementHold && cashBalance > 0 && (
              <View style={styles.priceRow}>
                <Text style={[styles.priceKey, { color: color.warn }, { flexShrink: 1 }]}>{tr('buddyBooking.cashPortionOfTotal')}</Text>
                <Text style={[styles.priceVal, { color: color.warn }]}>{formatWithCode(cashBalance.toFixed(2), 'USD')}</Text>
              </View>
            )}
          </TravelCard>
          {cancelledPayment && <Text accessibilityRole={buddyPaymentSettled(booking.cancelledPayment) ? undefined : 'alert'} style={{ ...t.small, color: buddyPaymentSettled(booking.cancelledPayment) ? color.mute : color.warn, marginTop: space.sm }}>{cancelledPayment}</Text>}
          <View style={styles.paymentDisclosure}>
            <Info size={12} color={color.deep} />
            <Text style={styles.paymentDisclosureText}>
              {tr('buddyBooking.thisSummaryShowsAgreedPricePaymentReceipt')}
            </Text>
          </View>
        </View>

        {/* Safety panel */}
        {(isActive || booking.status === 'scheduled' || booking.status === 'confirmed') && (
          <View style={{ paddingHorizontal: space.lg, marginTop: space.lg }}>
            <SafetyPanel
              open={safetyOpen || isActive}
              onToggle={() => setSafetyOpen(o => !o)}
              onReport={() => {
                Alert.alert(
                  tr('buddyBooking.reportAnIssue'),
                  tr('buddyBooking.flagBookingSafetyReview'),
                  [
                    { text: tr('common.cancel'), style: 'cancel' },
                    {
                      text: tr('buddyBooking.sendIssueReport'),
                      style: 'destructive',
                      onPress: async () => {
                        const res = await reportBooking(id as string, { reason: 'safety_concern' });
                        if (res.ok) {
                          Alert.alert(tr('buddyBooking.issueReportSent'), tr('buddyBooking.ourSafetyTeamWillReviewBooking'));
                        } else if (noReply(res)) {
                          Alert.alert(tr('buddyBooking.noReplyYet'), tr('buddyBooking.portavaDidNotAnswerSoReportMay'));
                        } else {
                          Alert.alert(tr('common.error'), tr('buddyBooking.couldNotSubmitReportPleaseTryAgain'));
                        }
                      },
                    },
                  ],
                );
              }}
            />
          </View>
        )}

        {/* Notes */}
        {booking.notes && (
          <View style={{ paddingHorizontal: space.lg, marginTop: space.lg }}>
            <Text style={styles.sectionHeading}>{tr('buddyBooking.notes')}</Text>
            <Text style={[styles.priceKey, { marginTop: space.sm }]}>{bookingNotesText(booking.notes)}</Text>
          </View>
        )}

        {/* Session lifecycle: start / complete / confirm / check-in / suggested changes (testing mode, lane tm-rab) */}
        <BookingLifecyclePanel
          booking={booking}
          party={party}
          onChanged={load}
          onOpenDispute={() => setDisputeVisible(true)}
        />

        {/* Actions */}
        <View style={{ paddingHorizontal: space.lg, marginTop: space.xl, gap: space.md }}>
          {isActive && party === 'traveler' && (
            <Pressable
              style={({ pressed }) => [styles.actionBtn, styles.actionBtnPrimary, pressed && { opacity: layout.pressedOpacity }]}
              onPress={() => router.push({ pathname: '/(rent-a-buddy)/active' as any, params: { bookingId: id } })}
            >
              <Text style={styles.actionBtnTextPrimary}>{tr('buddyBooking.openActiveSession')}</Text>
            </Pressable>
          )}

          {canAddTime(booking) && (
            <Pressable
              style={({ pressed }) => [styles.actionBtn, (pressed || !!stale) && { opacity: layout.pressedOpacity }]}
              disabled={!!stale} accessibilityState={{ disabled: !!stale }}
              onPress={() => setAddTimeVisible(true)}
            >
              <Plus size={16} color={color.deep} />
              <Text style={styles.actionBtnText}>{tr('buddyBooking.addTime')}</Text>
            </Pressable>
          )}

          {/* Message button — the backend only allows thread creation for the statuses in
              THREAD_ELIGIBLE_STATUSES (mirrors the server's THREAD_ALLOWED_STATUSES list).
              Statuses outside that set never reach the API to avoid dead-end error alerts. */}
          {THREAD_ELIGIBLE_STATUSES.includes(booking.status) ? (
            <Pressable
              style={({ pressed }) => [styles.actionBtn, pressed && { opacity: layout.pressedOpacity }]}
              onPress={async () => {
                const threadRes = await getOrCreateBookingThread(id as string);
                if (threadRes.ok && threadRes.data?.threadId) {
                  router.push({
                    pathname: '/messages/[id]' as any,
                    params: {
                      id: threadRes.data.threadId,
                      threadType: 'rent_buddy_booking',
                      contextId: id,
                      // No title: the chat is headed by the name of the other person.
                    },
                  });
                } else {
                  // Never push a user id into /messages/[id] (it expects a THREAD id).
                  Alert.alert(tr('buddyBooking.couldNotOpenChat'), tr('buddyBooking.pleaseTryAgainMoment'));
                }
              }}
            >
              <MessageCircle size={16} color={color.ink} />
              <Text style={styles.actionBtnText}>{party === 'buddy' ? tr('buddyBooking.messageYourTraveller') : tr('buddyBooking.messageYourBuddy')}</Text>
            </Pressable>
          ) : booking.status === 'requested' ? (
            // Thread is created server-side only after Buddy accepts — show a clear pending state.
            <View style={[styles.actionBtn, styles.actionBtnPending]}>
              <MessageCircle size={16} color={color.mute} />
              <Text style={styles.actionBtnTextMuted}>{party === 'buddy' ? tr('buddyBooking.chatAvailableAfterYouAccept') : tr('buddyBooking.chatAvailableAfterBuddyAccepts')}</Text>
            </View>
          ) : null}

          {booking.experienceReceipt&&<ProductTerms title={tr('buddyBooking.purchasedExperience')} value={booking.experienceReceipt}/>}
          {booking.gapReceipt&&booking.viewerIsTraveler&&['cancelled','cancelled_by_buddy','cancelled_by_traveler'].includes(booking.status)&&<Pressable style={styles.actionBtn} onPress={()=>router.push({pathname:'/(rent-a-buddy)/marketplace-tools',params:{mode:'gaps',recovery:booking.id}} as any)}><Text>{tr('buddyBooking.previewBriefReplacementOuting')}</Text></Pressable>}
          {booking.gapReceipt&&<ProductTerms title={tr('buddyBooking.acceptedOuting')} value={booking.gapReceipt}/>}
          {booking.quoteVersion&&['scheduled','confirmed','in_progress','completed'].includes(booking.status)&&<Pressable style={styles.actionBtn} onPress={()=>router.push({pathname:'/(rent-a-buddy)/marketplace-tools',params:{mode:'introductions',booking:booking.id}} as any)}><Text>{booking.viewerIsTraveler?tr('buddyBooking.requestABuddyRecommendation'):tr('buddyBooking.travelerRequestedReferrals')}</Text></Pressable>}
          {booking.status==='completed'&&booking.viewerIsTraveler&&(booking.gapReceipt||booking.pilotFeedbackEligible)&&<Pressable style={styles.actionBtn} onPress={()=>router.push({pathname:'/(rent-a-buddy)/marketplace-tools',params:{mode:'feedback',booking:booking.id}} as any)}><Text>{tr('buddyBooking.shareOptionalOutingFeedback')}</Text></Pressable>}
          {['completed','completed_pending_traveler_confirmation','disputed'].includes(booking.status) &&
            <ServiceReceiptPanel key={booking.id} bookingId={booking.id}/>}
          {isCompleted && (
            <>
              {party !== 'buddy' && <Pressable
                style={({ pressed }) => [styles.actionBtn, (pressed || rebooked.locked) && { opacity: layout.pressedOpacity }]}
                disabled={rebooked.locked} accessibilityState={{ disabled: rebooked.locked }}
                onPress={() => setRebookVisible(true)}
              >
                <Calendar size={16} color={color.deep} />
                <Text style={styles.actionBtnText}>{tr('buddyBooking.bookAgain2')}</Text>
              </Pressable>}
              <SentCheckNotice check={rebooked} what="booking request" onOpen={(sentId) => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: sentId } })} />
              <Pressable
                style={({ pressed }) => [styles.actionBtn, pressed && { opacity: layout.pressedOpacity }]}
                onPress={async () => {
                  const res = await optInStayConnected(id as string);
                  if (res.ok) Alert.alert(tr('buddyBooking.stayConnectedOptedIn'), party === 'buddy' ? tr('buddyBooking.youveOptedKeepChatOpenIfTraveller') : tr('buddyBooking.youveOptedKeepChatOpenIfBuddy'));
                  else if (noReply(res)) Alert.alert(tr('buddyBooking.noReplyYet'), tr('buddyBooking.portavaDidNotAnswerSoMayMay4'));
                  else Alert.alert(...changeNotice(res, tr('common.error'), tr('buddyBooking.couldNotOptIn')));
                }}
              >
                <MessageCircle size={16} color={color.deep} />
                <Text style={styles.actionBtnText}>{tr('buddyBooking.stayConnected')}</Text>
              </Pressable>
            </>
          )}

          {isActive && (
            <Pressable
              style={({ pressed }) => [styles.actionBtn, pressed && { opacity: layout.pressedOpacity }]}
              onPress={() => setDisputeVisible(true)}
            >
              <Flag size={16} color={color.signal} />
              <Text style={[styles.actionBtnText, { color: color.signal }]}>{tr('buddyBooking.openADispute')}</Text>
            </Pressable>
          )}

          {payer && !['pending', 'requested', 'declined', 'expired'].includes(booking.status) && (
            <Pressable accessibilityRole="button" style={({ pressed }) => [styles.actionBtn, pressed && { opacity: layout.pressedOpacity }]} onPress={askForRefund}>
              <Text style={styles.actionBtnText}>{tr('buddyBooking.askForARefund')}</Text>
            </Pressable>
          )}
          {isCancellable && (
            <Pressable
              style={({ pressed }) => [styles.actionBtn, pressed && { opacity: layout.pressedOpacity }]}
              onPress={() => booking.cancelTerms?.basis === 'unavailable' ? void load() : setCancelReview(booking)}
            >
              <X size={16} color={color.signal} />
              <Text style={[styles.actionBtnText, { color: color.signal }]}>{booking.cancelTerms?.basis === 'unavailable' ? tr('buddyBooking.refreshRefundTerms') : tr('buddyBooking.cancelBooking2')}</Text>
            </Pressable>
          )}
        </View>
      </FormScrollView>

      <AddTimeModal
        visible={addTimeVisible}
        onClose={() => setAddTimeVisible(false)}
        onAdd={(h) => void addTimeOnce(async () => {
          const res = await addExtraTime(id as string, h);
          if (res.ok) {
            setBooking(prev => prev ? { ...prev, durationH: res.data?.newDurationH ?? prev.durationH + h } : prev);
            Alert.alert(tr('buddyBooking.timeAdded'), tr('buddyBooking.addedToYourSession', { span: formatSpan(h, 'hour', 'long') }));
          } else if (!await unanswered(res)) {
            Alert.alert(tr('common.error'), bookingErrorCopy(res.error, tr('buddyBooking.couldNotAddTime')));
          }
        })}
      />

      <DisputeModal
        visible={disputeVisible}
        party={party}
        submitting={disputeSubmitting}
        onClose={() => setDisputeVisible(false)}
        onConfirm={(reason) => void disputeOnce(() => handleDispute(reason))}
      />

      <CancelModal
        key={booking.id} visible={cancelReview?.id === booking.id} payer={payer} terms={cancelReview?.cancelTerms}
        onClose={() => setCancelReview(null)}
        onConfirm={(reason) => void cancelOnce(() => handleCancel(reason))}
      />

      <RebookModal
        visible={rebookVisible}
        disabledDates={blockedDates}
        onClose={() => setRebookVisible(false)}
        onRebook={(date, time) => void rebookOnce(async () => {
          if(booking.quoteVersion) {
            setRebookVisible(false);
            router.push({pathname:'/(rent-a-buddy)/checkout' as any,params:{buddyId:booking.buddyId,exactDate:date,exactTime:time,
              exactDuration:String(booking.durationH*3600),exactParty:String(booking.groupSize),exactService:booking.category,
              timezone:booking.timeZone,publicPlace:booking.meetingPlace}});
            return;
          }
          rebooked.clear();
          const sentAt = Date.now(), res = await rebookBooking(id as string, { bookingDate: date, startTime: time });
          if (!res.ok && noReply(res)) {
            Alert.alert(tr('buddyBooking.noReplyYet'), tr('buddyBooking.yourRequestMayHaveBeenSentCheck'));
            await rebooked.look(() => findSentBooking({ buddyId: booking.buddyId, bookingDate: date, startTime: time, durationH: booking.durationH, groupSize: booking.groupSize, category: booking.category, packageId: null, tripId: null, notes: booking.notes }, sentAt));
          } else if (!res.ok) {
            // /api/buddy-bookings/:id/rebook is rewritten to the KYC-gated
            // /rent-a-buddy/bookings/:id/rebook, so this path can answer 503
            // verification_unavailable while Rent a Buddy is closed. An Alert
            // is fine here — there is no long form behind it — but the copy
            // must never be the raw code.
            Alert.alert(
              isBookingUnavailable(res.error) ? tr('buddyBooking.notAvailableYet') : tr('buddyBooking.couldNotRebook'),
              bookingErrorCopy(res.error),
              needsAnotherPlace(res.error) ? [
                { text: tr('common.notNow'), style: 'cancel' },
                { text: tr('buddyBooking.newRequest'), onPress: () => router.push({ pathname: '/(rent-a-buddy)/checkout' as any, params: { buddyId: booking.buddyId } }) },
              ] : undefined,
            );
          } else if (res.data?.bookingId) {
            const newId = res.data.bookingId;
            Alert.alert(tr('buddyBooking.bookingRequested'), tr('buddyBooking.yourNewBookingHasBeenSentBuddy'), [
              { text: tr('buddyBooking.viewBooking'), onPress: () => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: newId } }) },
              { text: tr('common.ok') },
            ]);
          } else {
            Alert.alert(tr('buddyBooking.couldNotRebook'), tr('common.pleaseTryAgain'));
          }
        })}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.paper },
  infoGrid: {
    flexDirection: 'row', backgroundColor: color.paperRaised,
    borderBottomWidth: 1, borderBottomColor: color.haze,
  },
  infoCell: { flex: 1, alignItems: 'center', paddingVertical: space.lg, gap: 4 },
  infoCellDivider: { width: 1, backgroundColor: color.haze },
  infoCellLabel: { ...t.small, color: color.mute },
  infoCellVal: { ...t.bodyStrong, color: color.ink },
  infoCellSub: { ...t.small, color: color.ink },
  cashBanner: {
    flexDirection: 'row', alignItems: 'flex-start', gap: space.sm,
    backgroundColor: '#FFF8ED', borderRadius: radius.md, padding: space.md,
    borderWidth: 1, borderColor: color.warn,
  },
  cashTitle: { ...t.small, fontWeight: '700', color: color.warn },
  cashSub: { ...t.small, color: color.mute, marginTop: 2, lineHeight: 16 },
  sectionHeading: { ...t.bodyStrong, color: color.ink, marginBottom: space.sm },
  priceRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: color.haze },
  priceKey: { ...t.body, color: color.mute },
  priceVal: { ...t.body, fontWeight: '600', color: color.ink },
  paymentDisclosure: { flexDirection: 'row', alignItems: 'flex-start', gap: space.xs, marginTop: space.sm },
  paymentDisclosureText: { ...t.small, color: color.deep, flex: 1, lineHeight: 16 },
  actionBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm,
    borderRadius: radius.md, borderWidth: 1, borderColor: color.haze,
    backgroundColor: color.paperRaised, paddingVertical: space.md,
  },
  actionBtnPrimary: { backgroundColor: color.ink, borderColor: color.ink },
  actionBtnSignal: { backgroundColor: color.signal, borderColor: color.signal },
  actionBtnText: { ...t.bodyStrong, color: color.ink, flexShrink: 1 },
  actionBtnTextPrimary: { ...t.bodyStrong, color: color.onInk },
  actionBtnPending: { backgroundColor: color.haze, borderColor: color.haze, opacity: 0.7 },
  actionBtnTextMuted: { ...t.bodyStrong, color: color.mute, flexShrink: 1 },
  confirmBanner: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: '#EDF7F0', borderBottomWidth: 1, borderBottomColor: color.success,
    paddingHorizontal: space.lg, paddingVertical: space.md,
  },
  confirmBannerText: { ...t.body, color: color.success, flex: 1, fontWeight: '600' },
});

const buddy = StyleSheet.create({
  row: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    padding: space.lg, backgroundColor: color.paperRaised,
    borderBottomWidth: 1, borderBottomColor: color.haze,
  },
  avatar: {
    width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2,
    backgroundColor: color.deep, alignItems: 'center', justifyContent: 'center',
  },
  initial: { fontSize: 18, fontWeight: '700', color: color.onInk },
  name: { ...t.bodyStrong, color: color.ink },
  city: { ...t.small, color: color.mute },
  ratingPill: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: '#FFF8ED', borderRadius: 999,
    paddingHorizontal: space.sm, paddingVertical: 4,
  },
  ratingText: { fontSize: 10, fontWeight: '700', color: color.warn, fontFamily: 'Courier' },
});

const map = StyleSheet.create({
  place: {
    flexDirection: 'row', alignItems: 'flex-start', gap: space.md,
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze,
    padding: space.md,
  },
  placeLabel: { ...t.bodyStrong, color: color.ink },
  placeName: { ...t.small, color: color.deep, marginTop: 2 },
  placeHint: { ...t.small, color: color.mute, marginTop: 4, lineHeight: 16 },
});

const route = StyleSheet.create({
  item: {
    flexDirection: 'row', alignItems: 'flex-start', gap: space.md,
    paddingVertical: space.sm,
    borderBottomWidth: 1, borderBottomColor: color.haze,
  },
  stepBadge: {
    width: icon.s24, height: icon.s24, borderRadius: icon.s24 / 2,
    backgroundColor: color.deep, alignItems: 'center', justifyContent: 'center',
    marginTop: 2,
  },
  stepNum: { fontSize: 11, fontWeight: '800', color: color.onInk, fontFamily: 'Courier' },
  stepLabel: { ...t.bodyStrong, color: color.ink },
  stepNote: { ...t.small, color: color.mute, marginTop: 2 },
});

const sb = StyleSheet.create({
  pill: { flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 999, borderWidth: 1, paddingHorizontal: space.sm, paddingVertical: 4 },
  dot: { width: dot.s6, height: dot.s6, borderRadius: dot.s6 / 2 },
  text: { fontSize: 11, fontWeight: '700', fontFamily: 'Courier', letterSpacing: 0.3 },
});

const safety = StyleSheet.create({
  wrap: { backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.success, overflow: 'hidden' },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md },
  title: { ...t.bodyStrong, color: color.ink, flex: 1 },
  body: { padding: space.md, borderTopWidth: 1, borderTopColor: color.haze, gap: space.sm },
  item: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  itemText: { ...t.body, color: color.ink, flexShrink: 1 },
  reportBtn: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: space.sm },
  reportText: { ...t.small, color: color.signal, fontWeight: '600', flexShrink: 1 },
});

const modal = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: { backgroundColor: color.paper, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: space.xl, gap: space.md },
  title: { ...t.title, color: color.ink },
  sub: { ...t.body, color: color.mute },
  input: { backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.md, ...t.body, color: color.ink, height: 80, textAlignVertical: 'top' },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: space.lg, justifyContent: 'center', paddingVertical: space.sm },
  stepBtn: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, borderWidth: 1, borderColor: color.haze, alignItems: 'center', justifyContent: 'center', backgroundColor: color.paperRaised },
  stepBtnText: { fontSize: 22, color: color.ink, fontWeight: '600' },
  stepValue: { ...t.bodyStrong, color: color.ink, minWidth: 100, textAlign: 'center', fontSize: 18 },
  actions: { flexDirection: 'row', gap: space.md, marginTop: space.sm },
  cancelBtn: { flex: 1, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.md, alignItems: 'center' },
  cancelBtnText: { ...t.bodyStrong, color: color.ink },
  confirmBtn: { flex: 1, borderRadius: radius.md, backgroundColor: color.signal, padding: space.md, alignItems: 'center' },
  confirmBtnText: { ...t.bodyStrong, color: color.onInk },
});

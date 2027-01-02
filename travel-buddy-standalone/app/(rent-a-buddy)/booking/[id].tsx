import {ProductTerms} from '../../../src/components/rentabuddy/ProductTerms'
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { View, Text, Pressable, StyleSheet, Alert } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Modal, DraftInput, DraftDismiss } from '../../../src/components/ui/Modal.tsx'; import { FormScrollView } from '../../../src/components/ui/FormScrollView.tsx';
import { router, useLocalSearchParams } from 'expo-router';
import { useReadAfterLeaving } from '../../../src/hooks/useRefreshOnReturn.ts';
import {
  ArrowUpRight, Banknote, Calendar, CheckCircle, ChevronDown, ChevronRight, ChevronUp, Clock, Flag, HandCoins, MapPin, MessageCircle,
  Minus, Plus, RefreshCw, RotateCcw, Shield, TriangleAlert, X,
} from 'lucide-react-native';
import { KeyboardSafeScrollView } from '../../../src/components/ui/KeyboardSafeView';
import { avatar, color } from '../../../src/theme/tokens';
import { brand, corner, displayText, voice } from '../../../src/theme/brand.ts';
import { buddyServiceName } from '../../../src/lib/buddyServices.ts';
import { ErrorState } from '../../../src/components/ui/ErrorState.tsx';
import { PageClock } from '../../../src/components/ui/DarkPage.tsx';
import { ShimmerBox } from '../../../src/components/ui/ShimmerBox.tsx';
import { SheetButton, SheetEnd, SheetFoot, SheetHandle, SheetHeader, SheetRow, sheetLook } from '../../../src/components/ui/SheetParts.tsx';
import { RadioMark, SettingsButton, fieldBox } from '../../../src/components/settings/SettingsUI.tsx';
import { Big, Heading, Line, PAD, Panel, PriceLine, Section, Words, aboveBar, column } from '../../../src/components/rentabuddy/BookingKit.tsx';
import { BookingPass, passClock } from '../../../src/components/rentabuddy/BookingPass.tsx';
import { bookingMoment } from '../../../src/components/rentabuddy/bookingMoment.ts';
import { ServiceReceiptPanel } from '../../../src/components/rentabuddy/ServiceReceiptPanel';
import { ApproachPanel } from '../../../src/components/rentabuddy/ApproachPanel';
import { ServicePlanPanel } from '../../../src/components/rentabuddy/ServicePlanPanel';
import { LateRescuePanel } from '../../../src/components/rentabuddy/LateRescuePanel';
import { BookingRecoveryOptions } from '../../../src/components/rentabuddy/BookingRecoveryOptions';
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
import { appointmentCivilTime } from '../../../src/lib/rentBuddyAppointmentTime.ts';
import { BuddyPageHeader } from '../../../src/components/rentabuddy/BuddyPageHeader';
import { usePlainBottomInset, useStickyBarInset } from '../../../src/hooks/useBottomInset';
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
import { showClock, zoneWords } from '../../../src/lib/meetupTime.ts';
import { webState } from '../../../src/lib/spokenOnWeb.ts';

type BookingStatus = BuddyBooking['status'];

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

/** Nothing more happens on these: no place to agree on, no steps to follow. */
const OVER: ReadonlySet<string> = new Set(['completed', 'cancelled', 'cancelled_by_traveler', 'cancelled_by_buddy', 'declined', 'expired']);

function MeetupBlock({ city, meetingPlace, asBuddy, over, agreed }: { city: string; meetingPlace?: string; asBuddy: boolean; /** The booking has ended: nobody will agree on a place any more. */ over: boolean; /** The Buddy accepted. */ agreed: boolean }) {
  const other = asBuddy ? 'your traveler' : 'your Buddy';
  const dark = !!meetingPlace && !over; // a place that is still ahead stands out
  return (
    <>
      <Section title="Meetup plan">
        <Pressable
          style={({ pressed }) => [map.place, dark ? null : map.placeOpen, pressed && styles.pressed]}
          disabled={!meetingPlace}
          onPress={() => { if (meetingPlace) openMapsNavigation({ name: meetingPlace, city }); }}
          accessibilityRole={meetingPlace ? 'button' : undefined}
          accessibilityHint={meetingPlace ? 'Opens it in your maps app' : undefined}
        >
          <View style={map.placeHead}>
            <MapPin size={27} strokeWidth={2.3} color={dark ? brand.accent : brand.ink} />
            {meetingPlace ? <View style={[map.open, !dark && { backgroundColor: brand.paper }]}><ArrowUpRight size={22} strokeWidth={2.4} color={brand.ink} /></View> : null}
          </View>
          <Text style={[map.placeLabel, dark ? map.onInk : null]}>{meetingPlace ? agreed ? 'Agreed public meeting place' : 'Meeting place in the request' : over ? 'No meeting place was agreed in the app' : 'Meeting place not agreed yet'}</Text>
          <Big most={30} inset={2 * PAD + 48} style={dark ? map.onInk : { color: brand.ink }}>{meetingPlace ?? city}</Big>
          {meetingPlace || !over ? <Text style={[map.placeHint, dark ? map.hintOnInk : null]}>
            {meetingPlace ? `${city} · Tap to open in Maps` : asBuddy ? 'Agree on the exact public meeting spot with your traveler.' : 'Your Buddy will confirm the exact public meeting spot after booking.'}
          </Text> : null}
        </Pressable>
      </Section>

      {/* Route plan: how the day goes, so not for a booking that has ended */}
      {over ? null : (
        <Section title="Route & plan">
          {[
            { step: 1, label: 'Meet at public zone', note: meetingPlace ? agreed ? `Agreed with ${other}` : 'The place in the request' : `Agree on it with ${other} first` },
            { step: 2, label: 'Review plan together', note: 'Set boundaries & expectations' },
            { step: 3, label: 'Experience begins', note: 'Enjoy with safety features active' },
            { step: 4, label: 'Check out via app', note: asBuddy ? 'End the session' : 'Rate your Buddy & end session' },
          ].map(item => (
            <View key={item.step} style={route.item}>
              <Text style={route.stepNum}>{item.step}</Text>
              <View style={route.words}>
                <Text style={route.stepLabel}>{item.label}</Text>
                <Text style={route.stepNote}>{item.note}</Text>
              </View>
            </View>
          ))}
        </Section>
      )}
    </>
  );
}

function SafetyPanel({ open, onToggle, onReport }: { open: boolean; onToggle: () => void; onReport: () => void }) {
  const Turn = open ? ChevronUp : ChevronDown;
  return (
    <View style={safety.wrap}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} {...webState({ expanded: open })} style={({ pressed }) => [safety.header, pressed && { opacity: 0.85 }]} onPress={onToggle}>
        <Shield size={25} strokeWidth={2.3} color={brand.ink} />
        <Text style={safety.title}>Safety panel</Text>
        <Turn size={23} strokeWidth={2.4} color={brand.ink} />
      </Pressable>
      {open && (
        <View style={safety.body}>
          <Line icon={CheckCircle} words={safety.itemText}>Share location with Trusted Circle</Line>
          <Line icon={CheckCircle} words={safety.itemText}>Meetup starts at a public location</Line>
          <Line icon={TriangleAlert} words={safety.itemText}>Never pay cash before the meetup starts</Line>
          <SettingsButton small tone="ink" icon={Flag} label="Report an issue" onPress={onReport} style={{ marginTop: 6 }} />
        </View>
      )}
    </View>
  );
}

/** What all windows of this page share: a white sheet over the dimmed page, its question in large print. */
function Ask({ visible, title, sub, onClose, children }: React.PropsWithChildren<{ visible: boolean; title: string; sub: React.ReactNode; onClose: () => void }>) {
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardSafeScrollView>
        <View style={sheetLook.scrimAround}>
          <View style={sheetLook.page}>
            <SheetHandle />
            <SheetHeader title={title} />
            <View style={modal.body}>
              <Words>{sub}</Words>
              {children}
            </View>
            <SheetEnd />
          </View>
        </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

function AddTimeModal({ visible, onClose, onAdd }: { visible: boolean; onClose: () => void; onAdd: (h: number) => void }) {
  const [hours, setHours] = useState(1);
  return (
    <Ask visible={visible} title="Add more time?" sub="Extend your session with this Buddy." onClose={onClose}>
      <View style={modal.stepper}>
        <Pressable accessibilityRole="button" accessibilityLabel="One hour less" hitSlop={4} style={({ pressed }) => [modal.stepBtn, pressed && styles.pressed]} onPress={() => setHours(h => Math.max(1, h - 1))}>
          <Minus size={24} strokeWidth={2.6} color={brand.ink} />
        </Pressable>
        <Big most={38} inset={2 * PAD + 152} style={modal.stepValue}>{`${hours} hour${hours !== 1 ? 's' : ''}`}</Big>
        <Pressable accessibilityRole="button" accessibilityLabel="One hour more" hitSlop={4} style={({ pressed }) => [modal.stepBtn, pressed && styles.pressed]} onPress={() => setHours(h => Math.min(8, h + 1))}>
          <Plus size={24} strokeWidth={2.6} color={brand.ink} />
        </Pressable>
      </View>
      <SheetFoot style={modal.foot}>
        <SheetButton label={`Add ${hours}h`} onPress={() => { onAdd(hours); onClose(); }} />
        <SheetButton tone="quiet" label="Never mind" onPress={onClose} />
      </SheetFoot>
    </Ask>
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
  const today = new Date().toISOString().slice(0, 10);
  const dateValid = date.length > 0;
  const timeValid = time.length > 0;
  const dateLabel = date ? (() => { const d = fromISODate(date); return d ? formatDisplayDate(d) : date; })() : null;
  const timeLabel = time ? (() => { const d = fromHHmm(time); return d ? formatDisplayTime(d) : time; })() : null;
  return (
    <Ask visible={visible} title="Book again?" sub="Same Buddy, same service. Choose a new date and start time." onClose={onClose}>
      <View style={modal.pair}>
        <Pressable accessibilityRole="button" style={({ pressed }) => [modal.pick, pressed && styles.pressed]} onPress={() => setShowDatePicker(true)}>
          <Calendar size={22} strokeWidth={2.3} color={brand.ink} />
          <Text style={[modal.pickText, !date && modal.pickOpen]}>{dateLabel ?? 'Select date'}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={({ pressed }) => [modal.pick, pressed && styles.pressed]} onPress={() => setShowTimePicker(true)}>
          <Clock size={22} strokeWidth={2.3} color={brand.ink} />
          <Text style={[modal.pickText, !time && modal.pickOpen]}>{timeLabel ?? 'Select start time'}</Text>
        </Pressable>
      </View>
      <GlobalCalendarPicker
        visible={showDatePicker}
        mode="single"
        value={date || null}
        minDate={today}
        title="New booking date"
        disabledDates={disabledDates}
        disabledDatesNote="Crossed-out dates are unavailable: this Buddy is away or fully blocked."
        onConfirm={(v) => { setDate(v ?? ''); setShowDatePicker(false); }}
        onCancel={() => setShowDatePicker(false)}
      />
      <GlobalTimePicker
        visible={showTimePicker}
        value={time || null}
        title="Start time"
        onChange={(v) => setTime(v ?? '')}
        onClose={() => setShowTimePicker(false)}
      />
      <SheetFoot style={modal.foot}>
        <SheetButton label="Book" accessibilityState={{ disabled: !(dateValid && timeValid) }} style={!(dateValid && timeValid) && { opacity: 0.45 }}
          onPress={() => {
            if (dateValid && timeValid) { onRebook(date, time); onClose(); }
          }}
        />
        <SheetButton tone="quiet" label="Never mind" onPress={onClose} />
      </SheetFoot>
    </Ask>
  );
}

function CancelModal({ visible, payer, terms, onClose, onConfirm }: { terms?: BuddyBooking['cancelTerms']; visible: boolean; payer: boolean; onClose: () => void; onConfirm: (reason: string) => void }) {
  const [reason, setReason] = useState('');
  const close = () => { setReason(''); onClose(); }; // dropped is dropped; after changed terms the reason stays for the second look
  return (
    <Ask visible={visible} title="Cancel booking?" onClose={close}
      sub={<>We also ask the payment provider to stop any payment that is still open. Until the provider confirms that, a payment that was already started may still go through. {terms?.basis === 'review'
        ? 'A person will review your refund because the service start time is uncertain. A full refund is not guaranteed.'
        : terms?.basis === 'full' ? 'The changed terms qualify you for a full refund. This does not mean the money has been returned yet.'
        : payer ? 'If you cancel before the service starts, any payment collected through the app qualifies for a full refund. Money taken after you cancel is returned automatically. For money you paid before, ask for a refund on this page after you cancel.' : 'The traveler qualifies for a full refund of any payment collected through the app. It is returned without a request, whenever it was paid. If a refund of it failed or the payment was disputed, our support team checks it first.'}</>}
    >
      <DraftInput saved=""
        style={[fieldBox, modal.reason]}
        value={reason}
        onChangeText={setReason}
        placeholder="Reason for cancellation (optional)" accessibilityLabel="Reason for cancellation (optional)"
        placeholderTextColor={color.mute}
        multiline
      />
      <SheetFoot style={modal.foot}>
        <SheetButton tone="danger" label="Cancel booking" onPress={() => onConfirm(reason)} />
        <DraftDismiss accessibilityRole="button" style={({ pressed }) => [modal.keep, pressed && styles.pressed]} onPress={close}>
          <Text style={modal.keepText}>Keep booking</Text>
        </DraftDismiss>
      </SheetFoot>
    </Ask>
  );
}

const DISPUTE_REASONS: { value: DisputeReason; label: string }[] = [
  { value: 'cash_balance_disagreement', label: 'Cash balance disagreement' },
  { value: 'no_show', label: 'Buddy did not show up' },
  { value: 'harassment', label: 'Harassment' },
  { value: 'policy_violation', label: 'Policy violation' },
  { value: 'route_violation', label: 'Route violation' },
  { value: 'other', label: 'Other' },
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
    <Ask visible={visible} title="Open a dispute?" sub="This marks the booking as disputed. Pick the reason that fits best." onClose={() => { if (!submitting) onClose(); }}>
      <View style={modal.reasons}>
        {DISPUTE_REASONS.map(opt => (
          <Pressable accessibilityRole="radio" accessibilityState={{ checked: reason === opt.value }} {...webState({ checked: reason === opt.value }, 'radio')}
            key={opt.value}
            style={({ pressed }) => [modal.reasonRow, reason === opt.value && modal.reasonRowOn, pressed && styles.pressed]}
            onPress={() => setReason(opt.value)}
          >
            <Text style={modal.reasonLabel}>{opt.value === 'no_show' && party === 'buddy' ? 'Traveler did not show up' : opt.label}</Text>
            <RadioMark on={reason === opt.value} />
          </Pressable>
        ))}
      </View>
      <SheetFoot style={modal.foot}>
        <SheetButton label={submitting ? 'Submitting…' : 'Open dispute'} disabled={!reason || submitting} onPress={() => { if (reason) onConfirm(reason); }} />
        <SheetButton tone="quiet" label="Never mind" onPress={onClose} disabled={submitting} />
      </SheetFoot>
    </Ask>
  );
}

/** The booking in its shape while it is read. */
function LoadingBooking() {
  return (
    <View accessible accessibilityLabel="Loading booking" accessibilityState={{ busy: true }} style={[column, styles.loading]}>
      <ShimmerBox width="100%" height={330} borderRadius={corner.card} />
      <ShimmerBox width="52%" height={26} borderRadius={13} />
      <ShimmerBox width="100%" height={170} borderRadius={corner.card} />
      <ShimmerBox width="70%" height={18} borderRadius={9} />
      <Text style={styles.loadingText}>Loading booking…</Text>
    </View>
  );
}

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
  const { inset: barInset, onBarLayout } = useStickyBarInset(82);
  const { bottom } = useSafeAreaInsets();
  const [passHeight, setPassHeight] = useState(400), [passGone, setPassGone] = useState(false);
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
      if (shown.current && isTemporaryFailure(res) && !describeGateRefusal(res.error, res.gate)) { setStale('old'); if (saveCard===true) setCardNotice('Meeting card could not be saved.'); return; }
      setBooking(null);
      setOffline(res.transportFailed===true);
      if(userId && !res.transportFailed && (res.gate || [401,403,404,410].includes(res.httpStatus??0) || ['forbidden','not_found','unauthorized','feature_disabled'].includes(res.error)))
        void forgetMeetingCard(userId,id).catch(()=>{});
      const g = describeGateRefusal(res.error, res.gate);
      if (g) { setLoadGate(g); return; }
      setError(bookingErrorCopy(res.error, "Couldn't load this booking."));
      return;
    }
    setBooking(res.data.booking); setStale(null);
    if(userId && res.data.booking) {
      const saved=await updateMeetingCard(userId,res.data.booking,saveCard===true).catch(()=>false);
      if(generation===reads.current && saveCard===true)setCardNotice(saved?'Meeting card saved on this device.':'Meeting card could not be saved.');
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
    if (booking.cancelTerms?.basis === 'unavailable') Alert.alert('Refund terms unavailable', 'Refresh this booking before cancelling.');
    else if (cancellable(booking)) setCancelReview(booking);
    else Alert.alert('Cannot cancel this booking', 'This booking can no longer be cancelled. Its current status is shown on this page.');
  }, [booking, id]);
  // `intent=add-time`: "Add Time" above the chat with the Buddy opens this page's own window for it.
  const addTimeArrival = useRef(intent === 'add-time');
  useEffect(() => {
    if (!addTimeArrival.current || !booking || booking.id !== id) return;
    addTimeArrival.current = false;
    if (canAddTime(booking)) setAddTimeVisible(true);
    else Alert.alert('Cannot add time', 'This booking can no longer take more time. Its current status is shown on this page.');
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
    Alert.alert('No reply yet', 'It may have gone through. Check this booking before you try again.');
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
      const payment = fresh ? fresh.cancelledPayment : (res.data as { payment?: unknown } | undefined)?.payment, told = buddyCancelledPaymentText(payment), said = ['Your booking has been cancelled.', told].filter(Boolean).join(' ');
      if (told && !buddyPaymentSettled(payment)) Alert.alert('Booking cancelled', said, [{ text: 'OK' }, { text: 'Ask for a refund', onPress: askForRefund }]); else Alert.alert('Booking cancelled', said);
    } else if (res.error === 'review_required' || res.error === 'terms_changed') {
      Alert.alert('Review cancellation again', 'The refund terms changed. Nothing was cancelled. Check the updated terms before deciding.');
      await load();
    } else if (res.error === 'rescue_review_required' || res.error === 'cancel_refused') {
      Alert.alert('Booking still active', bookingErrorCopy(res.error));
      await load();
    } else if (res.error === 'cancel_unconfirmed') {
      Alert.alert('Cancellation not confirmed', 'The request may have gone through. Check the booking before trying again.');
      await load();
    } else if (!await unanswered(res)) {
      Alert.alert('There was a problem', bookingErrorCopy(res.error));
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
      Alert.alert('Dispute opened', 'This booking is now marked as disputed.');
    } else if (res.error === 'no_show_in_progress') {
      Alert.alert(
        'No-show report already open',
        'A no-show report is already open. It will escalate to a dispute automatically.',
      );
    } else if (!await unanswered(res)) {
      Alert.alert('Could not open dispute', disputeErrorMessage(res.error));
    }
  };

  if (loading || loadGate || error || !booking) return (
    <View style={styles.page}>
      <BuddyPageHeader title="Booking" />
      {loading ? <LoadingBooking />
        : loadGate ? <RabGateRefusalState refusal={loadGate} onRetry={load} />
        : <View style={{ flex: 1 }}>
          {offline && <View style={[column, { paddingHorizontal: PAD, paddingTop: 12 }]}><OfflineMeetingCard bookingId={id}/></View>}
          <ErrorState message={error ?? "Couldn't load booking"} onRetry={()=>void load()} />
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


  // The pass: where the booking stands, and the one thing to do now. Whatever stands at the foot is not repeated below.
  const inPlan = planManagedBooking === booking.id;
  const today = booking.timeZone ? appointmentCivilTime(Date.now() / 1000, booking.timeZone).date : toISODate(new Date());
  const moment = bookingMoment(booking, party, today, inPlan);
  const canConfirm = !!booking.quoteVersion && booking.status === 'requested' && !!booking.viewerIsTraveler && !!booking.buddyAccepted && !booking.quoteRetired && !inPlan;
  const canMessage = THREAD_ELIGIBLE_STATUSES.includes(booking.status);
  const canRefund = payer && !['pending', 'requested', 'declined', 'expired'].includes(booking.status);
  const moneyOpen = !!cancelledPayment && !buddyPaymentSettled(booking.cancelledPayment) && !booking.moneyBack;
  const main = canConfirm ? 'confirm' : isActive && party === 'traveler' ? 'session'
    : ['confirmed', 'scheduled'].includes(booking.status) && party !== 'buddy' ? 'message'
    : isCompleted && party !== 'buddy' ? 'again' : canRefund && moneyOpen ? 'refund' : null;
  const leave = () => router.canGoBack() ? router.back() : router.replace('/(rent-a-buddy)/' as any);

  const confirmOffer = async () => {
    if (confirmingOffer) return;
    setConfirmingOffer(true);
    try {
      const result = await appointmentAction(booking, 'confirm');
      if (await unanswered(result)) return;
      if (!result.ok) Alert.alert('Appointment needs review', bookingErrorCopy(result.error));
      await load();
    } finally { setConfirmingOffer(false); }
  };
  const openChat = async () => {
    const threadRes = await getOrCreateBookingThread(id as string);
    if (threadRes.ok && threadRes.data?.threadId) {
      router.push({
        pathname: '/messages/[id]' as any,
        params: {
          id: threadRes.data.threadId,
          threadType: 'rent_buddy_booking',
          contextId: id,
          title: `Booking with ${booking.city}`,
        },
      });
    } else {
      // Never push a user id into /messages/[id] (it expects a THREAD id).
      Alert.alert('Could not open chat', 'Please try again in a moment.');
    }
  };
  const stayInTouch = async () => {
    const res = await optInStayConnected(id as string);
    if (res.ok) Alert.alert('Stay Connected opted in', 'You\'ve opted to keep the chat open. If ' + (party === 'buddy' ? 'your traveler' : 'your Buddy') + ' also opts in, the thread will stay active.');
    else if (noReply(res)) Alert.alert('No reply yet', 'Rumazi did not answer, so this may or may not have been saved. You can press it again: it is only saved once.');
    else Alert.alert(...changeNotice(res, 'There was a problem', 'Could not opt in'));
  };
  const askToReport = () => {
    Alert.alert(
      'Report an issue',
      'Flag this booking for a safety review?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Report',
          style: 'destructive',
          onPress: async () => {
            const res = await reportBooking(id as string, { reason: 'safety_concern' });
            if (res.ok) {
              Alert.alert('Report submitted', 'Our safety team will review this booking.');
            } else if (noReply(res)) {
              Alert.alert('No reply yet', 'Rumazi did not answer, so your report may or may not have arrived. If you send it again, our safety team may see it twice. That does no harm.');
            } else {
              Alert.alert('There was a problem', 'Could not submit report. Please try again.');
            }
          },
        },
      ],
    );
  };
  const messageLabel = party === 'buddy' ? 'Message your traveler' : 'Message your Buddy';
  const tools = (params: Record<string, string>) => router.push({ pathname: '/(rent-a-buddy)/marketplace-tools', params } as any);
  const rare = [
    canAddTime(booking) && <SheetRow key="time" icon={Plus} label="Add time" disabled={!!stale} accessibilityState={{ disabled: !!stale }} onPress={() => setAddTimeVisible(true)} />,
    booking.gapReceipt && booking.viewerIsTraveler && ['cancelled', 'cancelled_by_buddy', 'cancelled_by_traveler'].includes(booking.status)
      && <SheetRow key="gap" icon={RefreshCw} label="Preview brief for a replacement outing" onPress={() => tools({ mode: 'gaps', recovery: booking.id })} />,
    booking.quoteVersion && ['scheduled', 'confirmed', 'in_progress', 'completed'].includes(booking.status)
      && <SheetRow key="introductions" icon={HandCoins} label={booking.viewerIsTraveler ? 'Request a Buddy recommendation' : 'Traveler-requested referrals'} onPress={() => tools({ mode: 'introductions', booking: booking.id })} />,
    booking.status === 'completed' && booking.viewerIsTraveler && (booking.gapReceipt || booking.pilotFeedbackEligible)
      && <SheetRow key="feedback" icon={MessageCircle} label="Share optional outing feedback" onPress={() => tools({ mode: 'feedback', booking: booking.id })} />,
    isCompleted && <SheetRow key="stay" icon={MessageCircle} label="Stay connected" onPress={() => void stayInTouch()} />,
    canRefund && main !== 'refund' && <SheetRow key="refund" icon={RotateCcw} label="Ask for a refund" onPress={askForRefund} />,
    isActive && <SheetRow key="dispute" icon={Flag} danger label="Open a dispute" onPress={() => setDisputeVisible(true)} />,
    isCancellable && (
      <SheetRow key="cancel" icon={booking.cancelTerms?.basis === 'unavailable' ? RefreshCw : X} danger
        label={booking.cancelTerms?.basis === 'unavailable' ? 'Refresh refund terms' : 'Cancel booking'}
        onPress={() => booking.cancelTerms?.basis === 'unavailable' ? void load() : setCancelReview(booking)} />
    ),
  ].filter(Boolean);

  return (
    <View style={styles.page}>
      <PageClock past={passGone} over={passClock(moment.tone)} />
      <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets style={aboveBar(barInset)}
        contentContainerStyle={{ paddingBottom: main || confirmBannerVisible || stale === 'old' ? barInset + 12 : plainInset }}
        showsVerticalScrollIndicator={false}
        onScrollBeginDrag={() => { if (confirmBannerVisible) setConfirmBannerVisible(false); }}
        scrollEventThrottle={100} onScroll={(e) => setPassGone(e.nativeEvent.contentOffset.y > passHeight - 20)}
      >
        <BookingPass moment={moment} status={bookingStatusLabel(booking.status)} city={booking.city} onBack={leave} onHeight={setPassHeight}
          about={[buddyServiceName(booking.category), booking.city].filter(Boolean).join(' · ')}
          facts={[
            { value: formatISODay(booking.bookingDate, 'en-US', { weekday: 'short', month: 'short', day: 'numeric' }), label: booking.startTime ? `Starts ${showClock(booking.startTime, 'numeric')}` : 'No start time' },
            { value: `${booking.durationH}h`, label: 'Duration' },
            { value: String(booking.groupSize), label: 'Group' },
          ]} />
        <View style={column}>

        {/* Money that is still open or due comes before everything else */}
        {cancelledPayment && (
          <View style={buddyPaymentSettled(booking.cancelledPayment) ? styles.first : styles.notice}>
            <Text accessibilityRole={buddyPaymentSettled(booking.cancelledPayment) ? undefined : 'alert'} style={styles.money}>{cancelledPayment}</Text>
          </View>
        )}
        {booking.settlementHold && <View style={styles.notice}><Text style={styles.money}>Payment is on hold. The original quote and any collected amount remain on your receipt.</Text></View>}
        {cashReminder && (
          <View style={styles.cash}>
            <Banknote size={27} strokeWidth={2.2} color={brand.ink} />
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={styles.cashTitle}>Cash balance reminder</Text>
              <Text style={styles.cashText}>
                ${cashBalance.toFixed(2)} is due in cash to {party === 'buddy' ? 'you from your traveler at the end of the meetup.' : 'your Buddy at the end of the meetup. Keep exact change if possible.'}
              </Text>
            </View>
          </View>
        )}

        {/* Session lifecycle: start / complete / confirm / check-in / suggested changes (testing mode, lane tm-rab) */}
        <BookingLifecyclePanel
          booking={booking}
          party={party}
          onChanged={load}
          onOpenDispute={() => setDisputeVisible(true)}
        />

        {!!booking.quoteVersion&&['scheduled','confirmed'].includes(booking.status)&&<ApproachPanel key={booking.id} booking={booking}/>}
        <MeetupBlock city={booking.city} meetingPlace={booking.meetingPlace} asBuddy={party === 'buddy'} over={OVER.has(booking.status)} agreed={!['pending', 'requested', 'declined', 'expired'].includes(booking.status)} />

        {/* The other person */}
        {(party !== 'buddy' || canMessage || booking.status === 'requested') && <Section title={party === 'buddy' ? 'Your traveler' : 'Your Buddy'}>
          {party !== 'buddy' && (
            <Pressable accessibilityRole="button" onPress={() => router.push(`/(rent-a-buddy)/buddy/${booking.buddyId}` as any)} style={({ pressed }) => [styles.who, pressed && styles.pressed]}>
              <Text style={styles.whoText}>View profile</Text>
              <ChevronRight size={23} strokeWidth={2.4} color={brand.ink} />
            </Pressable>
          )}
          {/* Message button: the backend only allows thread creation for the statuses in
              THREAD_ELIGIBLE_STATUSES (mirrors the server's THREAD_ALLOWED_STATUSES list).
              Statuses outside that set never reach the API to avoid dead-end error alerts. */}
          {canMessage ? main === 'message' ? null : <SettingsButton tone="ink" icon={MessageCircle} label={messageLabel} onPress={() => void openChat()} />
            : booking.status === 'requested' ? (
            // Thread is created server-side only after Buddy accepts, so a clear pending state stands here.
            <Line icon={MessageCircle} on={brand.secondary} words={styles.chatLater}>{party === 'buddy' ? 'Chat available after you accept' : 'Chat available after Buddy accepts'}</Line>
          ) : null}
        </Section>}

        {/* Payment summary */}
        <Section title="Payment summary">
          <PriceLine sum label="Booking total" value={`USD ${booking.totalUsd.toFixed(2)}`} />
          {!booking.settlementHold && cashBalance > 0 && <PriceLine label="Cash portion of total" value={`USD ${cashBalance.toFixed(2)}`} quiet={brand.ink} />}
          <Words as="quiet">This summary shows the agreed price. Your payment receipt records any amount collected.</Words>
          {booking.quoteVersion ? (
            <View style={styles.offer}>
              {booking.status === 'requested' && <Words as="strong">{booking.quoteRetired ? 'This offer has changed.' : booking.buddyAccepted ? 'Buddy accepted this offer' : 'Waiting for Buddy acceptance'}</Words>}
              <Words>{formatISODay(booking.bookingDate, 'en-US', { weekday: 'short', month: 'short', day: 'numeric' })} · {booking.startTime ? showClock(booking.startTime, 'numeric') : ''}{booking.timeZone ? ` ${zoneWords(booking.timeZone)}` : ''} · {booking.groupSize} {booking.groupSize === 1 ? 'traveler' : 'travelers'} · USD {booking.totalUsd.toFixed(2)}</Words>
              {booking.settlementTerms && <View>
                <Words>Tip for the Buddy on this booking · USD {(booking.settlementTerms.tipMinor/100).toFixed(2)}</Words>
                {booking.settlementTerms.milestones.map(m=><Words key={m.id}>{m.label} · USD {(m.amountMinor/100).toFixed(2)}</Words>)}
              </View>}
              {booking.startsAt && <Words as="quiet">On this phone's clock: {dayTime(booking.startsAt)}</Words>}
              {booking.status === 'requested' && booking.quoteExpiresAt && <Words as="strong">Offer expires {dayTime(booking.quoteExpiresAt)}</Words>}
            </View>
          ) : null}
        </Section>

        {booking.quoteVersion && booking.viewerIsTraveler && (
          <BookingRecoveryOptions key={[booking.id, booking.status, booking.quoteVersion, booking.generation].join('/')}
            booking={booking} reload={load} />
        )}

        {booking.quoteVersion && booking.viewerIsTraveler !== undefined && ['scheduled','confirmed','cancelled','cancelled_by_buddy','in_progress'].includes(booking.status) && (
          <LateRescuePanel key={booking.id + '/' + booking.generation + '/' + booking.status} booking={booking} reload={load} />
        )}

        {/* Safety panel */}
        {(isActive || booking.status === 'scheduled' || booking.status === 'confirmed') && (
          <SafetyPanel
            open={safetyOpen || isActive}
            onToggle={() => setSafetyOpen(o => !o)}
            onReport={askToReport}
          />
        )}

        {!!booking.quoteVersion && !booking.quoteRetired && ['scheduled','confirmed','in_progress'].includes(booking.status) && <Panel>
          <Words>{cardNotice || 'Stores the latest selected meeting on this device for up to 24 hours.'}</Words>
          <SettingsButton small tone="paper" label="Save as my offline meeting card" onPress={()=>void load(true)}/>
        </Panel>}
        {['confirmed','scheduled','in_progress'].includes(booking.status) &&
          <View style={styles.agenda}><SessionAgendaEditor key={[userId,booking.id,booking.generation].join('/')} id={booking.id} /></View>}
        {booking.quoteVersion && <ServicePlanPanel key={booking.id+'/'+booking.status} booking={booking} reload={load} onManaged={setPlanManagedBooking}/>}

        {/* Notes */}
        {booking.notes && (
          <Section title="Notes">
            <Words as="lead" style={{ fontWeight: '500' }}>{booking.notes}</Words>
          </Section>
        )}

        {(booking.experienceReceipt || booking.gapReceipt) && (
          <View style={styles.terms}>
            {booking.experienceReceipt&&<ProductTerms title="Purchased experience" value={booking.experienceReceipt}/>}
            {booking.gapReceipt&&<ProductTerms title="Accepted outing" value={booking.gapReceipt}/>}
          </View>
        )}
        {['completed','completed_pending_traveler_confirmation','disputed'].includes(booking.status) &&
          <View style={styles.terms}><ServiceReceiptPanel key={booking.id} bookingId={booking.id}/></View>}

        {/* What is done now and then, the most serious last */}
        {rare.length > 0 && (
          <View style={styles.more}>
            <View style={{ paddingHorizontal: PAD }}><Heading style={{ marginBottom: 6 }}>More for this booking</Heading></View>
            {rare}
          </View>
        )}
        </View>
      </FormScrollView>

      {/* At the foot: what just happened, and the one thing to do now */}
      {(main || confirmBannerVisible || stale === 'old') && (
        <View style={[styles.foot, !main && styles.footBare, { paddingBottom: bottom + 12 }]} onLayout={onBarLayout}>
          <View style={column}>
            {confirmBannerVisible && (
              <View style={styles.sent}>
                <CheckCircle size={22} strokeWidth={2.4} color={brand.accent} />
                <Text style={styles.sentText}>Booking request sent.</Text>
                <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" onPress={() => setConfirmBannerVisible(false)} hitSlop={12} style={styles.sentClose}>
                  <X size={20} strokeWidth={2.4} color={brand.paper} />
                </Pressable>
              </View>
            )}
            <StaleNote show={stale === 'old'} onRetry={() => void load()} />
            {main === 'again' && <View style={{ paddingHorizontal: PAD }}><SentCheckNotice check={rebooked} what="booking request" onOpen={(sentId) => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: sentId } })} /></View>}
            {main ? (
              <View style={styles.footButton}>
                {main === 'confirm' ? <SettingsButton tone="main" busy={confirmingOffer} disabled={confirmingOffer} label={confirmingOffer ? 'Confirming…' : 'Confirm appointment'} onPress={() => void confirmOffer()} />
                  : main === 'session' ? <SettingsButton tone="main" label="Open Active Session" onPress={() => router.push({ pathname: '/(rent-a-buddy)/active' as any, params: { bookingId: id } })} />
                  : main === 'message' ? <SettingsButton tone="main" icon={MessageCircle} label={messageLabel} onPress={() => void openChat()} />
                  : main === 'again' ? <SettingsButton tone="main" icon={Calendar} label="Book again" disabled={rebooked.locked} onPress={() => setRebookVisible(true)} />
                  : <SettingsButton tone="main" icon={RotateCcw} label="Ask for a refund" onPress={askForRefund} />}
              </View>
            ) : null}
          </View>
        </View>
      )}

      <AddTimeModal
        visible={addTimeVisible}
        onClose={() => setAddTimeVisible(false)}
        onAdd={(h) => void addTimeOnce(async () => {
          const res = await addExtraTime(id as string, h, booking.durationH);
          if (res.ok) {
            setBooking(prev => prev ? { ...prev, durationH: res.data?.newDurationH ?? prev.durationH + h } : prev);
            Alert.alert('Time added', `${h} hour${h !== 1 ? 's' : ''} added to your session.`);
          } else if (!await unanswered(res)) {
            Alert.alert('There was a problem', bookingErrorCopy(res.error, 'Could not add time')); if (res.error === 'booking_changed') void load();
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
            Alert.alert('No reply yet', 'Your request may have been sent. Check your bookings before you send it again.');
            await rebooked.look(() => findSentBooking({ buddyId: booking.buddyId, bookingDate: date, startTime: time, durationH: booking.durationH, groupSize: booking.groupSize, category: booking.category, packageId: null, tripId: null, notes: booking.notes }, sentAt));
          } else if (!res.ok) {
            // /api/buddy-bookings/:id/rebook is rewritten to the KYC-gated
            // /rent-a-buddy/bookings/:id/rebook, so this path can answer 503
            // verification_unavailable while Rent a Buddy is closed. An Alert
            // is fine here — there is no long form behind it — but the copy
            // must never be the raw code.
            Alert.alert(
              isBookingUnavailable(res.error) ? 'Not available yet' : 'Could not rebook',
              bookingErrorCopy(res.error),
              needsAnotherPlace(res.error) ? [
                { text: 'Not now', style: 'cancel' },
                { text: 'New request', onPress: () => router.push({ pathname: '/(rent-a-buddy)/checkout' as any, params: { buddyId: booking.buddyId } }) },
              ] : undefined,
            );
          } else if (res.data?.bookingId) {
            const newId = res.data.bookingId;
            Alert.alert('Booking requested!', 'Your new booking has been sent to the Buddy for confirmation.', [
              { text: 'View booking', onPress: () => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: newId } }) },
              { text: 'OK' },
            ]);
          } else {
            Alert.alert('Could not rebook', 'Please try again.');
          }
        })}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  loading: { paddingHorizontal: PAD, paddingTop: 12, gap: 18 },
  loadingText: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.secondary },
  first: { paddingHorizontal: PAD, marginTop: 24 },
  notice: { marginHorizontal: PAD, marginTop: 20, borderRadius: corner.card, padding: PAD, backgroundColor: brand.tint },
  money: { fontSize: 18, lineHeight: 26, fontWeight: '600', letterSpacing: -0.35, color: brand.ink },
  cash: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, marginHorizontal: PAD, marginTop: 20, borderRadius: corner.card, padding: PAD, backgroundColor: brand.tint },
  cashTitle: { ...voice.card, color: brand.ink },
  cashText: { fontSize: 17, lineHeight: 24, fontWeight: '600', letterSpacing: -0.3, color: brand.ink },
  who: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 60, borderRadius: 30, paddingHorizontal: 24, paddingVertical: 12, backgroundColor: brand.soft },
  whoText: { fontSize: 18, lineHeight: 24, fontWeight: '800', letterSpacing: -0.45, color: brand.ink, flexShrink: 1 },
  chatLater: { fontSize: 16, lineHeight: 23, fontWeight: '600' },
  offer: { gap: 8, marginTop: 6, borderRadius: corner.card, padding: PAD, backgroundColor: brand.soft },
  agenda: { marginTop: 24, paddingHorizontal: 4 },
  terms: { paddingHorizontal: PAD, marginTop: 40, gap: 14 },
  more: { marginTop: 44 },
  foot: {
    position: 'absolute', bottom: 0, left: 0, right: 0, paddingTop: 12,
    backgroundColor: brand.paper, shadowColor: brand.ink, shadowOpacity: 0.12, shadowRadius: 20, shadowOffset: { width: 0, height: -6 }, elevation: 14,
  },
  footBare: { backgroundColor: 'transparent', shadowOpacity: 0, elevation: 0 },
  footButton: { paddingHorizontal: PAD },
  sent: { flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: PAD, marginBottom: 10, borderRadius: 26, paddingLeft: 18, paddingRight: 6, minHeight: 52, backgroundColor: brand.ink },
  sentText: { ...voice.button, color: brand.paper, flex: 1 },
  sentClose: { width: avatar.s44, height: avatar.s44, alignItems: 'center', justifyContent: 'center' },
});

const map = StyleSheet.create({
  place: { borderRadius: corner.card, padding: 22, gap: 5, backgroundColor: brand.ink },
  placeOpen: { backgroundColor: brand.soft },
  placeHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44, marginBottom: 14 },
  open: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.orange, alignItems: 'center', justifyContent: 'center' },
  placeLabel: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  placeHint: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: '#5E5E65', marginTop: 4 },
  onInk: { color: brand.paper },
  hintOnInk: { color: brand.onInk },
});

const route = StyleSheet.create({
  item: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, paddingVertical: 5 },
  stepNum: { ...displayText(38), letterSpacing: -1.6, color: brand.strong, minWidth: 34, fontVariant: ['tabular-nums'] },
  words: { flex: 1, paddingTop: 3 },
  stepLabel: { fontSize: 18, lineHeight: 24, fontWeight: '700', letterSpacing: -0.4, color: brand.ink },
  stepNote: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: '#5E5E65' },
});

const safety = StyleSheet.create({
  wrap: { marginHorizontal: PAD, marginTop: 40, borderRadius: corner.card, backgroundColor: brand.tint },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 68, paddingHorizontal: PAD, paddingVertical: 14 },
  title: { ...voice.card, color: brand.ink, flex: 1 },
  body: { paddingHorizontal: PAD, paddingBottom: PAD, gap: 12 },
  itemText: { fontSize: 17, lineHeight: 25, fontWeight: '600' },
});

const modal = StyleSheet.create({
  body: { paddingHorizontal: PAD, gap: 16 },
  foot: { paddingHorizontal: 0 },
  stepper: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 8 },
  stepBtn: { width: avatar.s64, height: avatar.s64, borderRadius: avatar.s64 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  stepValue: { color: brand.ink, textAlign: 'center', flexShrink: 1, fontVariant: ['tabular-nums'] },
  pair: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  pick: { flexGrow: 1, flexBasis: 140, minHeight: 104, borderRadius: corner.tile, padding: 16, justifyContent: 'space-between', gap: 12, backgroundColor: brand.soft },
  pickText: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  pickOpen: { color: brand.strong },
  reason: { minHeight: 96, textAlignVertical: 'top' },
  keep: { minHeight: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24, paddingVertical: 12, backgroundColor: brand.ink },
  keepText: { ...voice.button, color: brand.paper, textAlign: 'center' },
  reasons: { gap: 8 },
  reasonRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 58, borderRadius: 29, paddingLeft: 22, paddingRight: 16, paddingVertical: 10, backgroundColor: brand.soft },
  reasonRowOn: { backgroundColor: brand.tint },
  reasonLabel: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink, flex: 1 },
});

import {ProductTerms} from "../../src/components/rentabuddy/ProductTerms"; import { BuddyPageHeader } from '../../src/components/rentabuddy/BuddyPageHeader';
import { appointmentCivilTime, appointmentWords } from '../../src/lib/rentBuddyAppointmentTime';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet, TextInput,
  Alert,
} from 'react-native'; import { Modal } from '../../src/components/ui/Modal.tsx'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx'; import { SAFE_RETURN_CHECK_IN, SAFE_RETURN_CHECK_IN_SUB } from '../../src/lib/buddySafeReturnCopy.ts';
import { makeIdempotencyKey } from '../../src/services/intelCapture';
import { router, useLocalSearchParams } from 'expo-router';
import {
  Shield, CheckCircle, Info, ChevronDown, ChevronUp,
  AlertTriangle, MapPin, CalendarCheck, Calendar, Clock, ChevronRight, Users,
} from 'lucide-react-native';
import { color, space, radius, type as t, shadow, layout, avatar } from '../../src/theme/tokens';
import { TravelLoadingState, TravelErrorState } from '../../src/components/primitives';
import { Stamp } from '../../src/components/ui';
import {
  getBuddyProfile, getBooking, createBooking, checkoutAppointmentOptions, type AppointmentOption, getBuddyBlockedDates,
  classifyBookingRefusal,
  type BuddyBooking, type BuddyProfile, type BuddyPackage, type BuddyCategory, type BuddyBlockedRange,
  type BookingRefusalAction,
} from '../../src/services/rentABuddy';
import { bookingErrorCopy, noReply } from '../../src/services/rentABuddyBookingErrors'; import { findSentBooking } from '../../src/services/rentABuddy'; import { SentCheckNotice, useSentCheck } from '../../src/components/rentabuddy/SentCheck';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { isTemporaryFailure } from '../../src/lib/refreshFailure';
import { useStickyBarInset } from '../../src/hooks/useBottomInset';
import { useOneAtATime } from '../../src/hooks/useOneAtATime';
import { KeyboardSafeScrollView } from '../../src/components/ui/KeyboardSafeView';
import { GlobalCalendarPicker } from '../../src/components/selectors/GlobalCalendarPicker';
import { GlobalTimePicker } from '../../src/components/selectors/GlobalTimePicker';
import { DurationPicker, type DurationOption } from '../../src/components/selectors/DurationPicker';
import {
  fromISODate, fromHHmm, formatDisplayDate, formatDisplayTime, toISODate,
} from '../../src/lib/dateTime/formatters';
import { SmallButton } from '../../src/components/ui/SmallButton.tsx';
import { dayTime } from '../../src/lib/dateTime/dayTime.ts';
import { zoneWords } from '../../src/lib/meetupTime.ts'; import { dollarsText, typedToMinor } from '../../src/lib/currencyDigits.ts';
import { useCriterionNames } from '../../src/hooks/useCriterionNames.ts';
import { EmptyState } from '../../src/components/ui/EmptyState.tsx';
import { useSession } from '../../src/context/SessionContext';

type AsyncStorageStub = { setItem(k: string, v: string): Promise<void>; getItem(k: string): Promise<string | null> };
const getStorage = (): AsyncStorageStub | null => {
  try { return require('@react-native-async-storage/async-storage').default; } catch { return null; }
};
const TUTORIAL_KEY = 'rab_safety_tutorial_shown';

function SafetyTutorialModal({ visible, onAcknowledge }: { visible: boolean; onAcknowledge: () => void }) {
  return (
    <Modal visible={visible} transparent animationType="slide">
      <View style={tut.overlay}>
        <View style={tut.sheet}>
          <View style={tut.iconRow}>
            <Shield size={28} color={color.success} />
          </View>
          <Text style={tut.title}>Before you book</Text>
          <Text style={tut.sub}>Please review these important safety guidelines.</Text>

          <View style={tut.rule}>
            <AlertTriangle size={14} color={color.warn} />
            <View style={{ flex: 1 }}>
              <Text style={tut.ruleTitle}>Not a dating service</Text>
              <Text style={tut.ruleSub}>Rent a Buddy is a social travel companion service. Romantic or sexual expectations are strictly prohibited.</Text>
            </View>
          </View>

          <View style={tut.rule}>
            <AlertTriangle size={14} color={color.warn} />
            <View style={{ flex: 1 }}>
              <Text style={tut.ruleTitle}>No upfront cash payments</Text>
              <Text style={tut.ruleSub}>In-app payment is coming soon. Payment is agreed directly with your Buddy after they confirm your booking — never pay cash to anyone before your session begins.</Text>
            </View>
          </View>

          <View style={tut.rule}>
            <Shield size={14} color={color.success} />
            <View style={{ flex: 1 }}>
              <Text style={tut.ruleTitle}>Safety during the session</Text>
              <Text style={tut.ruleSub}>We can ask you at the end whether you are all right: see Safety preferences in this form. The session has an SOS button.</Text>
            </View>
          </View>

          <Pressable accessibilityRole="button" style={tut.btn} onPress={onAcknowledge}>
            <Text style={tut.btnText}>I understand — continue to book</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const CATEGORIES: { key: BuddyCategory; label: string }[] = [
  { key: 'city', label: 'City Explorer' },
  { key: 'nightlife', label: 'Nightlife Guide' },
  { key: 'language', label: 'Language Bridge' },
  { key: 'shopping', label: 'Shopping Helper' },
  { key: 'arrival', label: 'Airport Arrival' },
  { key: 'content', label: 'Content Creator' },
  { key: 'adventure', label: 'Group Adventures' },
  { key: 'other', label: 'Custom' },
];

const PUBLIC_ZONES = [
  'Main train / central station entrance',
  'Hotel lobby (your accommodation)',
  'Tourist information centre',
  'Main square / city centre',
  'Airport arrivals hall',
  'Museum / gallery main entrance',
  'Public park main gate',
];

const BUDDY_DURATION_OPTIONS: DurationOption[] = [
  { label: '1 h', seconds: 3600 },
  { label: '2 h', seconds: 7200 },
  { label: '3 h', seconds: 10800 },
  { label: '4 h', seconds: 14400 },
  { label: '6 h', seconds: 21600 },
  { label: '8 h', seconds: 28800 },
  { label: '10 h', seconds: 36000 },
  { label: '12 h', seconds: 43200 },
];

// "Safety preferences" has a switch only for what the server does (lib/rentBuddySafeReturn.ts there). Sharing the
// location needs a running Safe Return timer and a contact chosen from it, so the form says where that is done.
// "Public zones only" was no choice: the server refuses a private meeting place in every booking, as the notice
// under "Meetup location" says.
const LONGEST_PLACE = 400; // the server takes no longer one

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={sec.wrap}>
      <Text style={sec.title}>{title}</Text>
      {children}
    </View>
  );
}

function PolicyAccordion() {
  const [open, setOpen] = useState(false);
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} style={pol.box} onPress={() => setOpen(o => !o)}>
      <View style={pol.row}>
        <Info size={14} color={color.deep} />
        <Text style={pol.title}>Cancellation policy</Text>
        {open ? <ChevronUp size={14} color={color.mute} /> : <ChevronDown size={14} color={color.mute} />}
      </View>
      {open && (
        <Text style={pol.body}>
          If you cancel before the service starts, or your Buddy cancels, any payment collected through the app qualifies for a full refund. We also ask the payment provider to stop a payment that is still open. One that was already started may still go through, and money taken after the cancellation is returned automatically. If your Buddy cancels, money you paid before is returned without a request too, unless a refund of it failed or the payment was disputed: then our support team checks it first. If you cancel, ask for money you paid before on the booking's page. If you cancel after the service has started, you can ask there too, and our support team decides. If a direct payment is disputed, contact support.
        </Text>
      )}
    </Pressable>
  );
}

export default function RentABuddyCheckout() {
  const insets = useSafeAreaInsets();
  const { inset: barInset, onBarLayout } = useStickyBarInset();
  const params = useLocalSearchParams<{ buddyId?: string; marketOfferId?:string;previousOuting?:string;gapPreview?:string;marketVersion?:string;marketCity?:string;marketPrice?:string;marketPayment?:string;marketStartsAt?:string;marketServices?:string;marketAddons?:string;marketMessage?:string; tripId?:string; replacesId?:string; rescueId?:string; rescueCash?:string; rescueRevision?:string; expectedQuote?:string; expectedGeneration?:string; exactDigest?:string; exactPriceMinor?:string; exactSourceVersion?:string; publicPlace?:string; exactService?:string; exactDate?:string; exactTime?:string; exactDuration?:string; exactParty?:string; exactFold?:string; packageId?: string; layoverSessionId?: string; bookingStartsAt?: string; bookingEndsBy?: string; timezone?: string }>();
  const buddyId = params.buddyId ?? '';

  const [tip, setTip] = useState('');
  const [milestones, setMilestones] = useState<{label:string; price:string}[]>([]);
  const [priorOffer, setPriorOffer] = useState<BuddyBooking | null>(null);
  const [buddy, setBuddy] = useState<BuddyProfile | null>(null);
  const [selectedPackage, setSelectedPackage] = useState<BuddyPackage | null>(null);
  const [packages, setPackages] = useState<BuddyPackage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const pendingKeys=useRef(new Map<string,string>());
  const criterion = useCriterionNames();
  const [offers, setOffers] = useState<{options: AppointmentOption[]; acceptSafety: boolean} | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const once = useOneAtATime(), sent = useSentCheck(), filed = sent.state?.is === 'sent', forget = sent.clear; // `sent`: a request without a key got no reply

  const [category, setCategory] = useState<BuddyCategory>(params.layoverSessionId ? 'layover' : (params.exactService as BuddyCategory ?? 'city'));
  const [date, setDate] = useState(params.exactDate ?? '');
  const [time, setTime] = useState(params.exactTime ?? '');
  const [timeZone, setTimeZone] = useState(params.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [fold, setFold] = useState<0 | 1 | undefined>(params.exactFold === '1' ? 1 : params.exactFold === '0' ? 0 : undefined);
  const [duration, setDuration] = useState(Number(params.exactDuration) || 2 * 3600);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [showTimePicker, setShowTimePicker] = useState(false);
  const [blockedRanges, setBlockedRanges] = useState<BuddyBlockedRange[]>([]);
  const [groupSize, setGroupSize] = useState(Number(params.exactParty) || 1);
  const { userId } = useSession();
  const [zoneIndex, setZoneIndex] = useState<number | null>(null);
  const [customZone, setCustomZone] = useState(params.publicPlace ?? '');
  const [notes, setNotes] = useState('');
  const [linkTrip,setLinkTrip]=useState(!!params.gapPreview);
  const [policyAccepted, setPolicyAccepted] = useState(false);
  // Goes with the request, whatever it is. Whether it was kept is in the answer, and the person is told when it was not:
  // the booking is there all the same.
  const [safeReturn, setSafeReturn] = useState(true);
  const [tutorialVisible, setTutorialVisible] = useState(false);
  const [pendingBook, setPendingBook] = useState(false);
  // Set when the server refuses because the feature is not open (Rent a Buddy is
  // deliberately closed for launch). Held as state, not shown as an Alert: an
  // alert is dismissed and leaves the user staring at a Book button that cannot
  // work. This is a state of the feature, so it stays on screen.
  const [unavailableReason, setUnavailableReason] = useState<string | null>(null);
  // Set when the server refuses for a reason the traveller can CLEAR — today,
  // only the MVP-mode ID-verification gate. Distinct from `unavailableReason`
  // in both directions: it carries a route to the screen that satisfies it, and
  // it does NOT disable the Book button, because once they have verified they
  // must be able to press it again without rebuilding the whole form.
  // census-trust TV-2a.
  const [actionableRefusal, setActionableRefusal] =
    useState<{ body: string; action: BookingRefusalAction } | null>(null); const [ineligibleRefusal, setIneligibleRefusal] = useState<{ context: string; body: string } | null>(null);
  const ageRequestContext = JSON.stringify([buddy?.id, buddy?.city, buddy?.country, category]); useEffect(() => { if (filed) forget(); /* another time is another booking */ }, [date, time, forget]); // eslint-disable-line react-hooks/exhaustive-deps
  const location = zoneIndex != null ? PUBLIC_ZONES[zoneIndex] : customZone;
  const ineligibleReason = ineligibleRefusal?.context === ageRequestContext ? ineligibleRefusal.body : null; const held = !policyAccepted || submitting || sent.locked || !!unavailableReason || !!ineligibleReason;
  const load = useCallback(async (preferredPackageId?: string) => {
    if (!buddyId) return;
    setLoading(true);
    setError(null);
    const res = await getBuddyProfile(buddyId);
    if (params.replacesId) {
      const previous=await getBooking(params.replacesId);
      if (!previous.ok || !previous.data.booking?.viewerIsTraveler || !previous.data.booking.quoteVersion) {
        setLoading(false); setError('The original appointment could not be read.'); return;
      }
      const b=previous.data.booking;
      if (!['requested', 'declined', 'expired', 'cancelled_by_buddy'].includes(b.status) ||
          (params.expectedQuote !== undefined && String(b.quoteVersion) !== params.expectedQuote) ||
          (params.expectedGeneration !== undefined && String(b.generation) !== params.expectedGeneration)) {
        setLoading(false);
        setError('The appointment changed. Return to the booking to review current offers.');
        return;
      }
      const civil = b.startsAt && b.timeZone ? appointmentCivilTime(Date.parse(b.startsAt) / 1000, b.timeZone) : null;
      setPriorOffer(b); setDate(civil?.date ?? b.bookingDate); setTime(civil?.time ?? b.startTime ?? '');
      setFold(civil?.fold);
      setTimeZone(b.timeZone ?? ''); setDuration(b.durationH*3600); setGroupSize(b.groupSize);
      setCategory(b.category as BuddyCategory); setCustomZone(b.meetingPlace ?? ''); setZoneIndex(null);
    }
    setLoading(false);
    if (!res.ok) { setError(bookingErrorCopy(res.error, 'The Buddy could not be loaded. Please try again.')); return; }
    setBuddy(res.data.buddy);
    setPackages(res.data.packages);
    const packageId = preferredPackageId ?? params.packageId;
    if (packageId) {
      const pkg = res.data.packages.find(p => p.id === packageId);
      if (!pkg) { setSelectedPackage(null); setError("This package is no longer available."); return; }
      setSelectedPackage(pkg);
      setDuration(pkg.durationH * 3600);
      setCategory(pkg.category as BuddyCategory);
    } else if (!params.exactService && !params.layoverSessionId && !params.replacesId) {
      const offered = CATEGORIES.filter(c => res.data.buddy?.categories?.includes(c.key)); // the page starts on 'city'
      if (offered.length > 0) setCategory(chosen => chosen !== 'city' || offered.some(c => c.key === 'city') ? chosen : offered[0].key);
    }
  }, [buddyId, params.packageId, params.replacesId, params.expectedQuote, params.expectedGeneration, params.exactService, params.layoverSessionId]);

  useEffect(() => { load(); }, [load]);

  // Load the buddy's blocked/vacation dates so the picker greys them out.
  useEffect(() => {
    if (!buddyId) return;
    let alive = true;
    getBuddyBlockedDates(buddyId).then((res) => {
      if (alive && res.ok) setBlockedRanges(res.data.blocked ?? []);
    });
    return () => { alive = false; };
  }, [buddyId]);

  // Expand blocked ranges into individual ISO dates (capped at 366 days per range).
  const blockedDates = React.useMemo(() => {
    const out: string[] = [];
    for (const r of blockedRanges) {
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
  }, [blockedRanges]);

  const hourlyRate = buddy?.hourlyRateUsd;
  const bookingPackage = params.layoverSessionId || params.marketOfferId ? null : selectedPackage;
  const durationH = bookingPackage?.durationH ?? duration / 3600;
  const totalUsd = params.marketOfferId ? Number(params.marketPrice)/100 : bookingPackage?.priceUsd ?? (hourlyRate == null ? null : hourlyRate * durationH);
  const reviewedTotalMinor = totalUsd == null ? null : Math.round(totalUsd * 100);
  const reviewedCard = !!time && !params.layoverSessionId && params.rescueCash !== '1' &&
    (!params.marketOfferId || params.marketPayment === 'full_in_app');
  const fixedPrice = !!bookingPackage || !!params.marketOfferId;
  const minor = (amount: string) => typedToMinor(amount, 'USD') ?? -1;
  const settlementTerms = reviewedCard && buddy && reviewedTotalMinor !== null ? {
    buddyId:buddy.id, currency:'USD' as const, serviceMinor:reviewedTotalMinor, tipMinor:minor(tip || '0'),
    milestones:fixedPrice ? milestones.map((m,i)=>({id:'m'+(i+1), label:m.label.trim(), amountMinor:minor(m.price)})) : [],
  } : undefined;
  useEffect(() => { setIneligibleRefusal(null); }, [ageRequestContext]);
  const submitBooking = async (acceptSafety = false, offer?: AppointmentOption) => {
    if (!buddy || reviewedTotalMinor === null || submitting || unavailableReason || ineligibleReason) return; if (sent.locked) return;
    if (settlementTerms && (settlementTerms.tipMinor < 0 || settlementTerms.milestones.some(m=>!m.label || m.amountMinor<0) ||
        (settlementTerms.milestones.length>0 && settlementTerms.milestones.reduce((sum,m)=>sum+m.amountMinor,0)!==reviewedTotalMinor))) {
      Alert.alert('Check the amounts', 'Enter USD amounts to the cent. The named milestones must add up to the service price.');
      return;
    }
    const pinned = params.exactPriceMinor !== undefined || params.exactSourceVersion !== undefined;
    if (pinned && (!params.exactDigest || !time || params.exactPriceMinor !== String(reviewedTotalMinor) ||
        !/^[1-9]\d*$/.test(params.exactSourceVersion ?? '') || (!!offer && String(offer.sourceVersion) !== params.exactSourceVersion))) {
      Alert.alert('Appointment changed', 'Return to the appointment list to review the current time and price.');
      return;
    }
    if(params.marketOfferId && !time){Alert.alert('Choose an exact appointment time');return;}
    setSubmitting(true); setActionableRefusal(null);
    if (time && !params.layoverSessionId && !offer) {
      const result = await checkoutAppointmentOptions({ buddyId: buddy.id, market: params.marketCity ?? buddy.city,
        service: category, meetingPlace: location.trim(), totalMinor: reviewedTotalMinor,
        bookingDate: date, startTime: time, timeZone, fold, durationH, party: groupSize });
      setSubmitting(false);
      const options = result.ok ? result.data.options.filter(o =>
        (!params.exactDigest || o.termsDigest === params.exactDigest) &&
        (!pinned || String(o.sourceVersion) === params.exactSourceVersion)) : [];
      if (!result.ok || !options.length) { if (!result.ok && isTemporaryFailure(result)) Alert.alert('Could not check this appointment', 'Rumazi did not answer, so nothing was sent. Please try again.');
        else Alert.alert('Appointment unavailable', !result.ok && result.error === 'invalid_appointment_time'
          ? 'Check the local time and choose an occurrence if the hour repeats.'
          : 'There is no verified offer for this meeting place, time, party and price.');
        return;
      }
      setOffers({ options, acceptSafety });
      return;
    }
    setOffers(null);
    const material=offer ? JSON.stringify([offer.termsDigest,buddy.id,bookingPackage?.id,reviewedTotalMinor,linkTrip?params.tripId:null,priorOffer?.id,fold,...(settlementTerms ? [settlementTerms] : []),...(params.marketOfferId?[params.marketOfferId,params.marketVersion]:[]),...(params.rescueId ? [params.rescueId,params.rescueRevision] : [])]) : null;
    const storage=getStorage();
    const storageKey='rab-open-'+(material ?? '');
    let openKey:string|undefined;
    if(material) {
      openKey=pendingKeys.current.get(material) || (await storage?.getItem(storageKey).catch(()=>null)) || makeIdempotencyKey('rab');
      pendingKeys.current.set(material,openKey);
      await storage?.setItem(storageKey,openKey).catch(()=>{});
    }
    const asked: Parameters<typeof createBooking>[0] = {
      buddyId: buddy.id,
      packageId: bookingPackage?.id,
      ...(params.marketOfferId && params.marketVersion ? {marketOffer:{id:params.marketOfferId,version:params.marketVersion},paymentMode:params.marketPayment} : {}),
      ...(params.tripId && linkTrip ? {tripId:params.tripId} : {}),
      ...(params.rescueId && params.rescueCash==='1' ? {paymentMode:'deposit_plus_cash'} : {}),
      ...(params.rescueId ? {lateRescue:{offerId:params.rescueId,revision:Number(params.rescueRevision)},tripId:params.tripId} : {}),
      ...(priorOffer ? {replaces:{offerId:priorOffer.id,quoteVersion:priorOffer.quoteVersion!,generation:priorOffer.generation!},
        tripId:priorOffer.tripId ?? undefined} : {}),
      layoverSessionId: params.layoverSessionId,
      bookingDate: date,
      startTime: time || undefined,
      durationH,
      groupSize,
      reviewedTotalMinor,
      ...(settlementTerms ? {settlementTerms} : {}),
      ...(!params.layoverSessionId && time ? { appointmentProtocol: 1 as const, openKey, timeZone, fold, termsDigest: offer?.termsDigest, sourceVersion: offer?.sourceVersion, placeId: offer?.placeId } : {}),
      city: params.marketCity ?? buddy.city,
      countryCode: (buddy as any).country_code ?? (buddy as any).country ?? undefined,
      meetupLocation: location || undefined,
      category: params.layoverSessionId ? 'layover' : category,
      notes: notes || undefined,
      acceptSafety, safeReturnEnabled: safeReturn,
    }, sentAt = Date.now(), res = await createBooking(asked);
    setSubmitting(false);

    if (!res.ok) {
      if (noReply(res)) {
        Alert.alert('No reply yet', openKey
          ? 'Your request may have been sent. You can send this offer again: it will not book twice.'
          : 'Your request may have been sent. Check your bookings before you send it again.'); if (!openKey) await sent.look(() => findSentBooking({ ...asked, packageId: asked.packageId ?? null, tripId: asked.tripId ?? null, notes: params.layoverSessionId ? undefined : asked.notes ?? null /* the server adds the meeting place to those of a layover */ }, sentAt));
        return;
      }
      if (res.error === 'invalid_appointment_time') {
        Alert.alert('Check the meeting time', 'Choose a future time in the meeting time zone. For a repeated clock hour, select the first or second occurrence.');
        return;
      }
      if (res.error === 'booking_terms_changed') {
        await load(selectedPackage?.id);
        Alert.alert('Review updated booking', 'The booking details changed. Check the current terms before sending a new request.');
        return;
      }
      // The three-way decision lives in `rentABuddyBookingErrors.ts` and is
      // pinned there, because its ORDER is the behaviour: the ACTIONABLE class
      // has to beat both of the others, or the one refusal a person can do
      // something about gets reported as one they cannot. This arm used to
      // answer the ID-verification gate with "Something went wrong on our side
      // … Please try again" — untrue three times over, and dismissible.
      const refusal = classifyBookingRefusal(res.error);
      if (refusal.kind === 'actionable') {
        setActionableRefusal({ body: refusal.body, action: refusal.action });
        return;
      }
      if (refusal.kind === 'unavailable') {
        setUnavailableReason(refusal.body);
        return;
      }
      if (refusal.kind === 'ineligible') { setIneligibleRefusal({ context: ageRequestContext, body: refusal.body }); return; } // census-trust §31 (TV-5b)
      // Genuine failure — routed through the classifier so no raw error code can reach the user.
      Alert.alert('Booking failed', refusal.body);
      return;
    }
    const bookingId = res.data.booking?.id;
    if (bookingId) {
      if (material) {pendingKeys.current.delete(material);await storage?.setItem(storageKey,'').catch(()=>{});} const lost = whatWasNotKept(asked, res.data); if (lost) Alert.alert('Not everything was saved', `Your booking request was sent. ${lost}`);
      router.replace({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: bookingId, fromCheckout: '1' } });
    }
  };

  const handleBook = async () => {
    if (!buddy || !policyAccepted || submitting || unavailableReason || ineligibleReason) return;
    if (!date.trim()) { Alert.alert('Missing date', 'Please select a booking date.'); return; } if (params.layoverSessionId && !time) { Alert.alert('Missing start time', 'Choose a start time in the airport’s local time.'); return; }
    if (blockedDates.includes(date)) {
      Alert.alert('Date unavailable', 'This Buddy is not available on that date. Please pick another date.');
      return;
    }
    if (!location.trim()) { Alert.alert('Missing location', 'Please enter a meetup location.'); return; }

    const storage = getStorage();
    if (storage) {
      const shown = await storage.getItem(TUTORIAL_KEY).catch(() => null);
      if (!shown) {
        setTutorialVisible(true);
        setPendingBook(true);
        return;
      }
    }
    await submitBooking(false);
  };

  // The server refuses this at the very end; say it before anything is filled in.
  if (!loading && !error && buddy && userId && buddy.userId === userId) return (
    <View style={styles.page}>
      <BuddyPageHeader title="Book a Buddy" />
      <EmptyState icon={Users} title="This is your own profile" description="You cannot book yourself as a Buddy."
        primaryAction={{ label: 'Open your Buddy dashboard', onPress: () => router.replace('/(rent-a-buddy)/buddy-dashboard' as any) }} />
    </View>
  );

  if (loading || error || !buddy) return (
    <View style={styles.page}>
      <BuddyPageHeader title="Book a Buddy" />
      {loading ? <TravelLoadingState label="Loading…" />
        : <View style={{ paddingTop: space.lg }}><TravelErrorState title="Couldn't load" sub={error ?? undefined} onRetry={() => load(selectedPackage?.id)} /></View>}
    </View>
  );

  return (
    <KeyboardSafeScrollView style={styles.page}>
      <BuddyPageHeader title="Book a Buddy" />

      <FormScrollView contentContainerStyle={{ paddingBottom: barInset }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        {/* Feature-closed banner — persistent, above the form. */}
        {unavailableReason && (
          <View style={styles.unavailableBanner} accessibilityRole="alert" testID="booking-unavailable-banner">
            <Info size={15} color={color.deep} />
            <View style={{ flex: 1 }}>
              <Text style={styles.unavailableTitle}>Not available yet</Text>
              <Text style={styles.unavailableBody}>{unavailableReason}</Text>
            </View>
          </View>
        )}

        {/* The gate the traveller can clear — persistent, and it carries the way out. */}
        {actionableRefusal && (
          <View style={styles.unavailableBanner} accessibilityRole="alert" testID="booking-action-banner">
            <Shield size={15} color={color.deep} />
            <View style={{ flex: 1 }}>
              <Text style={styles.unavailableTitle}>Verification needed</Text>
              <Text style={styles.unavailableBody}>{actionableRefusal.body}</Text>
              <Pressable
                style={({ pressed }) => [styles.refusalActionBtn, pressed && { opacity: layout.pressedOpacity }]}
                onPress={() => router.push(actionableRefusal.action.route as any)}
                accessibilityRole="button"
                testID="booking-action-btn"
              >
                <Text style={styles.refusalActionText}>{actionableRefusal.action.label}</Text>
                <ChevronRight size={14} color={color.onInk} />
              </Pressable>
            </View>
          </View>
        )}

        {/* census-trust §31 (TV-5b): a requirement this account does not meet — an
            age refusal. Persistent, with no action and no retry: no screen clears
            it and trying again changes nothing. */}
        {ineligibleReason && (
          <View style={styles.unavailableBanner} accessibilityRole="alert" testID="booking-ineligible-banner">
            <Info size={15} color={color.deep} />
            <View style={{ flex: 1 }}>
              <Text style={styles.unavailableTitle}>Age requirement</Text>
              <Text style={styles.unavailableBody}>{ineligibleReason}</Text>
            </View>
          </View>
        )}

        {/* Buddy summary */}
        <View style={styles.buddyRow}>
          <View style={styles.buddyAvatar}>
            <Text style={styles.buddyInitial}>{buddy.displayName?.[0]?.toUpperCase() ?? '?'}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.buddyName}>{buddy.displayName ?? 'Local Buddy'}</Text>
            <Text style={styles.buddyCity}>{buddy.city}{buddy.country ? `, ${buddy.country}` : ''}</Text>
          </View>
          {buddy.verified && (
            <View style={styles.verifiedPill}>
              <CheckCircle size={12} color={color.success} />
              <Text style={styles.verifiedText}>Verified</Text>
            </View>
          )}
        </View>

        {/* Package selector */}
        {!params.layoverSessionId && packages.length > 0 && (
          <Section title="Package">
            <View style={styles.pkgList}>
              <Pressable accessibilityRole="button" accessibilityState={{ selected: !selectedPackage }}
                style={[styles.pkgOption, !selectedPackage && styles.pkgOptionActive]}
                onPress={() => { setSelectedPackage(null); }}
              >
                <Text style={[styles.pkgOptionText, !selectedPackage && styles.pkgOptionTextActive]}>{hourlyRate == null ? 'Hourly price unavailable' : `Hourly rate (${dollarsText(hourlyRate)}/hr)`}</Text>
              </Pressable>
              {packages.map(pkg => (
                <Pressable accessibilityRole="button" accessibilityState={{ selected: selectedPackage?.id === pkg.id }}
                  key={pkg.id}
                  style={[styles.pkgOption, selectedPackage?.id === pkg.id && styles.pkgOptionActive]}
                  onPress={() => { setSelectedPackage(pkg); setDuration(pkg.durationH * 3600); setCategory(pkg.category as BuddyCategory); }}
                >
                  <Text style={[styles.pkgOptionText, selectedPackage?.id === pkg.id && styles.pkgOptionTextActive]}>
                    {pkg.title} · {dollarsText(pkg.priceUsd)} · {pkg.durationH}h
                  </Text>
                </Pressable>
              ))}
            </View>
          </Section>
        )}

        {/* Category */}
        {!params.layoverSessionId && !selectedPackage && (
          <Section title="Type of experience">
            <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.sm, paddingVertical: space.xs }}>
              {/* What this Buddy offers, and a wish of one's own; a Buddy without a list leaves the choice open. */}
              {CATEGORIES.filter(c => !buddy.categories?.length || buddy.categories.includes(c.key) || c.key === 'other' || c.key === category).map(c => (
                <Pressable accessibilityRole="button" accessibilityState={{ selected: category === c.key }}
                  key={c.key}
                  style={[styles.catChip, category === c.key && styles.catChipActive]}
                  onPress={() => setCategory(c.key)}
                >
                  <Text style={[styles.catChipText, category === c.key && styles.catChipTextActive]}>{c.label}</Text>
                </Pressable>
              ))}
            </ScrollView>
          </Section>
        )}

        {params.previousOuting && <ProductTerms title="Previously accepted outing" value={params.previousOuting}/>}
        {params.gapPreview && <ProductTerms value={params.gapPreview} title="Outing and firm return" />}
        {params.marketOfferId && <Section title="Marketplace proposal">
          {!!params.marketStartsAt && <Text>Proposed start · {dayTime(params.marketStartsAt)}</Text>}
          {!!params.marketMessage && <Text>{params.marketMessage}</Text>}
          {!!params.marketServices && <ProductTerms value={params.marketServices} title="Included services" />}
          {!!params.marketAddons && <ProductTerms value={params.marketAddons} title="Offered add-ons" />}
          <Text>Payment · {params.marketPayment==='full_in_app'?'In app':'Cash balance'}</Text>
        </Section>}
        {params.layoverSessionId ? <Section title="Layover specialist"><Text testID="layover-booking-window">{layoverBookingWindowCopy(params.bookingStartsAt, params.bookingEndsBy, params.timezone)} Your chosen slot will be checked again before booking. Choose a public meeting place.</Text></Section> : null}
        {bookingPackage?.studioContent && <ProductTerms value={bookingPackage.studioContent} title={`Experience edition ${bookingPackage.studioEdition}`} />}
        <Section title="Date & time">
          <View style={styles.row}>
            <View style={[styles.inputWrap, { flex: 1 }]}>
              <Text style={styles.inputLabel}>Date</Text>
              <Pressable accessibilityRole="button"
                style={[styles.input, styles.inputTrigger]}
                onPress={() => setShowDatePicker(true)}
              >
                <Calendar size={14} color={date ? color.ink : color.haze} />
                <Text style={date ? styles.inputTriggerText : styles.inputPlaceholder} numberOfLines={1}>
                  {date ? formatDisplayDate(fromISODate(date) ?? new Date()) : 'Select date'}
                </Text>
              </Pressable>
            </View>
            <View style={[styles.inputWrap, { flex: 1 }]}>
              <Text style={styles.inputLabel}>{params.layoverSessionId ? `Start time (${params.timezone ?? 'airport local time'})` : 'Start time (optional)'}</Text>
              <Pressable accessibilityRole="button"
                style={[styles.input, styles.inputTrigger]}
                onPress={() => setShowTimePicker(true)}
              >
                <Clock size={14} color={time ? color.ink : color.haze} />
                <Text style={time ? styles.inputTriggerText : styles.inputPlaceholder} numberOfLines={1}>
                  {time ? (fromHHmm(time) ? formatDisplayTime(fromHHmm(time)!) : time) : 'Select (optional)'}
                </Text>
              </Pressable>
            </View>
          </View>
        </Section>

        {!!time && !params.layoverSessionId && (
          <Section title="Meeting time zone">
            <TextInput style={styles.input} accessibilityLabel="Meeting time zone" value={timeZone}
              autoCapitalize="none" autoCorrect={false} onChangeText={setTimeZone} />
            <Text style={styles.inputLabel}>For a repeated hour when clocks change</Text>
            <View style={{ flexDirection: 'row', gap: space.sm }}>
              {(['First occurrence', 'Second occurrence'] as const).map((label, i) => (
                <Pressable key={label} accessibilityRole="radio" accessibilityState={{ checked: fold === i }}
                  style={[styles.pkgOption, fold === i && styles.pkgOptionActive]} onPress={() => setFold(i as 0 | 1)}>
                  <Text style={styles.pkgOptionText}>{label}</Text>
                </Pressable>
              ))}
            </View>
          </Section>
        )}

        {params.tripId && time && !priorOffer && !params.rescueId && <Pressable style={styles.pkgOption} accessibilityRole="checkbox"
          accessibilityState={{checked:linkTrip}} disabled={!!params.gapPreview} onPress={()=>setLinkTrip(v=>!v)}>
          <Text>{linkTrip?'✓ ':''}Link the service time and booking status to my trip after confirmation</Text>
        </Pressable>}

        {/* Duration */}
        {!selectedPackage && (
          <Section title="Duration">
            <DurationPicker
              showChips
              visible={true}
              value={duration}
              onChange={(s) => { if (s != null) setDuration(s); }}
              onClose={() => {}}
              options={BUDDY_DURATION_OPTIONS}
            />
          </Section>
        )}

        {/* Group size */}
        <Section title="Group size">
          <View style={styles.stepper}>
            <Pressable accessibilityRole="button" accessibilityLabel="One person less" style={styles.stepBtn} hitSlop={2} onPress={() => setGroupSize(g => Math.max(1, g - 1))}>
              <Text style={styles.stepBtnText}>−</Text>
            </Pressable>
            <Text style={styles.stepValue}>{groupSize} person{groupSize !== 1 ? 's' : ''}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="One person more" style={styles.stepBtn} hitSlop={2} onPress={() => setGroupSize(g => Math.min(20, g + 1))}>
              <Text style={styles.stepBtnText}>+</Text>
            </Pressable>
          </View>
        </Section>

        {/* Meetup location */}
        <Section title="Meetup location">
          <View style={styles.locationNotice}>
            <Shield size={13} color={color.success} />
            <Text style={styles.locationNoticeText}>All initial meetups must be in public, accessible locations.</Text>
          </View>
          <Text style={[styles.inputLabel, { marginTop: space.sm }]}>Suggested public zones</Text>
          {PUBLIC_ZONES.map((zone, i) => (
            <Pressable accessibilityRole="button" accessibilityState={{ selected: zoneIndex === i }}
              key={zone}
              style={[styles.zoneOption, zoneIndex === i && styles.zoneOptionActive]}
              onPress={() => { setZoneIndex(i); setCustomZone(''); }}
            >
              <MapPin size={12} color={zoneIndex === i ? color.signal : color.mute} />
              <Text style={[styles.zoneOptionText, zoneIndex === i && styles.zoneOptionTextActive]}>{zone}</Text>
              {zoneIndex === i && <CheckCircle size={14} color={color.signal} />}
            </Pressable>
          ))}
          <Text style={[styles.inputLabel, { marginTop: space.md }]}>Or describe a specific spot</Text>
          <TextInput
            style={styles.input}
            value={customZone}
            onChangeText={v => { setCustomZone(v); setZoneIndex(null); }} maxLength={LONGEST_PLACE}
            placeholder="e.g. Louvre main entrance, near the pyramid" accessibilityLabel="Describe a specific spot"
            placeholderTextColor={color.mute}
          />
        </Section>

        {/* Safety preferences */}
        <Section title="Safety preferences">
          <Pressable
            style={styles.safePrefRow}
            accessibilityRole="switch"
            accessibilityState={{ checked: safeReturn }}
            onPress={() => setSafeReturn(on => !on)}
            testID="checkout-safe-return"
          >
            <View style={{ flex: 1 }}>
              <Text style={styles.safePrefLabel}>{SAFE_RETURN_CHECK_IN}</Text>
              <Text style={styles.safePrefSub}>{SAFE_RETURN_CHECK_IN_SUB}{time ? '' : ' Without a start time it counts from when your Buddy starts the session in the app.'}</Text>
            </View>
            <View style={[styles.safeToggle, safeReturn && styles.safeToggleOn]}>
              <Text style={[styles.safeToggleText, safeReturn && styles.safeToggleTextOn]}>{safeReturn ? 'ON' : 'OFF'}</Text>
            </View>
          </Pressable>
          <View style={styles.safePrefRow} testID="checkout-share-location-help">
            <View style={{ flex: 1 }}>
              <Text style={styles.safePrefLabel}>Want to share your location?</Text>
              <Text style={styles.safePrefSub}>You do this when you meet, not here. Open the session, and in its Safety panel tap Choose next to “Share location with Trusted Circle”. It needs a Safe Return timer with “Share my approximate area”, which you can start from there.</Text>
            </View>
          </View>
        </Section>

        {/* Notes */}
        <Section title="Notes (optional)">
          <TextInput
            style={[styles.input, styles.notesInput]}
            value={notes}
            onChangeText={setNotes}
            placeholder="Tell your Buddy what you're hoping to experience…" accessibilityLabel="Notes (optional)"
            placeholderTextColor={color.mute}
            multiline
            numberOfLines={3}
          />
        </Section>

        {reviewedCard && <Section title="Payment terms">
          <Text>Tip for {buddy.displayName || 'your Buddy'} (USD)</Text>
          <TextInput style={styles.input} accessibilityLabel="Designated tip in USD" keyboardType="decimal-pad" value={tip} onChangeText={setTip} placeholder="0.00" />
          {fixedPrice && <>
            {milestones.map((m,i)=><View key={i}>
              <TextInput style={styles.input} accessibilityLabel={`Milestone ${i+1} name`} placeholder="Service milestone" maxLength={120} value={m.label}
                onChangeText={label=>setMilestones(rows=>rows.map((r,n)=>i===n?{...r,label}:r))} />
              <TextInput style={styles.input} accessibilityLabel={`Milestone ${i+1} price in USD`} placeholder="USD" keyboardType="decimal-pad" value={m.price}
                onChangeText={price=>setMilestones(rows=>rows.map((r,n)=>i===n?{...r,price}:r))} />
              <SmallButton label={`Remove milestone ${i+1}`} onPress={()=>setMilestones(rows=>rows.filter((_,n)=>n!==i))}/>
            </View>)}
            {milestones.length<32 && <SmallButton label="Add a priced milestone" onPress={()=>setMilestones(rows=>[...rows,{label:'',price:''}])}/>}
          </>}
        </Section>}
        <Section title="Booking total">
          <Text style={styles.pkgOptionText}>{reviewedTotalMinor === null ? 'Price unavailable' : `USD ${(reviewedTotalMinor / 100).toFixed(2)} for your group`}</Text>
        </Section>

        {/* Payment explanation */}
        <View style={[styles.paymentNotice, { marginHorizontal: space.lg, marginTop: space.xl }]}>
          <Info size={13} color={color.deep} />
          <Text style={styles.paymentNoticeText}>
            Sending a booking request does not collect payment. Review the full party price before you confirm.
          </Text>
        </View>

        {/* Notice */}
        <View style={styles.confirmNotice}>
          <AlertTriangle size={14} color={color.warn} />
          <Text style={styles.confirmNoticeText}>
            {time && !params.layoverSessionId ? 'Your Buddy reviews the offer first. Return to this booking to confirm the appointment after they accept.' : 'Your request is sent to the Buddy for review. Booking is confirmed only after they accept.'}
          </Text>
        </View>

        {/* Cancellation policy */}
        <View style={{ paddingHorizontal: space.lg, marginTop: space.sm }}>
          <PolicyAccordion />
        </View>

        {/* Legal disclaimer */}
        <View style={styles.legalDisclaimer}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.xs, marginBottom: space.xs }}>
            <Shield size={13} color={color.mute} />
            <Text style={styles.legalTitle}>Community Companionship Only</Text>
          </View>
          <Text style={styles.legalBody}>
            Rent a Buddy is a local guide and travel companionship service only. It is{' '}
            <Text style={{ fontWeight: '700' }}>not</Text> a dating, escort, adult-service, romantic,
            or sexual-service platform. All meetups begin at public locations. In an emergency, call
            local services immediately (112 / 911 / 999).
          </Text>
        </View>

        {/* Policy checkbox */}
        <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: policyAccepted }}
          style={styles.policyRow}
          onPress={() => setPolicyAccepted(v => !v)}
        >
          <View style={[styles.checkbox, policyAccepted && styles.checkboxChecked]}>
            {policyAccepted && <Text style={styles.checkmark}>✓</Text>}
          </View>
          <Text style={styles.policyText}>
            I confirm this booking is for cultural, social, or practical travel support only. This platform does not facilitate dating or adult services.
          </Text>
        </Pressable>
      </FormScrollView>

      {/* Confirm button */}
      <View style={[styles.stickyBottom, { paddingBottom: insets.bottom + space.md }]} onLayout={onBarLayout}>
        <SentCheckNotice check={sent} what="booking request" onOpen={(id, sure) => router[sure ? 'replace' : 'push']({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id } })} />
        <Pressable accessibilityRole="button"
          style={({ pressed }) => [
            styles.confirmBtn,
            held && styles.confirmBtnDisabled,
            pressed && { opacity: layout.pressedOpacity },
          ]}
          onPress={() => void once(handleBook)}
          disabled={held || reviewedTotalMinor === null}
          testID="checkout-confirm-btn"
        >
          <CalendarCheck size={16} color={held ? color.mute : color.onInk} />
          <Text style={[styles.confirmBtnText, held && { color: color.mute }]}>
            {unavailableReason
              ? 'Not available yet'
              : ineligibleReason ? 'Age requirement not met' : submitting ? 'Sending request…' : 'Request Booking'}
          </Text>
        </Pressable>
      </View>

      <GlobalCalendarPicker
        visible={showDatePicker}
        mode="single"
        value={date || null}
        allowPast={false}
        disabledDates={blockedDates}
        disabledDatesNote="Crossed-out dates are unavailable — this Buddy is away or fully blocked."
        onConfirm={(v) => { setDate(v ?? ''); setShowDatePicker(false); }}
        onCancel={() => setShowDatePicker(false)}
        title="Select booking date"
      />
      <GlobalTimePicker
        visible={showTimePicker}
        value={time || null}
        allowClear
        onChange={(v) => { setTime(v ?? ''); setShowTimePicker(false); }}
        onClose={() => setShowTimePicker(false)}
        title="Select start time"
      />

      <Modal visible={offers !== null} onRequestClose={() => setOffers(null)} animationType="slide">
        <ScrollView contentContainerStyle={{ padding: space.lg, paddingTop: insets.top + space.lg }}>
          <Text style={styles.headerTitle}>Review appointment offer</Text>
          {(offers?.options ?? []).map(option => (
            <View key={option.termsDigest} style={{ paddingVertical: space.md, gap: space.sm }}>
              <Text style={styles.inputLabel}>{option.meetingPlace} · {appointmentWords({ date, time }, timeZone)}</Text>
              <Text>{option.startsAt ? `On this phone's clock: ${dayTime(option.startsAt)}` : null}</Text>
              <Text>{durationH} {Number(durationH) === 1 ? 'hour' : 'hours'} · {groupSize} {Number(groupSize) === 1 ? 'traveler' : 'travelers'} · USD {totalUsd?.toFixed(2)}</Text>
              {settlementTerms && <Text>Designated tip for {buddy.displayName || 'your Buddy'} · USD {(settlementTerms.tipMinor/100).toFixed(2)}</Text>}
              {settlementTerms?.milestones.map(m=><Text key={m.id}>{m.label} · USD {(m.amountMinor/100).toFixed(2)}</Text>)}
              <Text>Service radius {option.radiusM / 1000} km{option.requireEta ? ' · Verified arrival required' : ''}</Text>
              {option.budgetMinor !== null && <Text>Budget USD {(option.budgetMinor/100).toFixed(2)}</Text>}
              {Object.entries(option.required).map(([key,level]) => <Text key={key}>Required: {criterion.wish(key, level)}</Text>)}
              {Object.entries(option.preferred).map(([key,level]) => <Text key={key}>Preferred: {criterion.wish(key, level)}</Text>)}
              <Pressable accessibilityRole="button" style={styles.pkgOption} disabled={submitting}
                onPress={() => void once(() => submitBooking(offers!.acceptSafety,option))}>
                <Text style={styles.pkgOptionText}>Request this offer</Text>
              </Pressable>
            </View>
          ))}
          <Pressable accessibilityRole="button" style={styles.pkgOption} onPress={() => setOffers(null)}><Text>Edit appointment</Text></Pressable>
        </ScrollView>
      </Modal>
      <SafetyTutorialModal
        visible={tutorialVisible}
        onAcknowledge={async () => {
          setTutorialVisible(false);
          const storage = getStorage();
          if (storage) await storage.setItem(TUTORIAL_KEY, '1').catch(() => {});
          if (pendingBook) {
            setPendingBook(false);
            // acceptSafety=true records first_booking_safety_acknowledged_at server-side
            await once(() => submitBooking(true));
          }
        }}
      />
    </KeyboardSafeScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.paper },
  headerTitle: { ...t.heading, color: color.ink },
  unavailableBanner: {
    flexDirection: 'row', alignItems: 'flex-start', gap: space.sm,
    marginHorizontal: space.lg, marginTop: space.md,
    backgroundColor: '#EBF0FF', borderRadius: radius.md,
    padding: space.md, borderWidth: 1, borderColor: color.deep,
  },
  unavailableTitle: { ...t.bodyStrong, color: color.deep, marginBottom: 2 },
  unavailableBody: { ...t.small, color: color.deep, lineHeight: 18 },
  refusalActionBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    alignSelf: 'flex-start', marginTop: space.sm,
    paddingVertical: space.sm, paddingHorizontal: space.md,
    backgroundColor: color.deep, borderRadius: radius.sm,
  },
  refusalActionText: { ...t.small, fontWeight: '700', color: color.onInk },
  buddyRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    padding: space.lg, backgroundColor: color.paperRaised,
    borderBottomWidth: 1, borderBottomColor: color.haze,
  },
  buddyAvatar: {
    width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2,
    backgroundColor: color.deep, alignItems: 'center', justifyContent: 'center',
  },
  buddyInitial: { fontSize: 20, fontWeight: '700', color: color.onInk },
  buddyName: { ...t.bodyStrong, color: color.ink },
  buddyCity: { ...t.small, color: color.mute },
  verifiedPill: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#EEF8F3', borderRadius: 999, paddingHorizontal: space.sm, paddingVertical: 4 },
  verifiedText: { fontSize: 10, fontWeight: '700', color: color.success, fontFamily: 'Courier' },
  pkgList: { gap: space.sm, marginTop: space.xs },
  pkgOption: {
    borderRadius: radius.md, borderWidth: 1.5, borderColor: color.haze,
    padding: space.md, backgroundColor: color.paperRaised,
  },
  pkgOptionActive: { borderColor: color.signal, backgroundColor: '#FFF0ED' },
  pkgOptionText: { ...t.body, color: color.ink },
  pkgOptionTextActive: { color: color.signal, fontWeight: '700' },
  catChip: { paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  catChipActive: { backgroundColor: color.signal, borderColor: color.signal },
  catChipText: { ...t.small, fontWeight: '600', color: color.ink },
  catChipTextActive: { color: color.onInk },
  row: { flexDirection: 'row', gap: space.md },
  inputWrap: {},
  inputLabel: { ...t.small, fontWeight: '600', color: color.mute, marginBottom: 4 },
  input: {
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze,
    paddingHorizontal: space.md, paddingVertical: space.sm,
    ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink,
  },
  notesInput: { height: 80, textAlignVertical: 'top' },
  inputTrigger: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 44 },
  inputTriggerText: { ...t.body, color: color.ink, flex: 1 },
  inputPlaceholder: { ...t.body, color: color.mute, flex: 1 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: space.lg },
  stepBtn: {
    width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2,
    borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised,
    alignItems: 'center', justifyContent: 'center',
  },
  stepBtnText: { fontSize: 20, color: color.ink, fontWeight: '600' },
  stepValue: { ...t.bodyStrong, color: color.ink, minWidth: 80, textAlign: 'center' },
  locationNotice: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: '#EEF8F3', borderRadius: radius.sm, padding: space.sm,
  },
  locationNoticeText: { ...t.small, color: color.success, flex: 1 },
  zoneOption: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    borderRadius: radius.sm, borderWidth: 1, borderColor: color.haze,
    backgroundColor: color.paperRaised, padding: space.sm, marginBottom: space.xs,
  },
  zoneOptionActive: { borderColor: color.signal, backgroundColor: '#FFF0ED' },
  zoneOptionText: { ...t.small, color: color.ink, flex: 1 },
  zoneOptionTextActive: { color: color.signal, fontWeight: '700' },
  safePrefRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: color.haze,
  },
  safePrefLabel: { ...t.bodyStrong, color: color.ink },
  safePrefSub: { ...t.small, color: color.mute, marginTop: 2, lineHeight: 16 },
  safeToggle: {
    borderRadius: 999, paddingHorizontal: space.sm, paddingVertical: 4,
    borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised,
  },
  safeToggleOn: { backgroundColor: color.success, borderColor: color.success },
  safeToggleText: { fontSize: 9, fontWeight: '800', color: color.mute, fontFamily: 'Courier', letterSpacing: 0.5 },
  safeToggleTextOn: { color: '#fff' },
  paymentNotice: {
    flexDirection: 'row', alignItems: 'flex-start', gap: space.sm,
    marginTop: space.md, backgroundColor: '#EBF0FF', borderRadius: radius.md,
    padding: space.md, borderWidth: 1, borderColor: color.deep,
  },
  paymentNoticeText: { ...t.small, color: color.deep, flex: 1, lineHeight: 18 },
  confirmNotice: {
    flexDirection: 'row', alignItems: 'flex-start', gap: space.sm,
    marginHorizontal: space.lg, marginTop: space.md,
    backgroundColor: '#FFF8ED', borderRadius: radius.md, padding: space.md,
    borderWidth: 1, borderColor: color.warn,
  },
  confirmNoticeText: { ...t.small, color: color.warn, flex: 1, lineHeight: 18 },
  legalDisclaimer: {
    marginHorizontal: space.lg, marginTop: space.lg,
    backgroundColor: '#F7F7F7', borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, padding: space.md,
  },
  legalTitle: { ...t.small, fontWeight: '700', color: color.ink, letterSpacing: 0.2 },
  legalBody: { ...t.small, color: color.mute, lineHeight: 18 },
  policyRow: {
    flexDirection: 'row', alignItems: 'flex-start', gap: space.md,
    marginHorizontal: space.lg, marginTop: space.lg,
  },
  checkbox: {
    width: 22, height: 22, borderRadius: 6, borderWidth: 1.5,
    borderColor: color.haze, backgroundColor: color.paperRaised,
    alignItems: 'center', justifyContent: 'center',
  },
  checkboxChecked: { backgroundColor: color.signal, borderColor: color.signal },
  checkmark: { color: '#fff', fontWeight: '700', fontSize: 13 },
  policyText: { ...t.small, color: color.mute, flex: 1, lineHeight: 18 },
  stickyBottom: {
    position: 'absolute', bottom: 0, left: 0, right: 0,
    gap: space.md, // the notice above the button: side by side it pushed the button off a phone's screen
    backgroundColor: color.paperRaised, borderTopWidth: 1, borderTopColor: color.haze,
    paddingHorizontal: space.lg, paddingTop: space.md,
    ...shadow.float,
  },
  confirmBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    backgroundColor: color.signal, borderRadius: radius.md, paddingVertical: space.md,
  },
  confirmBtnDisabled: { backgroundColor: color.haze },
  confirmBtnText: { ...t.bodyStrong, color: color.onInk },
});

const tut = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: {
    backgroundColor: color.paper, borderTopLeftRadius: 24, borderTopRightRadius: 24,
    padding: space.xl, gap: space.md,
  },
  iconRow: { alignItems: 'center', marginBottom: space.sm },
  title: { ...t.title, color: color.ink, textAlign: 'center' },
  sub: { ...t.body, color: color.mute, textAlign: 'center' },
  rule: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, paddingVertical: space.sm },
  ruleTitle: { ...t.bodyStrong, color: color.ink, marginBottom: 2 },
  ruleSub: { ...t.small, color: color.mute, lineHeight: 18 },
  btn: {
    backgroundColor: color.ink, borderRadius: radius.md,
    paddingVertical: space.md, alignItems: 'center', marginTop: space.sm,
  },
  btnText: { ...t.bodyStrong, color: color.onInk },
});

const sec = StyleSheet.create({
  wrap: { paddingHorizontal: space.lg, marginTop: space.xl },
  title: { ...t.small, fontWeight: '700', color: color.mute, letterSpacing: 0.5, marginBottom: space.sm, textTransform: 'uppercase' },
});

const pol = StyleSheet.create({
  box: { backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  title: { ...t.bodyStrong, color: color.ink, flex: 1 },
  body: { ...t.body, color: color.mute, marginTop: space.sm, lineHeight: 20 },
});

/** What the server did not keep of a request that it took: its answer says so, or it is an older one and says nothing. */
function whatWasNotKept(asked: Parameters<typeof createBooking>[0], kept: { booking: BuddyBooking | null; safeReturnStored?: boolean }): string {
  return [
    // The place of a layover is in its notes, whatever the server knows.
    asked.meetupLocation && !asked.layoverSessionId && !kept.booking?.meetingPlace
      ? 'We could not save the meeting place with it. When your Buddy accepts, tell them in the chat of the booking where you want to meet.' : '',
    asked.safeReturnEnabled && kept.safeReturnStored !== true
      ? 'We could not save the Safe Return check-in, and we will not ask you at the end of the session. Set a reminder of your own.' : '',
  ].filter(Boolean).join(' ');
}

function layoverBookingWindowCopy(startsAt?:string,endsBy?:string,timezone?:string):string {
 try { if(!startsAt||!endsBy||!timezone)return 'Return to your layover to refresh the certified booking window.';const options:Intl.DateTimeFormatOptions={timeZone:timezone,month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'};return `Airport local time (${zoneWords(timezone)}): start after ${new Date(startsAt).toLocaleString(undefined,options)} and finish before ${new Date(endsBy).toLocaleString(undefined,options)}.`; } catch { return 'Return to your layover to refresh the certified booking window.'; }
}

import {ProductTerms} from "../../src/components/rentabuddy/ProductTerms"; import { BuddyPageHeader } from '../../src/components/rentabuddy/BuddyPageHeader';
import { appointmentCivilTime, appointmentWords } from '../../src/lib/rentBuddyAppointmentTime';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet, TextInput,
  Alert, useWindowDimensions,
} from 'react-native'; import { Modal } from '../../src/components/ui/Modal.tsx'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx'; import { SAFE_RETURN_CHECK_IN, SAFE_RETURN_CHECK_IN_SUB } from '../../src/lib/buddySafeReturnCopy.ts';
import { makeIdempotencyKey } from '../../src/services/intelCapture';
import { router, useLocalSearchParams } from 'expo-router';
import {
  ArrowRight, BadgeCheck, Calendar, Check, ChevronDown, ChevronUp, Clock, Info, LifeBuoy, MapPin, Minus, Plus, ShieldCheck, Users, WalletCards, X,
} from 'lucide-react-native';
import { color, avatar } from '../../src/theme/tokens';
import { brand, corner, displayText, voice } from '../../src/theme/brand.ts';
import { ErrorState } from '../../src/components/ui/ErrorState.tsx';
import { ShimmerBox } from '../../src/components/ui/ShimmerBox.tsx';
import { SheetButton, SheetFoot, SheetHandle, SheetHeader, sheetLook } from '../../src/components/ui/SheetParts.tsx';
import { TicketTear } from '../../src/components/ui/Ticket.tsx';
import { RadioMark, SettingsButton, fieldBox } from '../../src/components/settings/SettingsUI.tsx';
import { BuddyPortrait, nameOf } from '../../src/components/rentBuddy/BuddyPortrait.tsx';
import { Big, Line, PAD, PriceLine, Section, Words, aboveBar, column, lineSize, roomFor } from '../../src/components/rentabuddy/BookingKit.tsx';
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
import { dayTime } from '../../src/lib/dateTime/dayTime.ts';
import { zoneWords } from '../../src/lib/meetupTime.ts'; import { dollarsText, typedToMinor } from '../../src/lib/currencyDigits.ts';
import { useCriterionNames } from '../../src/hooks/useCriterionNames.ts';
import { EmptyState } from '../../src/components/ui/EmptyState.tsx';
import { useSession } from '../../src/context/SessionContext';
import { webState } from '../../src/lib/spokenOnWeb.ts';

type AsyncStorageStub = { setItem(k: string, v: string): Promise<void>; getItem(k: string): Promise<string | null> };
const getStorage = (): AsyncStorageStub | null => {
  try { return require('@react-native-async-storage/async-storage').default; } catch { return null; }
};
const TUTORIAL_KEY = 'rab_safety_tutorial_shown';

function SafetyTutorialModal({ visible, onAcknowledge }: { visible: boolean; onAcknowledge: () => void }) {
  const { bottom } = useSafeAreaInsets();
  const rules = [
    [LifeBuoy, 'Not a dating service', 'Rent a Buddy is a social travel companion service. Romantic or sexual expectations are strictly prohibited.'],
    [WalletCards, 'No upfront cash payments', 'In-app payment is coming soon. Payment is agreed directly with your Buddy after they confirm your booking. Never pay cash to anyone before your session begins.'],
    [ShieldCheck, 'Safety during the session', 'We can ask you at the end whether you are all right: see Safety preferences in this form. The session has an SOS button.'],
  ] as const;
  return (
    <Modal visible={visible} transparent animationType="slide">
      <View style={sheetLook.scrimAround}>
        <View style={[sheetLook.page, styles.sheet, { paddingBottom: Math.max(bottom, 12) }]}>
          <SheetHandle />
          <ScrollView style={{ flexGrow: 0, flexShrink: 1 }}>
            <SheetHeader title="Before you book" subtitle="Please review these important safety guidelines." />
            <View style={styles.rules}>
              {rules.map(([Icon, title, text]) => (
                <View key={title} style={styles.rule}>
                  <Icon size={25} strokeWidth={2.2} color={brand.ink} />
                  <View style={{ flex: 1, gap: 3 }}>
                    <Text style={styles.ruleTitle}>{title}</Text>
                    <Words>{text}</Words>
                  </View>
                </View>
              ))}
            </View>
          </ScrollView>
          <SheetFoot><SheetButton label="I understand, continue to book" onPress={onAcknowledge} /></SheetFoot>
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
  'Tourist information center',
  'Main square / city center',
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

/** One choice of several: chosen it is ink, with the mark of a choice. The price stands at its end. */
function Choice({ title, sub, price, on, onPress, label, role = 'button', disabled, children }: {
  title: string; sub?: string; price?: string; on: boolean; onPress: () => void; label?: string; role?: 'button' | 'radio' | 'checkbox'; disabled?: boolean; children?: React.ReactNode;
}) {
  const large = useWindowDimensions().fontScale > 1.3; // then the price stands under the name, which keeps the whole width
  const cost = price ? <Text style={[styles.choicePrice, on && { color: brand.paper }]}>{price}</Text> : null;
  return (
    <Pressable accessibilityRole={role} accessibilityLabel={label ?? [title, sub, price].filter(Boolean).join(', ')} accessibilityState={role === 'button' ? { selected: on } : { checked: on }} {...webState(role === 'button' ? { selected: on } : { checked: on }, role)} disabled={disabled}
      style={({ pressed }) => [styles.choice, on && styles.choiceOn, pressed && styles.pressed]} onPress={onPress}>
      {children}
      <View style={{ flex: 1 }}>
        <Text style={[styles.choiceTitle, on && { color: brand.paper }]}>{title}</Text>
        {sub ? <Text style={[styles.choiceSub, on && { color: brand.onInk }]}>{sub}</Text> : null}
        {large && cost}
      </View>
      {!large && cost}
      <RadioMark on={on} />
    </Pressable>
  );
}

function PolicyAccordion() {
  // The terms are open from the start: nobody has to look for what a cancellation means.
  const [open, setOpen] = useState(true);
  const Turn = open ? ChevronUp : ChevronDown;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} {...webState({ expanded: open })} style={styles.policy} onPress={() => setOpen(o => !o)}>
      <View style={styles.policyHead}>
        <Text style={styles.policyTitle}>Cancellation policy</Text>
        <Turn size={22} strokeWidth={2.4} color={brand.ink} />
      </View>
      {open && (
        <Words>
          If you cancel before the service starts, or your Buddy cancels, any payment collected through the app qualifies for a full refund. We also ask the payment provider to stop a payment that is still open. One that was already started may still go through, and money taken after the cancellation is returned automatically. If your Buddy cancels, money you paid before is returned without a request too, unless a refund of it failed or the payment was disputed: then our support team checks it first. If you cancel, ask for money you paid before on the booking's page. If you cancel after the service has started, you can ask there too, and our support team decides. If a direct payment is disputed, contact support.
        </Words>
      )}
    </Pressable>
  );
}

/** What stops the request, above the form and until it is over. The ticket of a refusal is ink. */
function Refusal({ testID, icon: Icon, title, children, body }: React.PropsWithChildren<{ testID: string; icon: typeof Info; title: string; body: string }>) {
  return (
    <View style={styles.refusal} accessibilityRole="alert" testID={testID}>
      <Icon size={25} strokeWidth={2.2} color={brand.accent} />
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={styles.refusalTitle}>{title}</Text>
        <Text style={styles.refusalBody}>{body}</Text>
        {children}
      </View>
    </View>
  );
}

export default function RentABuddyCheckout() {
  const insets = useSafeAreaInsets(), { fontScale, width: screen } = useWindowDimensions();
  const { inset: barInset, onBarLayout } = useStickyBarInset(92);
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
      <BuddyPageHeader inColumn title="Book a Buddy" />
      <EmptyState icon={Users} title="This is your own profile" description="You cannot book yourself as a Buddy."
        primaryAction={{ label: 'Open your Buddy dashboard', onPress: () => router.replace('/(rent-a-buddy)/buddy-dashboard' as any) }} />
    </View>
  );

  if (loading || error || !buddy) return (
    <View style={styles.page}>
      <BuddyPageHeader inColumn title="Book a Buddy" />
      {loading ? (
        <View style={[column, { paddingHorizontal: PAD, paddingTop: 14, gap: 18 }]}>
          <ShimmerBox width="100%" height={210} borderRadius={corner.ticket + 4} />
          <ShimmerBox width="48%" height={28} borderRadius={12} />
          <ShimmerBox width="100%" height={72} borderRadius={corner.tile} />
          <ShimmerBox width="100%" height={72} borderRadius={corner.tile} />
          <Words as="quiet" accessibilityRole="progressbar">Loading…</Words>
        </View>
      ) : <ErrorState message={error ?? 'The Buddy could not be loaded. Please try again.'} onRetry={() => load(selectedPackage?.id)} />}
    </View>
  );

  const total = reviewedTotalMinor === null ? null : `USD ${(reviewedTotalMinor / 100).toFixed(2)}`;
  const sum = total === null ? 'Price unavailable' : `${total} for your group`;
  const tipMinor = settlementTerms && settlementTerms.tipMinor > 0 ? settlementTerms.tipMinor : 0;
  const clock = time ? (fromHHmm(time) ? formatDisplayTime(fromHHmm(time)!) : time) : null;
  const day = date ? fromISODate(date) : null;
  const people = `${groupSize} person${groupSize !== 1 ? 's' : ''}`;
  const pageWidth = Math.min(720, screen) - 2 * PAD, nameSize = lineSize(nameOf(buddy).split(/\s+/), pageWidth - 140, fontScale, 27, 16);

  return (
    <KeyboardSafeScrollView style={styles.page}>
      <BuddyPageHeader inColumn title="Book a Buddy" />

      <FormScrollView style={aboveBar(barInset)} contentContainerStyle={{ paddingBottom: barInset + 12 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        <View style={column}>
        {/* Feature-closed banner — persistent, above the form. */}
        {unavailableReason && <Refusal testID="booking-unavailable-banner" icon={Info} title="Not available yet" body={unavailableReason} />}

        {/* The gate the traveller can clear — persistent, and it carries the way out. */}
        {actionableRefusal && (
          <Refusal testID="booking-action-banner" icon={ShieldCheck} title="Verification needed" body={actionableRefusal.body}>
            <Pressable
              style={({ pressed }) => [styles.refusalActionBtn, pressed && styles.pressed]}
              onPress={() => router.push(actionableRefusal.action.route as any)}
              accessibilityRole="button"
              testID="booking-action-btn"
            >
              <Text style={styles.refusalActionText}>{actionableRefusal.action.label}</Text>
              <ArrowRight size={18} strokeWidth={2.4} color={brand.ink} />
            </Pressable>
          </Refusal>
        )}

        {/* census-trust §31 (TV-5b): a requirement this account does not meet — an
            age refusal. Persistent, with no action and no retry: no screen clears
            it and trying again changes nothing. */}
        {ineligibleReason && <Refusal testID="booking-ineligible-banner" icon={Info} title="Age requirement" body={ineligibleReason} />}

        {/* The plan as it stands: who, when, how long and for how many. It follows every choice below. */}
        <View style={styles.ticket}>
          <View style={styles.ticketTop}>
            <View style={styles.ticketPhoto}><BuddyPortrait buddy={buddy} letter={58} /></View>
            <View style={{ flex: 1, justifyContent: 'center', gap: 4 }}>
              <Text style={[styles.ticketName, { fontSize: nameSize, lineHeight: Math.round(nameSize * 1.148) }]}>{nameOf(buddy)}</Text>
              <Text style={styles.ticketCity}>{buddy.city}{buddy.country ? `, ${buddy.country}` : ''}</Text>
              {buddy.verified && (
                <View style={styles.verified}>
                  <BadgeCheck size={19} strokeWidth={2.3} color={brand.ink} fill={brand.paper} />
                  <Text style={styles.verifiedText}>Verified</Text>
                </View>
              )}
            </View>
          </View>
          <TicketTear ground={brand.paper} line="#6B6B73" />
          <View style={styles.ticketFacts}>
            <View style={styles.ticketDay}>
              <Big most={34} inset={4 * PAD} style={[styles.ticketBig, !day && styles.ticketOpen]}>{day ? day.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'No day yet'}</Big>
              <Text style={styles.ticketSmall}>{[day?.toLocaleDateString('en-US', { weekday: 'long' }), clock].filter(Boolean).join(', ') || 'Choose it below'}</Text>
            </View>
            <View>
              <Big most={34} inset={4 * PAD} style={styles.ticketBig}>{`${durationH}h`}</Big>
              <Text style={styles.ticketSmall}>{groupSize} {groupSize === 1 ? 'traveler' : 'travelers'}</Text>
            </View>
          </View>
        </View>

        {/* Package selector */}
        {!params.layoverSessionId && packages.length > 0 && (
          <Section title="Package">
            <View style={{ gap: 8 }}>
              <Choice title={hourlyRate == null ? 'Hourly price unavailable' : `Hourly rate (${dollarsText(hourlyRate)}/hr)`} on={!selectedPackage} onPress={() => { setSelectedPackage(null); }} />
              {packages.map(pkg => (
                <Choice key={pkg.id} title={pkg.title} sub={`${pkg.durationH}h`} price={dollarsText(pkg.priceUsd)} label={`${pkg.title} · ${dollarsText(pkg.priceUsd)} · ${pkg.durationH}h`}
                  on={selectedPackage?.id === pkg.id}
                  onPress={() => { setSelectedPackage(pkg); setDuration(pkg.durationH * 3600); setCategory(pkg.category as BuddyCategory); }} />
              ))}
            </View>
          </Section>
        )}

        {/* Category */}
        {!params.layoverSessionId && !selectedPackage && (
          <Section title="Type of experience">
            <View style={styles.chips}>
              {/* What this Buddy offers, and a wish of one's own; a Buddy without a list leaves the choice open. */}
              {CATEGORIES.filter(c => !buddy.categories?.length || buddy.categories.includes(c.key) || c.key === 'other' || c.key === category).map(c => (
                <Pressable accessibilityRole="button" accessibilityState={{ selected: category === c.key }} {...webState({ selected: category === c.key })}
                  key={c.key}
                  style={({ pressed }) => [styles.chip, category === c.key && styles.chipOn, pressed && styles.pressed]}
                  onPress={() => setCategory(c.key)}
                >
                  <Text style={[styles.chipText, category === c.key && { color: brand.paper }]}>{c.label}</Text>
                </Pressable>
              ))}
            </View>
          </Section>
        )}

        {params.previousOuting && <View style={styles.terms}><ProductTerms title="Previously accepted outing" value={params.previousOuting}/></View>}
        {params.gapPreview && <View style={styles.terms}><ProductTerms value={params.gapPreview} title="Outing and firm return" /></View>}
        {params.marketOfferId && <Section title="Marketplace proposal">
          {!!params.marketStartsAt && <Words as="strong">Proposed start · {dayTime(params.marketStartsAt)}</Words>}
          {!!params.marketMessage && <Words>{params.marketMessage}</Words>}
          {!!params.marketServices && <ProductTerms value={params.marketServices} title="Included services" />}
          {!!params.marketAddons && <ProductTerms value={params.marketAddons} title="Offered add-ons" />}
          <Words as="strong">Payment · {params.marketPayment==='full_in_app'?'In app':'Cash balance'}</Words>
        </Section>}
        {params.layoverSessionId ? <Section title="Layover specialist"><Words testID="layover-booking-window">{layoverBookingWindowCopy(params.bookingStartsAt, params.bookingEndsBy, params.timezone)} Your chosen slot will be checked again before booking. Choose a public meeting place.</Words></Section> : null}
        {bookingPackage?.studioContent && <View style={styles.terms}><ProductTerms value={bookingPackage.studioContent} title={`Experience edition ${bookingPackage.studioEdition}`} /></View>}
        <Section title="Date & time">
          <View style={styles.whenRow}>
            <Pressable accessibilityRole="button" style={({ pressed }) => [styles.when, { flexBasis: 150 * Math.max(1, fontScale) }, pressed && styles.pressed]} onPress={() => setShowDatePicker(true)}>
              <View style={styles.whenHead}><Calendar size={19} strokeWidth={2.3} color={brand.ink} /><Text style={styles.whenLabel}>Date</Text></View>
              <Text style={[styles.whenValue, !date && styles.whenOpen]}>
                {date ? formatDisplayDate(fromISODate(date) ?? new Date()) : 'Select date'}
              </Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={({ pressed }) => [styles.when, { flexBasis: 150 * Math.max(1, fontScale) }, pressed && styles.pressed]} onPress={() => setShowTimePicker(true)}>
              <View style={styles.whenHead}><Clock size={19} strokeWidth={2.3} color={brand.ink} /><Text style={styles.whenLabel}>{params.layoverSessionId ? `Start time (${params.timezone ?? 'airport local time'})` : 'Start time (optional)'}</Text></View>
              <Text style={[styles.whenValue, !time && styles.whenOpen]}>
                {clock ?? 'Select time'}
              </Text>
            </Pressable>
          </View>
        </Section>

        {!!time && !params.layoverSessionId && (
          <Section title="Meeting time zone">
            <TextInput style={fieldBox} accessibilityLabel="Meeting time zone" value={timeZone}
              autoCapitalize="none" autoCorrect={false} onChangeText={setTimeZone} />
            <Words as="quiet">For a repeated hour when clocks change</Words>
            <View style={{ gap: 8 }}>
              {(['First occurrence', 'Second occurrence'] as const).map((label, i) => (
                <Choice key={label} role="radio" title={label} on={fold === i} onPress={() => setFold(i as 0 | 1)} />
              ))}
            </View>
          </Section>
        )}

        {params.tripId && time && !priorOffer && !params.rescueId && <View style={styles.terms}><Pressable style={({ pressed }) => [styles.choice, pressed && styles.pressed]} accessibilityRole="checkbox"
          accessibilityLabel="Link the service time and booking status to my trip after confirmation" accessibilityState={{checked:linkTrip}} {...webState({checked:linkTrip}, 'checkbox')} disabled={!!params.gapPreview} onPress={()=>setLinkTrip(v=>!v)}>
          <CheckBox on={linkTrip} />
          <Words style={{ flex: 1 }}>Link the service time and booking status to my trip after confirmation</Words>
        </Pressable></View>}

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
            <Text style={[displayText(lineSize(people.split(' '), pageWidth - 124, fontScale, 34, 14)), styles.stepValue]} accessibilityLiveRegion="polite">{people}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="One person less" style={({ pressed }) => [styles.stepBtn, pressed && styles.pressed]} hitSlop={4} onPress={() => setGroupSize(g => Math.max(1, g - 1))}>
              <Minus size={23} strokeWidth={2.6} color={brand.ink} />
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="One person more" style={({ pressed }) => [styles.stepBtn, pressed && styles.pressed]} hitSlop={4} onPress={() => setGroupSize(g => Math.min(20, g + 1))}>
              <Plus size={23} strokeWidth={2.6} color={brand.ink} />
            </Pressable>
          </View>
        </Section>

        {/* Meetup location */}
        <Section title="Meetup location">
          <Line icon={ShieldCheck}>All initial meetups must be in public, accessible locations.</Line>
          <Words as="quiet" style={{ marginTop: 4 }}>Suggested public zones</Words>
          <View style={{ gap: 6 }}>
            {PUBLIC_ZONES.map((zone, i) => {
              const on = zoneIndex === i;
              return (
                <Pressable accessibilityRole="button" accessibilityState={{ selected: on }} {...webState({ selected: on })}
                  key={zone}
                  style={({ pressed }) => [styles.zone, on && styles.choiceOn, pressed && styles.pressed]}
                  onPress={() => { setZoneIndex(i); setCustomZone(''); }}
                >
                  <MapPin size={19} strokeWidth={2.3} color={on ? brand.accent : brand.ink} />
                  <Text style={[styles.zoneText, on && { color: brand.paper }]}>{zone}</Text>
                  {on && <Check size={20} strokeWidth={2.8} color={brand.accent} />}
                </Pressable>
              );
            })}
          </View>
          <Text style={styles.fieldLabel}>Or describe a specific spot</Text>
          <TextInput
            style={fieldBox}
            value={customZone}
            onChangeText={v => { setCustomZone(v); setZoneIndex(null); }} maxLength={LONGEST_PLACE}
            placeholder="e.g. Louvre main entrance, near the pyramid" accessibilityLabel="Describe a specific spot"
            placeholderTextColor={brand.secondary}
          />
        </Section>

        {/* Safety preferences */}
        <Section title="Safety preferences">
          <Pressable
            style={({ pressed }) => [styles.safe, pressed && { opacity: 0.85 }]}
            accessibilityRole="switch"
            accessibilityState={{ checked: safeReturn }} {...webState({ checked: safeReturn }, 'switch')}
            onPress={() => setSafeReturn(on => !on)}
            testID="checkout-safe-return"
          >
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={styles.safeLabel}>{SAFE_RETURN_CHECK_IN}</Text>
              <Words>{SAFE_RETURN_CHECK_IN_SUB}{time ? '' : ' Without a start time it counts from when your Buddy starts the session in the app.'}</Words>
            </View>
            <View style={[styles.toggle, safeReturn && styles.toggleOn]}>
              <View style={styles.toggleKnob} />
            </View>
          </Pressable>
          <View style={{ gap: 4, marginTop: 6 }} testID="checkout-share-location-help">
            <Words as="strong">Want to share your location?</Words>
            <Words>You do this when you meet, not here. Open the session, and in its Safety panel tap Choose next to “Share location with Trusted Circle”. It needs a Safe Return timer with “Share my approximate area”, which you can start from there.</Words>
          </View>
        </Section>

        {/* Notes */}
        <Section title="Notes (optional)">
          <TextInput
            style={[fieldBox, styles.notes]}
            value={notes}
            onChangeText={setNotes}
            placeholder="Tell your Buddy what you're hoping to experience…" accessibilityLabel="Notes (optional)"
            placeholderTextColor={brand.secondary}
            multiline
            numberOfLines={3}
          />
        </Section>

        {reviewedCard && <Section title="Payment terms">
          <Text style={styles.fieldLabel}>Tip for {buddy.displayName || 'your Buddy'} (USD)</Text>
          <TextInput style={fieldBox} accessibilityLabel="Designated tip in USD" keyboardType="decimal-pad" value={tip} onChangeText={setTip} placeholder="0.00" placeholderTextColor={brand.secondary} />
          {fixedPrice && <>
            {milestones.map((m,i)=><View key={i} style={styles.milestone}>
              <TextInput style={fieldBox} accessibilityLabel={`Milestone ${i+1} name`} placeholder="Service milestone" placeholderTextColor={brand.secondary} maxLength={120} value={m.label}
                onChangeText={label=>setMilestones(rows=>rows.map((r,n)=>i===n?{...r,label}:r))} />
              <TextInput style={fieldBox} accessibilityLabel={`Milestone ${i+1} price in USD`} placeholder="USD" placeholderTextColor={brand.secondary} keyboardType="decimal-pad" value={m.price}
                onChangeText={price=>setMilestones(rows=>rows.map((r,n)=>i===n?{...r,price}:r))} />
              <SettingsButton small tone="paper" icon={X} label={`Remove milestone ${i+1}`} onPress={()=>setMilestones(rows=>rows.filter((_,n)=>n!==i))}/>
            </View>)}
            {milestones.length<32 && <SettingsButton small icon={Plus} label="Add a priced milestone" onPress={()=>setMilestones(rows=>[...rows,{label:'',price:''}])}/>}
          </>}
        </Section>}

        {/* The price the way it is counted: what is paid for, line by line, then the sum. */}
        <Section title="Booking total" style={styles.price}>
          {total !== null && (
            <PriceLine label={params.marketOfferId ? 'Marketplace proposal' : bookingPackage ? `${bookingPackage.title}, ${durationH}h` : `${dollarsText(hourlyRate!)}/hr, ${durationH}h`} value={total} />
          )}
          <View style={styles.rule1} />
          <Text style={[displayText(lineSize([sum], Math.min(720, screen) - 2 * PAD, fontScale, 30, 22)), styles.sum, total === null && { color: brand.secondary }]}>{sum}</Text>
          {tipMinor > 0 && <>
            <PriceLine label={`Designated tip for ${buddy.displayName || 'your Buddy'}`} value={`USD ${(tipMinor / 100).toFixed(2)}`} />
            <Words as="quiet">The tip is not a part of the booking total.</Words>
          </>}
          {/* Payment explanation */}
          <Line icon={WalletCards} words={styles.notice} style={{ marginTop: 10 }}>
            Sending a booking request does not collect payment. Review the full party price before you confirm.
          </Line>
          {/* Notice */}
          <Line icon={Info} words={styles.notice}>
            {time && !params.layoverSessionId ? 'Your Buddy reviews the offer first. Return to this booking to confirm the appointment after they accept.' : 'Your request is sent to the Buddy for review. Booking is confirmed only after they accept.'}
          </Line>
        </Section>

        {/* Cancellation policy */}
        <View style={styles.terms}><PolicyAccordion /></View>

        {/* Legal disclaimer */}
        <Section title="Community Companionship Only">
          <Words>
            Rent a Buddy is a local guide and travel companionship service only. It is{' '}
            <Text style={{ fontWeight: '800' }}>not</Text> a dating, escort, adult-service, romantic,
            or sexual-service platform. All meetups begin at public locations. In an emergency, call
            local services immediately (112 / 911 / 999).
          </Words>
        </Section>

        {/* Policy checkbox */}
        <View style={styles.terms}>
          <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: policyAccepted }} {...webState({ checked: policyAccepted }, 'checkbox')}
            style={({ pressed }) => [styles.agree, policyAccepted && styles.agreed, pressed && styles.pressed]}
            onPress={() => setPolicyAccepted(v => !v)}
          >
            <CheckBox on={policyAccepted} />
            <Text style={styles.agreeText}>
              I confirm this booking is for cultural, social, or practical travel support only. This platform does not facilitate dating or adult services.
            </Text>
          </Pressable>
        </View>
        </View>
      </FormScrollView>

      {/* Confirm button */}
      <View style={[styles.foot, { paddingBottom: insets.bottom + 12 }]} onLayout={onBarLayout}>
        <View style={[column, { paddingHorizontal: PAD }]}><SentCheckNotice check={sent} what="booking request" onOpen={(id, sure) => router[sure ? 'replace' : 'push']({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id } })} /></View>
        <View style={[column, styles.footRow]}>
          <View style={[styles.footPrice, fontScale > 1.3 ? styles.footPriceWide : { minWidth: roomFor(total ?? '', 21, fontScale) }]}>
            <Text style={styles.footLabel}>Total</Text>
            <Text style={[styles.footTotal, displayText(lineSize([total ?? 'Unavailable'], Math.min(720, screen) - 2 * PAD, fontScale, 21, 12)), total === null && { color: brand.secondary }]}>{total ?? 'Unavailable'}</Text>
          </View>
          <Pressable accessibilityRole="button"
            style={({ pressed }) => [
              styles.confirmBtn,
              held && styles.confirmBtnDisabled,
              pressed && styles.pressed,
            ]}
            onPress={() => void once(handleBook)}
            disabled={held || reviewedTotalMinor === null}
            testID="checkout-confirm-btn"
          >
            <Text style={[styles.confirmBtnText, held && { color: color.mute }]}>
              {unavailableReason
                ? 'Not available yet'
                : ineligibleReason ? 'Age requirement not met' : submitting ? 'Sending request…' : 'Request Booking'}
            </Text>
          </Pressable>
        </View>
      </View>

      <GlobalCalendarPicker
        visible={showDatePicker}
        mode="single"
        value={date || null}
        allowPast={false}
        disabledDates={blockedDates}
        disabledDatesNote="Crossed-out dates are unavailable. This Buddy is away or fully blocked."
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
        <ScrollView style={{ backgroundColor: brand.paper }} contentContainerStyle={[column, { padding: PAD, paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24, gap: 16 }]}>
          <Big accessibilityRole="header" most={38} inset={2 * PAD} style={styles.offerHead}>Review appointment offer</Big>
          {(offers?.options ?? []).map(option => (
            <View key={option.termsDigest} style={styles.offer}>
              <View style={styles.offerBody}>
                <Text style={styles.offerPlace}>{option.meetingPlace}</Text>
                <Text style={styles.offerWhen}>{appointmentWords({ date, time }, timeZone)}</Text>
                {option.startsAt ? <Text style={styles.offerText}>{`On this phone's clock: ${dayTime(option.startsAt)}`}</Text> : null}
                <Text style={styles.offerText}>{durationH} {Number(durationH) === 1 ? 'hour' : 'hours'} · {groupSize} {Number(groupSize) === 1 ? 'traveler' : 'travelers'}</Text>
                <Text style={styles.offerText}>Service radius {option.radiusM / 1000} km{option.requireEta ? ' · Verified arrival required' : ''}</Text>
                {option.budgetMinor !== null && <Text style={styles.offerText}>Budget USD {(option.budgetMinor/100).toFixed(2)}</Text>}
                {Object.entries(option.required).map(([key,level]) => <Text key={key} style={styles.offerText}>Required: {criterion.wish(key, level)}</Text>)}
                {Object.entries(option.preferred).map(([key,level]) => <Text key={key} style={styles.offerText}>Preferred: {criterion.wish(key, level)}</Text>)}
              </View>
              <TicketTear ground={brand.paper} line="#B9B9C0" />
              <View style={styles.offerStub}>
                <PriceLine sum label="Total" value={`USD ${totalUsd?.toFixed(2)}`} />
                {settlementTerms?.milestones.map(m => <PriceLine key={m.id} label={m.label} value={`USD ${(m.amountMinor/100).toFixed(2)}`} quiet="#5E5E65" />)}
                {settlementTerms && <PriceLine label={`Designated tip for ${buddy.displayName || 'your Buddy'}`} value={`USD ${(settlementTerms.tipMinor/100).toFixed(2)}`} quiet="#5E5E65" />}
                <SettingsButton tone="main" label="Request this offer" disabled={submitting} style={{ marginTop: 10 }}
                  onPress={() => void once(() => submitBooking(offers!.acceptSafety,option))} />
              </View>
            </View>
          ))}
          <SettingsButton label="Edit appointment" onPress={() => setOffers(null)} />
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

/** Only a drawing: what holds it says its role and whether it is checked. */
function CheckBox({ on }: { on: boolean }) {
  return <View style={[styles.checkbox, on && styles.checkboxOn]}>{on && <Check size={19} strokeWidth={3.2} color={brand.ink} />}</View>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  terms: { paddingHorizontal: PAD, marginTop: 28 },

  refusal: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, marginHorizontal: PAD, marginTop: 14, borderRadius: corner.tile, padding: 20, backgroundColor: brand.ink },
  refusalTitle: { ...voice.card, color: brand.paper },
  refusalBody: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: '#E4E4E8' },
  refusalActionBtn: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 8, minHeight: 48, marginTop: 12, borderRadius: 24, paddingHorizontal: 20, paddingVertical: 12, backgroundColor: brand.paper },
  refusalActionText: { ...voice.button, color: brand.ink, flexShrink: 1 },

  ticket: { marginHorizontal: PAD, marginTop: 14, borderRadius: corner.ticket + 4, overflow: 'hidden', backgroundColor: brand.ink },
  ticketTop: { flexDirection: 'row', gap: 16, padding: 16, paddingBottom: 8 },
  ticketPhoto: { width: 92, minHeight: 112, borderRadius: 18, overflow: 'hidden', backgroundColor: brand.inkLine },
  ticketName: { ...voice.section, color: brand.paper },
  ticketCity: { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.onInk },
  verified: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  verifiedText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.paper },
  ticketFacts: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 20, rowGap: 12, paddingHorizontal: PAD, paddingTop: 4, paddingBottom: PAD },
  ticketDay: { flexGrow: 1, flexShrink: 1 },
  ticketBig: { color: brand.paper },
  ticketOpen: { color: brand.accent },
  ticketSmall: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: brand.onInk, marginTop: 2 },

  choice: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 70, borderRadius: corner.tile, paddingHorizontal: 18, paddingVertical: 14, backgroundColor: brand.soft },
  choiceOn: { backgroundColor: brand.ink },
  choiceTitle: { fontSize: 18, lineHeight: 23, fontWeight: '700', letterSpacing: -0.4, color: brand.ink },
  choiceSub: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: '#5E5E65' },
  choicePrice: { ...voice.card, color: brand.ink, fontVariant: ['tabular-nums'] },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 48, justifyContent: 'center', borderRadius: 24, paddingHorizontal: 18, paddingVertical: 12, backgroundColor: brand.soft },
  chipOn: { backgroundColor: brand.ink },
  chipText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },

  whenRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  when: { flexGrow: 1, flexShrink: 1, minHeight: 100, justifyContent: 'space-between', gap: 14, borderRadius: corner.tile, padding: 18, backgroundColor: brand.soft },
  whenHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  whenLabel: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, flexShrink: 1 },
  whenValue: { ...voice.card, color: brand.ink },
  whenOpen: { color: brand.strong },
  fieldLabel: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink, marginTop: 4 },
  notes: { minHeight: 120, paddingTop: 14, textAlignVertical: 'top' },

  stepper: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  stepBtn: { width: avatar.s52, height: avatar.s52, borderRadius: avatar.s52 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  stepValue: { letterSpacing: -1.4, color: brand.ink, flex: 1 },

  zone: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 54, borderRadius: 27, paddingHorizontal: 18, paddingVertical: 12, backgroundColor: brand.soft },
  zoneText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink, flex: 1 },

  safe: { flexDirection: 'row', alignItems: 'center', gap: 16, borderRadius: corner.tile, padding: 20, backgroundColor: brand.tint },
  safeLabel: { ...voice.card, color: brand.ink },
  toggle: { width: 54, height: 32, borderRadius: 16, padding: 2, backgroundColor: '#85858D' },
  toggleOn: { backgroundColor: brand.ink, alignItems: 'flex-end' },
  toggleKnob: { width: avatar.s28, height: avatar.s28, borderRadius: avatar.s28 / 2, backgroundColor: brand.paper },
  milestone: { gap: 8, borderRadius: corner.tile, padding: 14, backgroundColor: brand.soft },

  price: { marginTop: 48 },
  rule1: { height: 2, borderRadius: 1, backgroundColor: brand.ink },
  sum: { color: brand.ink, fontVariant: ['tabular-nums'] },
  notice: { fontSize: 16, lineHeight: 23, fontWeight: '600', letterSpacing: -0.25 },
  policy: { borderRadius: corner.card, padding: 22, gap: 12, backgroundColor: brand.soft },
  policyHead: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 28 },
  policyTitle: { ...voice.card, color: brand.ink, flex: 1 },
  agree: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, borderRadius: corner.tile, padding: 18, backgroundColor: brand.soft },
  agreed: { backgroundColor: brand.tint },
  checkbox: { width: 30, height: 30, borderRadius: 10, borderWidth: 2, borderColor: '#85858D', backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center' },
  checkboxOn: { backgroundColor: brand.orange, borderColor: brand.orange },
  agreeText: { fontSize: 16, lineHeight: 23, fontWeight: '600', letterSpacing: -0.25, color: brand.ink, flex: 1 },

  foot: {
    position: 'absolute', bottom: 0, left: 0, right: 0, paddingTop: 12,
    gap: 12, // the notice above the button: side by side it pushed the button off a phone's screen
    backgroundColor: brand.paper, shadowColor: brand.ink, shadowOpacity: 0.12, shadowRadius: 20, shadowOffset: { width: 0, height: -6 }, elevation: 14,
  },
  footRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingHorizontal: PAD },
  /** In large print the total stands above the button, on a line of its own. */
  footPriceWide: { flexBasis: '100%', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 12 },
  footPrice: { flexGrow: 1, flexBasis: 100 },
  footLabel: { fontSize: 14, lineHeight: 18, fontWeight: '600', letterSpacing: -0.15, color: brand.secondary },
  footTotal: { paddingVertical: 2, color: brand.ink, fontVariant: ['tabular-nums'] },
  confirmBtn: { flexGrow: 1, flexBasis: 180, minHeight: 58, alignItems: 'center', justifyContent: 'center', borderRadius: 29, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: brand.orange },
  confirmBtnDisabled: { backgroundColor: color.haze },
  confirmBtnText: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.45, color: brand.ink, textAlign: 'center' },

  sheet: { maxHeight: '92%' },
  rules: { gap: 20, paddingHorizontal: 20, paddingTop: 6, paddingBottom: 14 },
  rule: { flexDirection: 'row', alignItems: 'flex-start', gap: 14 },
  ruleTitle: { ...voice.card, color: brand.ink },

  offerHead: { color: brand.ink, marginBottom: 4 },
  offer: { borderRadius: corner.ticket + 4, overflow: 'hidden', backgroundColor: brand.soft },
  offerBody: { gap: 5, padding: 20, paddingBottom: 10 },
  offerPlace: { ...voice.section, color: brand.ink },
  offerWhen: { fontSize: 18, lineHeight: 24, fontWeight: '700', letterSpacing: -0.4, color: brand.strong, marginBottom: 4 },
  offerText: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink },
  offerStub: { gap: 6, paddingHorizontal: 20, paddingTop: 6, paddingBottom: 20 },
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
 try { if(!startsAt||!endsBy||!timezone)return 'Return to your layover to refresh the times you can book.';const options:Intl.DateTimeFormatOptions={timeZone:timezone,month:'short',day:'numeric',hour: 'numeric',minute:'2-digit'};return `Airport local time (${zoneWords(timezone)}): start after ${new Date(startsAt).toLocaleString(undefined,options)} and finish before ${new Date(endsBy).toLocaleString(undefined,options)}.`; } catch { return 'Return to your layover to refresh the times you can book.'; }
}

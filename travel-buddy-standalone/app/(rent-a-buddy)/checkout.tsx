import {ProductTerms} from "../../src/components/rentabuddy/ProductTerms"; import { BuddyPageHeader } from '../../src/components/rentabuddy/BuddyPageHeader';
import { appointmentCivilTime, appointmentWords } from '../../src/lib/rentBuddyAppointmentTime'; import { ltrInput } from "../../src/i18n/direction";
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet, TextInput,
  Alert, Modal,
} from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx'; import { SAFE_RETURN_CHECK_IN, SAFE_RETURN_CHECK_IN_SUB } from '../../src/lib/buddySafeReturnCopy.ts';
import { makeIdempotencyKey } from '../../src/services/intelCapture';
import { router, useLocalSearchParams } from 'expo-router';
import {
  Shield, CheckCircle, Info, ChevronDown, ChevronUp,
  AlertTriangle, MapPin, CalendarCheck, Calendar, Clock, Users,
} from 'lucide-react-native'; import { ChevronRight } from '../../src/components/icons/directional';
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
import { useOneAtATime } from '../../src/hooks/useOneAtATime'; import { PUBLIC_ZONES, meetingPlaceText, meetingPlaceStored } from '../../src/lib/rentBuddyPublicZones';
import { KeyboardSafeScrollView } from '../../src/components/ui/KeyboardSafeView';
import { GlobalCalendarPicker } from '../../src/components/selectors/GlobalCalendarPicker';
import { GlobalTimePicker } from '../../src/components/selectors/GlobalTimePicker';
import { DurationPicker, type DurationOption } from '../../src/components/selectors/DurationPicker';
import {
  fromISODate, fromHHmm, formatDisplayDate, formatDisplayTime, toISODate,
} from '../../src/lib/dateTime/formatters'; import { formatDateTime, formatSpan, formatWithCode, formatDistance, isolate, joinSentences, placeWithCountry, plainNumber, tr } from '../../src/i18n/index.ts'; import { trx } from '../../src/i18n/rich.ts'; import { useLocalEmergencyNumbers } from '../../src/components/rentabuddy/localEmergencyNumbers.ts'; import { letterOf } from '../../src/lib/signNames.ts';
import { SmallButton } from '../../src/components/ui/SmallButton.tsx'; import { dotted } from '../../src/lib/inLine.ts';
import { dayTime } from '../../src/lib/dateTime/dayTime.ts';
import { zoneWords } from '../../src/lib/meetupTime.ts'; import { dollarsText } from '../../src/lib/currencyDigits.ts';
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
          <Text style={tut.title}>{tr('buddyBooking.beforeYouBook')}</Text>
          <Text style={tut.sub}>{tr('buddyBooking.pleaseReviewTheseImportantSafetyGuidelines')}</Text>

          <View style={tut.rule}>
            <AlertTriangle size={14} color={color.warn} />
            <View style={{ flex: 1 }}>
              <Text style={tut.ruleTitle}>{tr('buddyBooking.notADatingService')}</Text>
              <Text style={tut.ruleSub}>{tr('buddyBooking.rentBuddySocialTravelCompanionService')}</Text>
            </View>
          </View>

          <View style={tut.rule}>
            <AlertTriangle size={14} color={color.warn} />
            <View style={{ flex: 1 }}>
              <Text style={tut.ruleTitle}>{tr('buddyBooking.noUpfrontCashPayments')}</Text>
              <Text style={tut.ruleSub}>{tr('buddyBooking.inAppPaymentComingSoonPaymentAgreed')}</Text>
            </View>
          </View>

          <View style={tut.rule}>
            <Shield size={14} color={color.success} />
            <View style={{ flex: 1 }}>
              <Text style={tut.ruleTitle}>{tr('buddyBooking.safetyDuringSession')}</Text>
              <Text style={tut.ruleSub}>{tr('buddyBooking.weCanAskYouAtTheEnd', { section: tr('buddyBooking.safetyPreferences') })}</Text>
            </View>
          </View>

          <Pressable style={tut.btn} onPress={onAcknowledge}>
            <Text style={tut.btnText}>{tr('buddyBooking.iUnderstandContinueBook')}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const CATEGORIES: { key: BuddyCategory; label: string }[] = [
  { key: 'city', label: tr('buddyBooking.cityExplorer') },
  { key: 'nightlife', label: tr('buddyBooking.nightlifeGuide') },
  { key: 'language', label: tr('buddyBooking.languageBridge') },
  { key: 'shopping', label: tr('buddyBooking.shoppingHelper') },
  { key: 'arrival', label: tr('buddyBooking.airportArrival') },
  { key: 'content', label: tr('buddyBooking.contentCreator') },
  { key: 'adventure', label: tr('buddyBooking.groupAdventures') },
  { key: 'other', label: tr('buddyBooking.custom') },
];

/** From when until when an airport visit can be booked, on the airport's own clock. */
function layoverBookingWindowCopy(startsAt?: string, endsBy?: string, timezone?: string): string {
  const unknown = tr('buddyBooking.returnLayoverRefreshCertifiedBooking');
  if (!startsAt || !endsBy || !timezone) return unknown;
  try {
    const options: Intl.DateTimeFormatOptions = { timeZone: timezone, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' };
    return tr('buddyBooking.airportLocalTimeStartAfterFinishBefore', { timezone: zoneWords(timezone), dateTime: formatDateTime(startsAt, options), dateTime2: formatDateTime(endsBy, options) });
  } catch { return unknown; }
}

const BUDDY_DURATION_OPTIONS: DurationOption[] = [
  { label: formatSpan(1, 'hour', 'short'), seconds: 3600 },
  { label: formatSpan(2, 'hour', 'short'), seconds: 7200 },
  { label: formatSpan(3, 'hour', 'short'), seconds: 10800 },
  { label: formatSpan(4, 'hour', 'short'), seconds: 14400 },
  { label: formatSpan(6, 'hour', 'short'), seconds: 21600 },
  { label: formatSpan(8, 'hour', 'short'), seconds: 28800 },
  { label: formatSpan(10, 'hour', 'short'), seconds: 36000 },
  { label: formatSpan(12, 'hour', 'short'), seconds: 43200 },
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
    <Pressable style={pol.box} onPress={() => setOpen(o => !o)}>
      <View style={pol.row}>
        <Info size={14} color={color.deep} />
        <Text style={pol.title}>{tr('buddyBooking.cancellationPolicy')}</Text>
        {open ? <ChevronUp size={14} color={color.mute} /> : <ChevronDown size={14} color={color.mute} />}
      </View>
      {open && (
        <Text style={pol.body}>
          {tr('buddyBooking.ifCancelBeforeServiceStartsBuddyCancels')}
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
  const [buddy, setBuddy] = useState<BuddyProfile | null>(null); const emergency = useLocalEmergencyNumbers(buddy?.country);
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
  const location = zoneIndex != null ? PUBLIC_ZONES[zoneIndex].value : customZone;
  const ineligibleReason = ineligibleRefusal?.context === ageRequestContext ? ineligibleRefusal.body : null; const held = !policyAccepted || submitting || sent.locked || !!unavailableReason || !!ineligibleReason;
  const load = useCallback(async (preferredPackageId?: string) => {
    if (!buddyId) return;
    setLoading(true);
    setError(null);
    const res = await getBuddyProfile(buddyId);
    if (params.replacesId) {
      const previous=await getBooking(params.replacesId);
      if (!previous.ok || !previous.data.booking?.viewerIsTraveler || !previous.data.booking.quoteVersion) {
        setLoading(false); setError(tr('buddyBooking.theOriginalAppointmentCouldNotRead')); return;
      }
      const b=previous.data.booking;
      if (!['requested', 'declined', 'expired', 'cancelled_by_buddy'].includes(b.status) ||
          (params.expectedQuote !== undefined && String(b.quoteVersion) !== params.expectedQuote) ||
          (params.expectedGeneration !== undefined && String(b.generation) !== params.expectedGeneration)) {
        setLoading(false);
        setError(tr('buddyBooking.theAppointmentChangedReturnBookingReview'));
        return;
      }
      const civil = b.startsAt && b.timeZone ? appointmentCivilTime(Date.parse(b.startsAt) / 1000, b.timeZone) : null;
      setPriorOffer(b); setDate(civil?.date ?? b.bookingDate); setTime(civil?.time ?? b.startTime ?? '');
      setFold(civil?.fold);
      setTimeZone(b.timeZone ?? ''); setDuration(b.durationH*3600); setGroupSize(b.groupSize);
      setCategory(b.category as BuddyCategory); setCustomZone(b.meetingPlace ?? ''); setZoneIndex(null);
    }
    setLoading(false);
    if (!res.ok) { setError(bookingErrorCopy(res.error, tr('buddyBooking.theBuddyCouldNotLoadedPleaseTry'))); return; }
    setBuddy(res.data.buddy);
    setPackages(res.data.packages);
    const packageId = preferredPackageId ?? params.packageId;
    if (packageId) {
      const pkg = res.data.packages.find(p => p.id === packageId);
      if (!pkg) { setSelectedPackage(null); setError(tr('buddyBooking.thisPackageNoLongerAvailable')); return; }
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
  const minor = (typed: string) => { const amount = plainNumber(typed, 2); return /^\d{1,7}(?:\.\d{1,2})?$/.test(amount) ? Math.round(Number(amount)*100) : -1; };
  const settlementTerms = reviewedCard && buddy && reviewedTotalMinor !== null ? {
    buddyId:buddy.id, currency:'USD' as const, serviceMinor:reviewedTotalMinor, tipMinor:minor(tip || '0'),
    milestones:fixedPrice ? milestones.map((m,i)=>({id:'m'+(i+1), label:m.label.trim(), amountMinor:minor(m.price)})) : [],
  } : undefined;
  useEffect(() => { setIneligibleRefusal(null); }, [ageRequestContext]);
  const submitBooking = async (acceptSafety = false, offer?: AppointmentOption) => {
    if (!buddy || reviewedTotalMinor === null || submitting || unavailableReason || ineligibleReason) return; if (sent.locked) return;
    if (settlementTerms && (settlementTerms.tipMinor < 0 || settlementTerms.milestones.some(m=>!m.label || m.amountMinor<0) ||
        (settlementTerms.milestones.length>0 && settlementTerms.milestones.reduce((sum,m)=>sum+m.amountMinor,0)!==reviewedTotalMinor))) {
      Alert.alert(tr('buddyBooking.checkTheAmounts'), tr('buddyBooking.enterUsdAmountsCentNamedMilestonesMust'));
      return;
    }
    const pinned = params.exactPriceMinor !== undefined || params.exactSourceVersion !== undefined;
    if (pinned && (!params.exactDigest || !time || params.exactPriceMinor !== String(reviewedTotalMinor) ||
        !/^[1-9]\d*$/.test(params.exactSourceVersion ?? '') || (!!offer && String(offer.sourceVersion) !== params.exactSourceVersion))) {
      Alert.alert(tr('buddyBooking.appointmentChanged'), tr('buddyBooking.returnAppointmentListReviewCurrentTime'));
      return;
    }
    if(params.marketOfferId && !time){Alert.alert(tr('buddyBooking.chooseExactAppointmentTime'));return;}
    setSubmitting(true); setActionableRefusal(null);
    if (time && !params.layoverSessionId && !offer) {
      const result = await checkoutAppointmentOptions({ buddyId: buddy.id, market: params.marketCity ?? buddy.city,
        service: category, meetingPlace: location.trim(), totalMinor: reviewedTotalMinor,
        bookingDate: date, startTime: time, timeZone, fold, durationH, party: groupSize });
      setSubmitting(false);
      const options = result.ok ? result.data.options.filter(o =>
        (!params.exactDigest || o.termsDigest === params.exactDigest) &&
        (!pinned || String(o.sourceVersion) === params.exactSourceVersion)) : [];
      if (!result.ok || !options.length) { if (!result.ok && isTemporaryFailure(result)) Alert.alert(tr('buddyBooking.couldNotCheckAppointment'), tr('buddyBooking.portavaDidNotAnswerSoNothingSent'));
        else Alert.alert(tr('buddyBooking.appointmentUnavailable'), !result.ok && result.error === 'invalid_appointment_time'
          ? tr('buddyBooking.checkLocalTimeChooseOccurrenceIfHour')
          : tr('buddyBooking.thereNoVerifiedOfferMeetingPlaceTime'));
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
        Alert.alert(tr('buddyBooking.noReplyYet'), openKey
          ? tr('buddyBooking.yourRequestMayHaveBeenSentCan')
          : tr('buddyBooking.yourRequestMayHaveBeenSentCheck')); if (!openKey) await sent.look(() => findSentBooking({ ...asked, packageId: asked.packageId ?? null, tripId: asked.tripId ?? null, notes: params.layoverSessionId ? undefined : asked.notes ?? null /* the server adds the meeting place to those of a layover */ }, sentAt));
        return;
      }
      if (res.error === 'invalid_appointment_time') {
        Alert.alert(tr('buddyBooking.checkTheMeetingTime'), tr('buddyBooking.chooseFutureTimeMeetingTimeZoneRepeated'));
        return;
      }
      if (res.error === 'booking_terms_changed') {
        await load(selectedPackage?.id);
        Alert.alert(tr('buddyBooking.reviewUpdatedBooking'), tr('buddyBooking.theBookingDetailsChangedCheckCurrent'));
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
      Alert.alert(tr('buddyBooking.bookingFailed'), refusal.body);
      return;
    }
    const bookingId = res.data.booking?.id;
    if (bookingId) {
      if (material) {pendingKeys.current.delete(material);await storage?.setItem(storageKey,'').catch(()=>{});} const lost = whatWasNotKept(asked, res.data); if (lost) Alert.alert(tr('buddyBooking.notEverythingSaved'), joinSentences(tr('buddyBooking.requestWasSent'), lost));
      router.replace({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: bookingId, fromCheckout: '1' } });
    }
  };

  const handleBook = async () => {
    if (!buddy || !policyAccepted || submitting || unavailableReason || ineligibleReason) return;
    if (!date.trim()) { Alert.alert(tr('buddyBooking.missingDate'), tr('buddyBooking.pleaseSelectBookingDate')); return; } if (params.layoverSessionId && !time) { Alert.alert(tr('buddyBooking.missingStartTime'), tr('buddyBooking.chooseStartTimeAirportsLocalTime')); return; }
    if (blockedDates.includes(date)) {
      Alert.alert(tr('buddyBooking.dateUnavailable'), tr('buddyBooking.thisBuddyNotAvailableDatePleasePick'));
      return;
    }
    if (!location.trim()) { Alert.alert(tr('buddyBooking.missingLocation'), tr('buddyBooking.pleaseEnterMeetupLocation')); return; }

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
      <BuddyPageHeader title={tr('buddyBooking.bookABuddy')} />
      <EmptyState icon={Users} title={tr('buddyBooking.thisIsYourOwnProfile')} description={tr('buddyBooking.youCannotBookYourself')}
        primaryAction={{ label: tr('buddyBooking.openYourBuddyDashboard'), onPress: () => router.replace('/(rent-a-buddy)/buddy-dashboard' as any) }} />
    </View>
  );

  if (loading || error || !buddy) return (
    <View style={styles.page}>
      <BuddyPageHeader title={tr('buddyBooking.bookABuddy')} />
      {loading ? <TravelLoadingState label={tr('common.loading')} />
        : <View style={{ paddingTop: space.lg }}><TravelErrorState title={tr('buddyBooking.couldntLoad')} sub={error ?? undefined} onRetry={() => load(selectedPackage?.id)} /></View>}
    </View>
  );

  return (
    <KeyboardSafeScrollView style={styles.page}>
      <BuddyPageHeader title={tr('buddyBooking.bookABuddy')} />

      <FormScrollView contentContainerStyle={{ paddingBottom: barInset }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        {/* Feature-closed banner — persistent, above the form. */}
        {unavailableReason && (
          <View style={styles.unavailableBanner} accessibilityRole="alert" testID="booking-unavailable-banner">
            <Info size={15} color={color.deep} />
            <View style={{ flex: 1 }}>
              <Text style={styles.unavailableTitle}>{tr('buddyBooking.notAvailableYet')}</Text>
              <Text style={styles.unavailableBody}>{unavailableReason}</Text>
            </View>
          </View>
        )}

        {/* The gate the traveller can clear — persistent, and it carries the way out. */}
        {actionableRefusal && (
          <View style={styles.unavailableBanner} accessibilityRole="alert" testID="booking-action-banner">
            <Shield size={15} color={color.deep} />
            <View style={{ flex: 1 }}>
              <Text style={styles.unavailableTitle}>{tr('buddyBooking.verificationNeeded')}</Text>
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
              <Text style={styles.unavailableTitle}>{tr('buddyBooking.ageRequirement')}</Text>
              <Text style={styles.unavailableBody}>{ineligibleReason}</Text>
            </View>
          </View>
        )}

        {/* Buddy summary */}
        <View style={styles.buddyRow}>
          <View style={styles.buddyAvatar}>
            <Text style={styles.buddyInitial}>{letterOf(buddy.displayName ?? '?')}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.buddyName}>{buddy.displayName ?? tr('buddyBooking.localBuddy')}</Text>
            <Text style={styles.buddyCity}>{placeWithCountry(buddy.city, buddy.country)}</Text>
          </View>
          {buddy.verified && (
            <View style={styles.verifiedPill}>
              <CheckCircle size={12} color={color.success} />
              <Text style={styles.verifiedText}>{tr('buddyBooking.verified')}</Text>
            </View>
          )}
        </View>

        {/* Package selector */}
        {!params.layoverSessionId && packages.length > 0 && (
          <Section title={tr('buddyBooking.package')}>
            <View style={styles.pkgList}>
              <Pressable
                style={[styles.pkgOption, !selectedPackage && styles.pkgOptionActive]}
                onPress={() => { setSelectedPackage(null); }}
              >
                <Text style={[styles.pkgOptionText, !selectedPackage && styles.pkgOptionTextActive]}>{hourlyRate == null ? tr('buddyBooking.hourlyPriceUnavailable') : tr('buddyBooking.hourlyRateHr', { usd: dollarsText(hourlyRate) })}</Text>
              </Pressable>
              {packages.map(pkg => (
                <Pressable
                  key={pkg.id}
                  style={[styles.pkgOption, selectedPackage?.id === pkg.id && styles.pkgOptionActive]}
                  onPress={() => { setSelectedPackage(pkg); setDuration(pkg.durationH * 3600); setCategory(pkg.category as BuddyCategory); }}
                >
                  <Text style={[styles.pkgOptionText, selectedPackage?.id === pkg.id && styles.pkgOptionTextActive]}>
                    {isolate(pkg.title)} · {dollarsText(pkg.priceUsd)} · {formatSpan(pkg.durationH, 'hour')}
                  </Text>
                </Pressable>
              ))}
            </View>
          </Section>
        )}

        {/* Category */}
        {!params.layoverSessionId && !selectedPackage && (
          <Section title={tr('buddyBooking.typeOfExperience')}>
            <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.sm, paddingVertical: space.xs }}>
              {/* What this Buddy offers, and a wish of one's own; a Buddy without a list leaves the choice open. */}
              {CATEGORIES.filter(c => !buddy.categories?.length || buddy.categories.includes(c.key) || c.key === 'other' || c.key === category).map(c => (
                <Pressable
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

        {params.previousOuting && <ProductTerms title={tr('buddyBooking.previouslyAcceptedOuting')} value={params.previousOuting}/>}
        {params.gapPreview && <ProductTerms value={params.gapPreview} title={tr('buddyBooking.outingAndFirmReturn')} />}
        {params.marketOfferId && <Section title={tr('buddyBooking.marketplaceProposal')}>
          {!!params.marketStartsAt && <Text>{tr('buddyBooking.proposedStart', { marketStartsAt: dayTime(params.marketStartsAt) })}</Text>}
          {!!params.marketMessage && <Text>{params.marketMessage}</Text>}
          {!!params.marketServices && <ProductTerms value={params.marketServices} title={tr('buddyBooking.includedServices')} />}
          {!!params.marketAddons && <ProductTerms value={params.marketAddons} title={tr('buddyBooking.offeredAddOns')} />}
          <Text>{params.marketPayment==='full_in_app' ? tr('buddyBooking.paymentInApp') : tr('buddyBooking.paymentCashBalance')}</Text>
        </Section>}
        {params.layoverSessionId ? <Section title={tr('buddyBooking.layoverSpecialist')}><Text testID="layover-booking-window">{tr('buddyBooking.yourChosenSlotWillCheckedAgainBefore', { layoverBookingWindowCopy: layoverBookingWindowCopy(params.bookingStartsAt, params.bookingEndsBy, params.timezone) })}</Text></Section> : null}
        {bookingPackage?.studioContent && <ProductTerms value={bookingPackage.studioContent} title={tr('buddyBooking.experienceEdition', { studioEdition: bookingPackage.studioEdition ?? '' })} />}
        <Section title={tr('buddyBooking.dateTime')}>
          <View style={styles.row}>
            <View style={[styles.inputWrap, { flex: 1 }]}>
              <Text style={styles.inputLabel}>{tr('buddyBooking.date')}</Text>
              <Pressable
                style={[styles.input, styles.inputTrigger]}
                onPress={() => setShowDatePicker(true)}
              >
                <Calendar size={14} color={date ? color.ink : color.haze} />
                <Text style={date ? styles.inputTriggerText : styles.inputPlaceholder} numberOfLines={2}>
                  {date ? formatDisplayDate(fromISODate(date) ?? new Date()) : tr('buddyBooking.selectDate')}
                </Text>
              </Pressable>
            </View>
            <View style={[styles.inputWrap, { flex: 1 }]}>
              <Text style={styles.inputLabel}>{params.layoverSessionId ? tr('buddyBooking.startTime', { timezone: params.timezone ?? tr('buddyBooking.airportLocalTime') }) : tr('buddyBooking.startTimeOptional')}</Text>
              <Pressable
                style={[styles.input, styles.inputTrigger]}
                onPress={() => setShowTimePicker(true)}
              >
                <Clock size={14} color={time ? color.ink : color.haze} />
                <Text style={time ? styles.inputTriggerText : styles.inputPlaceholder} numberOfLines={2}>
                  {time ? (fromHHmm(time) ? formatDisplayTime(fromHHmm(time)!) : time) : tr('buddyBooking.selectOptional')}
                </Text>
              </Pressable>
            </View>
          </View>
        </Section>

        {!!time && !params.layoverSessionId && (
          <Section title={tr('buddyBooking.meetingTimeZone')}>
            <TextInput style={[styles.input, ltrInput()]} accessibilityLabel={tr('buddyBooking.meetingTimeZone')} value={timeZone}
              autoCapitalize="none" autoCorrect={false} onChangeText={setTimeZone} />
            <Text style={styles.inputLabel}>{tr('buddyBooking.forRepeatedHourWhenClocksChange')}</Text>
            <View style={{ flexDirection: 'row', gap: space.sm }}>
              {[tr('buddyBooking.firstOccurrence'), tr('buddyBooking.secondOccurrence')].map((label, i) => (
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
          <Text>{tr('buddyBooking.linkServiceTimeBookingStatusMyTrip', { value: linkTrip?'✓ ':'' })}</Text>
        </Pressable>}

        {/* Duration */}
        {!selectedPackage && (
          <Section title={tr('buddyBooking.duration')}>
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
        <Section title={tr('buddyBooking.groupSize')}>
          <View style={styles.stepper}>
            <Pressable accessibilityRole="button" accessibilityLabel={tr('buddyBooking.onePersonLess')} style={styles.stepBtn} onPress={() => setGroupSize(g => Math.max(1, g - 1))}>
              <Text style={styles.stepBtnText}>−</Text>
            </Pressable>
            <Text style={styles.stepValue}>{tr('buddyBooking.persons', { count: groupSize })}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={tr('buddyBooking.onePersonMore')} style={styles.stepBtn} onPress={() => setGroupSize(g => Math.min(20, g + 1))}>
              <Text style={styles.stepBtnText}>+</Text>
            </Pressable>
          </View>
        </Section>

        {/* Meetup location */}
        <Section title={tr('buddyBooking.meetupLocation')}>
          <View style={styles.locationNotice}>
            <Shield size={13} color={color.success} />
            <Text style={styles.locationNoticeText}>{tr('buddyBooking.allInitialMeetupsMustPublicAccessible')}</Text>
          </View>
          <Text style={[styles.inputLabel, { marginTop: space.sm }]}>{tr('buddyBooking.suggestedPublicZones')}</Text>
          {PUBLIC_ZONES.map((zone, i) => (
            <Pressable
              key={zone.value}
              style={[styles.zoneOption, zoneIndex === i && styles.zoneOptionActive]}
              onPress={() => { setZoneIndex(i); setCustomZone(''); }}
            >
              <MapPin size={12} color={zoneIndex === i ? color.signal : color.mute} />
              <Text style={[styles.zoneOptionText, zoneIndex === i && styles.zoneOptionTextActive]}>{zone.label}</Text>
              {zoneIndex === i && <CheckCircle size={14} color={color.signal} />}
            </Pressable>
          ))}
          <Text style={[styles.inputLabel, { marginTop: space.md }]}>{tr('buddyBooking.orDescribeSpecificSpot')}</Text>
          <TextInput
            style={styles.input}
            value={meetingPlaceText(customZone)}
            onChangeText={v => { setCustomZone(meetingPlaceStored(v)); setZoneIndex(null); }} maxLength={LONGEST_PLACE}
            placeholder={tr('buddyBooking.eGLouvreMainEntranceNearPyramid')}
            placeholderTextColor={color.mute}
          />
        </Section>

        {/* Safety preferences */}
        <Section title={tr('buddyBooking.safetyPreferences')}>
          <Pressable
            style={styles.safePrefRow}
            accessibilityRole="switch"
            accessibilityState={{ checked: safeReturn }}
            onPress={() => setSafeReturn(on => !on)}
            testID="checkout-safe-return"
          >
            <View style={{ flex: 1 }}>
              <Text style={styles.safePrefLabel}>{SAFE_RETURN_CHECK_IN}</Text>
              <Text style={styles.safePrefSub}>{joinSentences(SAFE_RETURN_CHECK_IN_SUB, time ? null : tr('buddyBooking.withoutStartTimeItCounts'))}</Text>
            </View>
            <View style={[styles.safeToggle, safeReturn && styles.safeToggleOn]}>
              <Text style={[styles.safeToggleText, safeReturn && styles.safeToggleTextOn]}>{safeReturn ? tr('buddyBooking.on') : tr('buddyBooking.off')}</Text>
            </View>
          </Pressable>
          <View style={styles.safePrefRow} testID="checkout-share-location-help">
            <View style={{ flex: 1 }}>
              <Text style={styles.safePrefLabel}>{tr('buddyBooking.wantToShareLocation')}</Text>
              <Text style={styles.safePrefSub}>{tr('buddyBooking.howToShareLocation', { button: tr('common.choose'), line: tr('buddyHost.shareLocationTrustedCircle'), option: tr('safety.shareMyApproximateArea') })}</Text>
            </View>
          </View>
        </Section>

        {/* Notes */}
        <Section title={tr('buddyBooking.notesOptional')}>
          <TextInput
            style={[styles.input, styles.notesInput]}
            value={notes}
            onChangeText={setNotes}
            placeholder={tr('buddyBooking.tellBuddyWhatYoureHopingExperience')}
            placeholderTextColor={color.mute}
            multiline
            numberOfLines={3}
          />
        </Section>

        {reviewedCard && <Section title={tr('buddyBooking.paymentTerms')}>
          <Text>{tr('buddyBooking.tipForUsd', { displayName: buddy.displayName || tr('buddyBooking.yourBuddy') })}</Text>
          <TextInput style={styles.input} accessibilityLabel={tr('buddyBooking.designatedTipInUsd')} keyboardType="decimal-pad" value={tip} onChangeText={setTip} placeholder="0.00" />
          {fixedPrice && <>
            {milestones.map((m,i)=><View key={i}>
              <TextInput style={styles.input} accessibilityLabel={tr('buddyBooking.milestoneName', { i: i+1 })} placeholder={tr('buddyBooking.serviceMilestone')} maxLength={120} value={m.label}
                onChangeText={label=>setMilestones(rows=>rows.map((r,n)=>i===n?{...r,label}:r))} />
              <TextInput style={styles.input} accessibilityLabel={tr('buddyBooking.milestonePriceInUsd', { i: i+1 })} placeholder={tr('buddyBooking.usd')} keyboardType="decimal-pad" value={m.price}
                onChangeText={price=>setMilestones(rows=>rows.map((r,n)=>i===n?{...r,price}:r))} />
              <SmallButton label={tr('buddyBooking.removeMilestone', { i: i+1 })} onPress={()=>setMilestones(rows=>rows.filter((_,n)=>n!==i))}/>
            </View>)}
            {milestones.length<32 && <SmallButton label={tr('buddyBooking.addAPricedMilestone')} onPress={()=>setMilestones(rows=>[...rows,{label:'',price:''}])}/>}
          </>}
        </Section>}
        <Section title={tr('buddyBooking.bookingTotal')}>
          <Text style={styles.pkgOptionText}>{reviewedTotalMinor === null ? tr('buddyBooking.priceUnavailable') : tr('buddyBooking.forYourGroup', { withCode: formatWithCode((reviewedTotalMinor / 100).toFixed(2), 'USD') })}</Text>
        </Section>

        {/* Payment explanation */}
        <View style={[styles.paymentNotice, { marginHorizontal: space.lg, marginTop: space.xl }]}>
          <Info size={13} color={color.deep} />
          <Text style={styles.paymentNoticeText}>
            {tr('buddyBooking.sendingBookingRequestDoesNotCollect')}
          </Text>
        </View>

        {/* Notice */}
        <View style={styles.confirmNotice}>
          <AlertTriangle size={14} color={color.warn} />
          <Text style={styles.confirmNoticeText}>
            {time && !params.layoverSessionId ? tr('buddyBooking.yourBuddyReviewsOfferFirstReturnBooking') : tr('buddyBooking.yourRequestSentBuddyReviewBookingConfirmed')}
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
            <Text style={styles.legalTitle}>{tr('buddyBooking.communityCompanionshipOnly')}</Text>
          </View>
          <Text style={styles.legalBody}>
            {trx('buddyBooking.rentBuddyLocalGuideTravelCompanionship', { text: <Text style={{ fontWeight: '700' }}>{tr('buddyBooking.not')}</Text>, numbers: emergency.numbers })


}{emergency.confirm ? `\n${emergency.confirm}` : ''}
          </Text>
        </View>

        {/* Policy checkbox */}
        <Pressable
          style={styles.policyRow}
          onPress={() => setPolicyAccepted(v => !v)}
        >
          <View style={[styles.checkbox, policyAccepted && styles.checkboxChecked]}>
            {policyAccepted && <Text style={styles.checkmark}>✓</Text>}
          </View>
          <Text style={styles.policyText}>
            {tr('buddyBooking.iConfirmBookingCulturalSocialPractical')}
          </Text>
        </Pressable>
      </FormScrollView>

      {/* Confirm button */}
      <View style={[styles.stickyBottom, { paddingBottom: insets.bottom + space.md }]} onLayout={onBarLayout}>
        <SentCheckNotice check={sent} what="booking request" onOpen={(id, sure) => router[sure ? 'replace' : 'push']({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id } })} />
        <Pressable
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
              ? tr('buddyBooking.notAvailableYet')
              : ineligibleReason ? tr('buddyBooking.ageRequirementNotMet') : submitting ? tr('buddyBooking.sendingRequest') : tr('buddyBooking.requestBooking')}
          </Text>
        </Pressable>
      </View>

      <GlobalCalendarPicker
        visible={showDatePicker}
        mode="single"
        value={date || null}
        allowPast={false}
        disabledDates={blockedDates}
        disabledDatesNote={tr('buddyBooking.crossedOutDatesUnavailableBuddyAway')}
        onConfirm={(v) => { setDate(v ?? ''); setShowDatePicker(false); }}
        onCancel={() => setShowDatePicker(false)}
        title={tr('buddyBooking.selectBookingDate')}
      />
      <GlobalTimePicker
        visible={showTimePicker}
        value={time || null}
        allowClear
        onChange={(v) => { setTime(v ?? ''); setShowTimePicker(false); }}
        onClose={() => setShowTimePicker(false)}
        title={tr('buddyBooking.selectStartTime')}
      />

      <Modal visible={offers !== null} onRequestClose={() => setOffers(null)} animationType="slide">
        <ScrollView contentContainerStyle={{ padding: space.lg, paddingTop: insets.top + space.lg }}>
          <Text style={styles.headerTitle}>{tr('buddyBooking.reviewAppointmentOffer')}</Text>
          {(offers?.options ?? []).map(option => (
            <View key={option.termsDigest} style={{ paddingVertical: space.md, gap: space.sm }}>
              <Text style={styles.inputLabel}>{dotted(meetingPlaceText(option.meetingPlace), appointmentWords({ date, time }, timeZone))}</Text>
              <Text>{option.startsAt ? tr('buddyBooking.onThisPhonesClock', { dateTime: dayTime(option.startsAt) }) : null}</Text>
              <Text>{tr('buddyBooking.travelers', { span: formatSpan(durationH, 'hour', 'long'), count: groupSize, withCode: totalUsd == null ? tr('buddyBooking.usd') : formatWithCode(totalUsd.toFixed(2), 'USD') })}</Text>
              {settlementTerms && <Text>{tr('buddyBooking.designatedTipFor', { displayName: buddy.displayName || tr('buddyBooking.yourBuddy'), withCode: formatWithCode((settlementTerms.tipMinor/100).toFixed(2), 'USD') })}</Text>}
              {settlementTerms?.milestones.map(m=><Text key={m.id}>{isolate(m.label)} · {formatWithCode((m.amountMinor/100).toFixed(2), 'USD')}</Text>)}
              <Text>{option.requireEta ? tr('buddyBooking.serviceRadiusVerifiedArrivalRequired', { distance: formatDistance(option.radiusM / 1000, 'km') }) : tr('buddyBooking.serviceRadius', { distance: formatDistance(option.radiusM / 1000, 'km') })}</Text>
              {option.budgetMinor !== null && <Text>{tr('buddyBooking.budget', { withCode: formatWithCode((option.budgetMinor/100).toFixed(2), 'USD') })}</Text>}
              {Object.entries(option.required).map(([key,level]) => <Text key={key}>{tr('buddyBooking.required5', { key: criterion.wish(key, level) })}</Text>)}
              {Object.entries(option.preferred).map(([key,level]) => <Text key={key}>{tr('buddyBooking.preferred5', { key: criterion.wish(key, level) })}</Text>)}
              <Pressable accessibilityRole="button" style={styles.pkgOption} disabled={submitting}
                onPress={() => void once(() => submitBooking(offers!.acceptSafety,option))}>
                <Text style={styles.pkgOptionText}>{tr('buddyBooking.requestThisOffer')}</Text>
              </Pressable>
            </View>
          ))}
          <Pressable accessibilityRole="button" style={styles.pkgOption} onPress={() => setOffers(null)}><Text>{tr('buddyBooking.editAppointment')}</Text></Pressable>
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
  refusalActionText: { ...t.small, fontWeight: '700', color: color.onInk, flexShrink: 1 },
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
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: space.md },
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
  legalTitle: { ...t.small, fontWeight: '700', color: color.ink, letterSpacing: 0.2, flexShrink: 1 },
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
  confirmBtnText: { ...t.bodyStrong, color: color.onInk, flexShrink: 1 },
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
  return joinSentences(
    // The place of a layover is in its notes, whatever the server knows.
    asked.meetupLocation && !asked.layoverSessionId && !kept.booking?.meetingPlace
      ? tr('buddyBooking.requestSentWithoutPlace') : null,
    asked.safeReturnEnabled && kept.safeReturnStored !== true
      ? tr('buddyBooking.requestSentWithoutSafeReturn') : null,
  );
}

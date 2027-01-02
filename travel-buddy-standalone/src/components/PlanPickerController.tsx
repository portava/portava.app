/**
 * PlanPickerController — global "Add to Trip Plan" flow.
 *
 * Two-step sheet:
 *   Step 1 — Pick a trip (only trips where the user has plan-edit permission)
 *   Step 2 — Optional day / time selector → Confirm
 *
 * Usage: call `usePlanPicker().open(source)` from any card.
 * Track whether a source was already added with `usePlanPicker().isAdded(sourceId)`.
 */
import React, {
  createContext, useContext, useState, useCallback, useRef, useEffect, useLayoutEffect, useMemo,
} from 'react';
import {
  View, Text, Pressable, ScrollView, StyleSheet, Animated,
} from 'react-native'; import { Modal } from './ui/Modal.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { Check, KeyRound, Luggage, Ticket, WifiOff } from 'lucide-react-native';
import { space, radius, shadow } from '../theme/tokens.ts';
import { brand } from '../theme/brand.ts';
import { SHEET_PAD, SheetButton, SheetEnd, SheetFoot, SheetHandle, SheetHeader, SheetLabel, SheetMessage, SheetSkeleton, sheetLook } from './ui/SheetParts.tsx';
import { SheetNewTicket, SheetTicket } from './ui/SheetTicket.tsx';
import { fetchPlanEditableTrips, createPlanItem, addMeetupToPlan, addPlaceToPlan } from '../features/trips/planning/tripPlan.ts';
import type { EditableTripRow } from '../features/trips/planning/tripPlan.ts';
import type { TripPlanCategory, TripPlanLockType } from '../types/models.ts';
import { useSession } from '../context/SessionContext.tsx';
import { useRankOutcome, type RankSurface } from '../hooks/useRankOutcome.ts';
import { DatePickerField } from './DateTimePickerField'; import { DAY_NEEDED, whenOf } from '../lib/planTime.ts'; import { showMeetupDayTime } from '../lib/meetupTime.ts';
import { LockTypeSelector } from './itinerary/LockTypeSelector.tsx'; import { errorCopy, UNCONFIRMED_CHANGE } from '../lib/errorCopy.ts';

// ── Source descriptor ─────────────────────────────────────────────────────────

export interface PlanPickerSource {
  id: string;
  type: 'meetup' | 'place' | 'hidden_gem' | 'experience' | 'compass_suggestion' | string;
  title: string;
  city?: string;
  category?: string;
  locationName?: string;
  /** ISO datetime string — pre-fills date + time pickers on the confirm step */
  confirmedTime?: string;
  /** Latitude for itinerary map pin placement. Null when coordinates are unavailable. */
  lat?: number | null;
  /** Longitude for itinerary map pin placement. Null when coordinates are unavailable. */
  lng?: number | null;
  /**
   * The rank_events surface this item's IMPRESSION was written under, when the
   * item reached the picker from a served feed. Discovery hands 'discovery';
   * anything opened from a surface that served nothing hands nothing, and the
   * trip_add report is then a no-op — an outcome with no impression to match is
   * noise the server would 404 or attach to a stale row.
   *
   * It is the surface of the SERVE, never the screen the sheet is drawn on —
   * the same contract PlaceCard's `rankSurface` prop carries.
   */
  rankSurface?: RankSurface | null;
  /** Session UUID from the originating feed response, when that feed returns one. */
  rankSessionId?: string | null;
  /** DV-46: the served item's own `recommendationId`, echoed on the trip_add report when present. */
  rankRecommendationId?: string | null;
}

// ── Context ───────────────────────────────────────────────────────────────────

type OpenFn = (source: PlanPickerSource) => void;

interface PlanPickerContextValue {
  open: OpenFn;
  isAdded: (sourceId: string) => boolean;
}

const PlanPickerContext = createContext<PlanPickerContextValue | null>(null);

// ── Category mapping ──────────────────────────────────────────────────────────

function sourceToCategory(type: string, category?: string): TripPlanCategory {
  if (type === 'meetup' || type === 'plan') return 'meeting_point';
  if (type === 'dining')                    return 'dining';
  if (type === 'transport')                 return 'transport';
  if (type === 'accommodation')             return 'accommodation';
  // honour an explicit category hint from the source descriptor
  if (category === 'meeting_point')         return 'meeting_point';
  if (category === 'dining')                return 'dining';
  if (category === 'transport')             return 'transport';
  if (category === 'accommodation')         return 'accommodation';
  return 'activity';
}

// ── Date helpers ──────────────────────────────────────────────────────────────

function dateToDayStr(d: Date): string {
  const y  = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const dy = String(d.getDate()).padStart(2, '0');
  return `${y}-${mo}-${dy}`;
}

function dateToHHMM(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function buildTimestamp(date: Date | null, time: Date | null): string | undefined {
  if (!date || !time) return undefined;
  return `${dateToDayStr(date)}T${dateToHHMM(time)}:00`;
}

// ── Provider ──────────────────────────────────────────────────────────────────

type Step = 'pick_trip' | 'pick_time';

export function PlanPickerControllerProvider({ children }: { children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  const { isAuthed, userId } = useSession();

  const [sheetOpen, setSheetOpen] = useState(false);
  const [step, setStep]           = useState<Step>('pick_trip');
  const [source, setSource]       = useState<PlanPickerSource | null>(null);
  const [trips, setTrips]         = useState<EditableTripRow[]>([]);
  const [loadingTrips, setLoadingTrips] = useState(false);
  // "No trips with edit access yet" is a PERMISSION claim. A read that failed
  // has not established it, and this state is what keeps the two apart.
  const [tripsLoadError, setTripsLoadError] = useState<string | null>(null);
  const [tripsAttempt, setTripsAttempt] = useState(0);
  const [selectedTrip, setSelectedTrip] = useState<EditableTripRow | null>(null);

  const [dayDate, setDayDate]   = useState<Date | null>(null);
  const [startsAt, setStartsAt] = useState<Date | null>(null);
  const [lockType, setLockType] = useState<TripPlanLockType>('flexible');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError]           = useState<string | null>(null);

  // The trip_add rung of the Discovery funnel (migration 2894). `source` carries
  // the surface its impression was served under, so a source that came from no
  // served feed leaves this null and every report is a no-op.
  const { reportTripAdd } = useRankOutcome({
    surface:   source?.rankSurface ?? null,
    sessionId: source?.rankSessionId ?? null,
  });

  // Per-source added tracking — persists across open() calls in this session
  const [addedSourceIds, setAddedSourceIds] = useState<Set<string>>(new Set());

  // Toast
  const [toast, setToast] = useState<string | null>(null);
  const toastY = useRef(new Animated.Value(80)).current;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    Animated.spring(toastY, { toValue: 0, useNativeDriver: true }).start();
    setTimeout(() => {
      Animated.timing(toastY, { toValue: 80, duration: 220, useNativeDriver: true }).start(() => setToast(null));
    }, 2500);
  }, [toastY]);

  // This provider outlives both the card and the account that opened it.
  // `attempt` is the open card, `account` the signed-in traveler: a reply may
  // only touch the sheet of its own attempt, and the state of its own account.
  const attempt = useRef(0);
  const account = useRef(0);
  const [owner, setOwner] = useState(userId);
  if (owner !== userId) {
    setOwner(userId);
    setSheetOpen(false); setSource(null); setSelectedTrip(null); setTrips([]);
    setAddedSourceIds(new Set()); setSubmitting(false); setError(null); setToast(null);
  }
  useLayoutEffect(() => () => { account.current++; attempt.current++; }, [userId]);

  // Load editable trips when sheet opens
  useEffect(() => {
    if (!sheetOpen || !isAuthed) return;
    let stale = false;
    setLoadingTrips(true);
    setTripsLoadError(null);
    fetchPlanEditableTrips()
      .then((rows) => { if (!stale) setTrips(rows); })
      .catch(() => {
        if (stale) return;
        setTrips([]);
        setTripsLoadError("Couldn't load the trips you can add to. Please try again.");
      })
      .finally(() => { if (!stale) setLoadingTrips(false); });
    return () => { stale = true; };
  }, [sheetOpen, isAuthed, userId, tripsAttempt]);

  const open: OpenFn = useCallback((src) => {
    attempt.current++; setSubmitting(false);
    setSource(src);
    setSelectedTrip(null);
    // Pre-fill date + time from confirmedTime when provided (e.g. confirmed meetup)
    if (src.confirmedTime) {
      const { day, hour } = whenOf(src.confirmedTime, src.confirmedTime);
      setDayDate(day);
      setStartsAt(hour);
    } else {
      setDayDate(null);
      setStartsAt(null);
    }
    setLockType('flexible');
    setError(null);
    setStep('pick_trip');
    setSheetOpen(true);
  }, []);

  const close = useCallback(() => {
    setSheetOpen(false);
  }, []);

  const handleCreateTrip = useCallback(() => {
    close();
    router.push('/trip/new' as any);
  }, [close]);

  const handlePickTrip = useCallback((trip: EditableTripRow) => {
    setSelectedTrip(trip);
    // Preserve prefilled date/time when source carried a confirmedTime (e.g. confirmed meetup)
    if (!source?.confirmedTime) {
      setDayDate(null);
      setStartsAt(null);
    }
    setError(null);
    setStep('pick_time');
  }, [source]);

  const handleConfirm = useCallback(async () => {
    if (!source || !selectedTrip || submitting) return;
    const mine = attempt.current, owned = account.current;
    const onScreen = () => mine === attempt.current, sameAccount = () => owned === account.current;
    if (source.type !== 'meetup' && startsAt && !dayDate) { setError(DAY_NEEDED); return; }
    setError(null);
    setSubmitting(true);

    try {
      if (source.type === 'meetup') {
        await addMeetupToPlan(source.id, selectedTrip.id, { lockType });
      } else {
        try {
          await addPlaceToPlan(source.id, selectedTrip.id, {
            dayDate:  dayDate  ? dateToDayStr(dayDate)                    : undefined,
            startsAt: buildTimestamp(dayDate, startsAt),
            lockType,
          });
        } catch (placeErr: any) {
          if (!sameAccount()) return; // the second write would go out as somebody else
          const msg = (placeErr.message ?? '').toLowerCase();
          if (msg.includes('404') || msg.includes('not found') || msg.includes('no place')) {
            await createPlanItem(selectedTrip.id, {
              title:        source.title,
              category:     sourceToCategory(source.type, source.category),
              sourceType:   'place',
              sourceId:     source.id,
              locationName: source.locationName ?? source.city,
              dayDate:      dayDate  ? dateToDayStr(dayDate)              : undefined,
              startsAt:     buildTimestamp(dayDate, startsAt),
              lockType,
            });
          } else {
            throw placeErr;
          }
        }
      }

      if (!sameAccount()) return;

      // The add COMMITTED — report the funnel rung. Fire-and-forget by
      // construction (useRankOutcome swallows everything), so a failed report
      // can never turn a successful add into a visible error.
      //
      // Deliberately not reported on the duplicate branch below: that path means
      // the item was already in the trip, so nothing was added and the intent it
      // would record was recorded the first time. Reporting there would count
      // one commitment twice on a table whose other outcomes are counted once.
      reportTripAdd(source.id, source.rankRecommendationId);

      setAddedSourceIds((prev) => {
        const next = new Set(prev);
        next.add(source.id);
        return next;
      });
      if (onScreen()) close();
      showToast(`Added to "${selectedTrip.title}"`);
    } catch (e: any) {
      if (!sameAccount()) return;
      const msg = (e.message ?? '').toLowerCase();
      if (msg.includes('duplicate') || msg.includes('409') || msg.includes('already')) {
        setAddedSourceIds((prev) => {
          const next = new Set(prev);
          next.add(source.id);
          return next;
        });
        if (onScreen()) close();
        showToast(`Already in "${selectedTrip.title}". No duplicate added.`);
      } else if (onScreen()) {
        setError(errorCopy(e, 'Could not add item. Please try again.', UNCONFIRMED_CHANGE));
      } else {
        showToast(`Couldn't add "${source.title}". Please try again.`);
      }
    } finally {
      if (onScreen()) setSubmitting(false);
    }
  }, [source, selectedTrip, dayDate, startsAt, lockType, submitting, close, showToast, reportTripAdd]);

  const contextValue = useMemo<PlanPickerContextValue>(() => ({
    open,
    isAdded: (sourceId: string) => addedSourceIds.has(sourceId),
  }), [open, addedSourceIds]);

  return (
    <PlanPickerContext.Provider value={contextValue}>
      {children}

      <Modal
        visible={sheetOpen}
        transparent
        animationType="slide"
        onRequestClose={close}
      >
        <Pressable accessible={false} tabIndex={-1} style={sheetLook.scrim} onPress={close} />
        <View style={[sheetLook.page, sheetLook.pageAtFoot, s.sheet]}>
          <SheetHandle />
          <SheetHeader
            title="Add to Trip Plan"
            subtitle={source ? [source.title, source.city].filter(Boolean).join(', ') : null}
            onClose={close} closeLabel="Close plan picker"
            onBack={step === 'pick_time' ? () => setStep('pick_trip') : undefined} backLabel="Back to trip selection"
          />

          {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}

          {!isAuthed ? (
            <SheetMessage icon={KeyRound} title="Sign in to add items to a trip plan." />
          ) : step === 'pick_trip' ? (
            /* ── Step 1: pick a trip ── */
            loadingTrips ? (
              <SheetSkeleton rows={3} round={false} face={64} label="Loading your trips" />
            ) : tripsLoadError ? (
              <SheetMessage icon={WifiOff} failed title={tripsLoadError} action={{ label: 'Try again', onPress: () => setTripsAttempt((n) => n + 1) }} />
            ) : trips.length === 0 ? (
              <SheetMessage icon={Luggage} title="No trips with edit access yet." text="Create a trip or ask the trip owner to grant you edit permission." />
            ) : (
              <ScrollView style={s.body} showsVerticalScrollIndicator={false}>
                <SheetLabel style={s.first}>Pick a trip</SheetLabel>
                {trips.map((trip) => (
                  <SheetTicket
                    key={trip.id} state="go" cover={trip.coverUrl}
                    title={trip.title} sub={trip.destinationCity || null}
                    onPress={() => handlePickTrip(trip)}
                  />
                ))}
                <SheetNewTicket label="Create new trip" onPress={handleCreateTrip} />
              </ScrollView>
            )
          ) : (
            /* ── Step 2: day / time + confirm ── */
            <>
            <ScrollView style={s.body} keyboardShouldPersistTaps="handled" contentContainerStyle={s.fields} showsVerticalScrollIndicator={false}>
              {selectedTrip && (
                <View style={s.chosen}>
                  <Ticket size={20} color={brand.ink} strokeWidth={2.2} />
                  <Text style={s.chosenText} numberOfLines={1}>{selectedTrip.title}</Text>
                </View>
              )}

              {/* A meetup goes into the plan at its own time: a day or an hour picked here was never sent. */}
              {source?.type === 'meetup' ? (
                <Text style={s.fieldLabel}>
                  {source.confirmedTime ? `At the meetup's own time: ${showMeetupDayTime(source.confirmedTime)}.` : "At the meetup's own time."}
                </Text>
              ) : (<>
              <Text style={s.fieldLabel}>
                Date <Text style={s.fieldOpt}>(optional)</Text>
              </Text>
              <DatePickerField
                value={dayDate} label="Date"
                onChange={setDayDate}
                onClear={() => { setDayDate(null); setStartsAt(null); }}
                placeholder="Select a date (optional)"
              />

              <Text style={s.fieldLabel}>
                Time <Text style={s.fieldOpt}>(optional)</Text>
              </Text>
              <DatePickerField
                mode="time"
                value={startsAt} label="Time"
                onChange={setStartsAt}
                onClear={() => setStartsAt(null)}
                placeholder="Pick a time"
              />
              </>)}

              <Text style={s.fieldLabel}>Autopilot handling</Text>
              <LockTypeSelector value={lockType} onChange={setLockType} />
            </ScrollView>
            <SheetFoot>
              <SheetButton label="Add to Plan" busy={submitting} disabled={submitting} onPress={handleConfirm} />
            </SheetFoot>
            </>
          )}
          <SheetEnd />
        </View>
      </Modal>

      {toast ? (
        <Animated.View
          style={[s.toast, { transform: [{ translateY: toastY }], bottom: insets.bottom + 84 }]}
          pointerEvents="none"
        >
          <Check size={20} color={brand.accent} strokeWidth={2.6} />
          <Text style={s.toastText}>{toast}</Text>
        </Animated.View>
      ) : null}
    </PlanPickerContext.Provider>
  );
}

export function usePlanPicker(): PlanPickerContextValue {
  const ctx = useContext(PlanPickerContext);
  return ctx ?? { open: () => {}, isAdded: () => false };
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  sheet: { maxHeight: '90%' },
  body: { flexGrow: 0, flexShrink: 1 },
  first: { paddingTop: 0, paddingBottom: space.md },
  error: { fontSize: 15, lineHeight: 21, fontWeight: '600', color: brand.strong, paddingHorizontal: SHEET_PAD, paddingBottom: space.md },
  fields: { gap: space.sm, paddingHorizontal: SHEET_PAD, paddingBottom: space.xs },
  chosen: { flexDirection: 'row', alignItems: 'center', gap: 10, alignSelf: 'flex-start', maxWidth: '100%', minHeight: 44, borderRadius: 22, backgroundColor: brand.tint, paddingHorizontal: 16, marginBottom: 4 },
  chosenText: { flexShrink: 1, fontSize: 16, lineHeight: 21, fontWeight: '800', letterSpacing: -0.35, color: brand.ink },
  fieldLabel: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, marginTop: space.sm },
  fieldOpt: { fontWeight: '400', color: brand.secondary },

  toast: { position: 'absolute', alignSelf: 'center', maxWidth: '92%', flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: brand.ink, paddingHorizontal: space.xl, paddingVertical: 14, borderRadius: radius.pill, ...shadow.float },
  toastText: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.paper },
});

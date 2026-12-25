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
  View, Text, Pressable, Modal, ScrollView, ActivityIndicator, StyleSheet, Animated,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { X, Check, MapPin, Plus } from 'lucide-react-native'; import { ChevronLeft } from './icons/directional.tsx';
import { color, space, radius, type as t, shadow, layout, avatar } from '../theme/tokens.ts';
import { fetchPlanEditableTrips, createPlanItem, addMeetupToPlan, addPlaceToPlan } from '../features/trips/planning/tripPlan.ts';
import type { EditableTripRow } from '../features/trips/planning/tripPlan.ts';
import type { TripPlanCategory, TripPlanLockType } from '../types/models.ts';
import { useSession } from '../context/SessionContext.tsx';
import { useRankOutcome, type RankSurface } from '../hooks/useRankOutcome.ts';
import { DatePickerField } from './DateTimePickerField'; import { DAY_NEEDED, whenOf } from '../lib/planTime.ts'; import { showMeetupDayTime } from '../lib/meetupTime.ts';
import { LockTypeSelector } from './itinerary/LockTypeSelector.tsx'; import { errorCopy, UNCONFIRMED_CHANGE } from '../lib/errorCopy.ts'; import { TryAgain } from './ui/TryAgain.tsx'; import { codeText, tr } from '../i18n/index.ts'; import { trx } from '../i18n/rich.ts'; import { shownName } from '../lib/location/shownPlace.ts';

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
        setTripsLoadError(tr('itinerary.couldntLoadTripsCanAddPleaseTry'));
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
          // Not a place the server keeps (an unknown route has no code, only the status): add it as an item of its own.
          if (placeErr?.status === 404) {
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
      showToast(tr('itinerary.addedTo', { title: selectedTrip.title }));
    } catch (e: any) {
      if (!sameAccount()) return;
      const alreadyInPlan = e?.code === 'duplicate';
      if (alreadyInPlan) {
        setAddedSourceIds((prev) => {
          const next = new Set(prev);
          next.add(source.id);
          return next;
        });
        if (onScreen()) close();
        showToast(tr('itinerary.alreadyNoDuplicateAdded', { title: selectedTrip.title }));
      } else if (onScreen()) {
        setError(errorCopy(e, tr('itinerary.couldNotAddItemPleaseTryAgain'), UNCONFIRMED_CHANGE));
      } else {
        showToast(tr('itinerary.couldntAddPleaseTryAgain', { title: shownName(source.title) }));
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
        <Pressable accessible={false} style={s.backdrop} onPress={close} />
        <View style={[s.sheet, { paddingBottom: insets.bottom + space.lg }]}>
          <View style={s.grab} />

          {/* Header */}
          <View style={s.head}>
            {step === 'pick_time' ? (
              <Pressable accessibilityRole="button" accessibilityLabel={tr('itinerary.backToTripSelection')} onPress={() => setStep('pick_trip')} hitSlop={layout.hitSlop} style={s.backBtn}>
                <ChevronLeft size={18} color={color.ink} />
              </Pressable>
            ) : null}
            <Text style={s.title}>{tr('itinerary.addToTripPlan')}</Text>
            <View style={{ flex: 1 }} />
            <Pressable accessibilityRole="button" accessibilityLabel={tr('itinerary.closePlanPicker')} onPress={close} hitSlop={layout.hitSlop} style={s.xBtn}>
              <X size={18} color={color.ink} />
            </Pressable>
          </View>

          {/* Source preview */}
          {source && (
            <View style={s.preview}>
              <View style={s.previewIcon}><MapPin size={16} color={color.onInk} /></View>
              <View style={{ flex: 1 }}>
                <Text style={s.previewTitle} numberOfLines={1}>{shownName(source.title)}</Text>
                <Text style={s.previewMeta} numberOfLines={1}>
                  {[source.category && codeText(source.category), source.city].filter(Boolean).join(' · ') || tr('itinerary.place')}
                </Text>
              </View>
            </View>
          )}

          {error ? <Text style={s.error}>{error}</Text> : null}

          {!isAuthed ? (
            <View style={s.emptyWrap}>
              <Text style={s.emptyText}>{tr('itinerary.signAddItemsTripPlan')}</Text>
            </View>
          ) : step === 'pick_trip' ? (
            /* ── Step 1: pick a trip ── */
            loadingTrips ? (
              <ActivityIndicator color={color.signal} style={{ marginVertical: space.xl }} />
            ) : tripsLoadError ? (
              <View style={s.emptyWrap}>
                <Text style={s.emptyText}>{tripsLoadError}</Text>
                <TryAgain onPress={() => setTripsAttempt((n) => n + 1)} />
              </View>
            ) : trips.length === 0 ? (
              <View style={s.emptyWrap}>
                <Text style={s.emptyText}>
                  {tr('itinerary.noTripsEditAccessYetCreateTrip')}
                </Text>
              </View>
            ) : (
              <ScrollView style={{ maxHeight: 320 }} contentContainerStyle={{ gap: space.sm }}>
                <Text style={s.pickerLabel}>{tr('itinerary.pickATrip')}</Text>
                {trips.map((trip) => (
                  <Pressable
                    key={trip.id}
                    style={({ pressed }) => [s.tripRow, pressed && { opacity: layout.pressedOpacity }]}
                    onPress={() => handlePickTrip(trip)}
                  >
                    <View style={s.tripIcon}><MapPin size={14} color={color.deep} /></View>
                    <View style={{ flex: 1 }}>
                      <Text style={s.tripTitle} numberOfLines={1}>{trip.title}</Text>
                      {trip.destinationCity ? (
                        <Text style={s.tripMeta} numberOfLines={1}>{trip.destinationCity}</Text>
                      ) : null}
                    </View>
                  </Pressable>
                ))}

                <Pressable
                  style={({ pressed }) => [s.createRow, pressed && { opacity: layout.pressedOpacity }]}
                  onPress={handleCreateTrip}
                >
                  <View style={s.createIcon}>
                    <Plus size={14} color={color.onInk} />
                  </View>
                  <Text style={s.createText}>{tr('itinerary.createNewTrip')}</Text>
                </Pressable>
              </ScrollView>
            )
          ) : (
            /* ── Step 2: day / time + confirm ── */
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: space.sm }}>
              {selectedTrip && (
                <View style={s.selectedTripChip}>
                  <MapPin size={12} color={color.signal} />
                  <Text style={s.selectedTripText} numberOfLines={1}>{selectedTrip.title}</Text>
                </View>
              )}

              {/* A meetup goes into the plan at its own time: a day or an hour picked here was never sent. */}
              {source?.type === 'meetup' ? (
                <Text style={s.fieldLabel}>
                  {source.confirmedTime ? tr('itinerary.atMeetupsOwnTime', { showMeetupDayTime: showMeetupDayTime(source.confirmedTime) }) : tr('itinerary.atMeetupsOwnTime2')}
                </Text>
              ) : (<>
              <Text style={s.fieldLabel}>
                {trx('itinerary.date', { text: <Text style={s.fieldOpt}>{tr('itinerary.optional')}</Text> })}
              </Text>
              <DatePickerField
                value={dayDate}
                onChange={setDayDate}
                onClear={() => { setDayDate(null); setStartsAt(null); }}
                placeholder={tr('itinerary.selectADateOptional')}
              />

              <Text style={s.fieldLabel}>
                {trx('itinerary.time2', { text: <Text style={s.fieldOpt}>{tr('itinerary.optional')}</Text> })}
              </Text>
              <DatePickerField
                mode="time"
                value={startsAt}
                onChange={setStartsAt}
                onClear={() => setStartsAt(null)}
                placeholder={tr('itinerary.pickATime')}
              />
              </>)}

              <Text style={s.fieldLabel}>{tr('itinerary.autopilotHandling')}</Text>
              <LockTypeSelector value={lockType} onChange={setLockType} />

              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tr('itinerary.addToPlan')}
                accessibilityState={{ busy: Boolean(submitting) }}
                style={[s.confirmBtn, submitting && s.confirmBtnDisabled]}
                onPress={handleConfirm}
                disabled={submitting}
              >
                {submitting
                  ? <ActivityIndicator size="small" color={color.onInk} />
                  : <Text style={s.confirmBtnText}>{tr('itinerary.addToPlan')}</Text>
                }
              </Pressable>
            </ScrollView>
          )}
        </View>
      </Modal>

      {toast ? (
        <Animated.View
          style={[s.toast, { transform: [{ translateY: toastY }], bottom: insets.bottom + 84 }]}
          pointerEvents="none"
        >
          <Check size={16} color={color.onInk} />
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
  backdrop: { flex: 1, backgroundColor: 'rgba(17,17,15,0.4)' },
  sheet: {
    position: 'absolute', bottom: 0, left: 0, right: 0,
    backgroundColor: color.paper,
    borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg,
    padding: space.lg, gap: space.md, ...shadow.float,
  },
  grab: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: color.haze },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  title: { ...t.title, color: color.ink, fontSize: 19, flexShrink: 1 },
  backBtn: { width: avatar.s32, height: avatar.s32, borderRadius: avatar.s32 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze },
  xBtn: { width: avatar.s32, height: avatar.s32, borderRadius: avatar.s32 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze },
  preview: { flexDirection: 'row', alignItems: 'center', gap: space.md, backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.sm },
  previewIcon: { width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, backgroundColor: color.deep, alignItems: 'center', justifyContent: 'center' },
  previewTitle: { ...t.bodyStrong, color: color.ink },
  previewMeta: { ...t.small, color: color.mute, fontSize: 11 },
  error: { ...t.small, color: color.signalStrong, fontWeight: '600' },
  pickerLabel: { ...t.small, fontWeight: '700', color: color.mute, letterSpacing: 0.5, textTransform: 'uppercase', fontSize: 10 },
  tripRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.md },
  tripIcon: { width: avatar.s34, height: avatar.s34, borderRadius: avatar.s34 / 2, backgroundColor: '#E2EDF0', alignItems: 'center', justifyContent: 'center' },
  tripTitle: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  tripMeta: { ...t.small, color: color.mute, fontSize: 11 },
  emptyWrap: { paddingVertical: space.xl, alignItems: 'center' },
  emptyText: { ...t.body, color: color.mute, textAlign: 'center' },
  createRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    borderRadius: radius.md, borderWidth: 1.5,
    borderColor: color.signal + '50', borderStyle: 'dashed',
    padding: space.md,
  },
  createIcon: {
    width: avatar.s34, height: avatar.s34, borderRadius: avatar.s34 / 2,
    backgroundColor: color.signal, alignItems: 'center', justifyContent: 'center',
  },
  createText: { ...t.bodyStrong, color: color.signalStrong, fontSize: 14, flexShrink: 1 },

  selectedTripChip: { flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start', backgroundColor: color.signal + '12', borderRadius: radius.pill, borderWidth: 1, borderColor: color.signal + '40', paddingHorizontal: space.md, paddingVertical: 5 },
  selectedTripText: { ...t.small, color: color.signalStrong, fontWeight: '700', fontSize: 12, flexShrink: 1 },
  fieldLabel: { ...t.small, fontWeight: '700', color: color.ink, marginTop: 2 },
  fieldOpt: { fontWeight: '400', color: color.mute },
  confirmBtn: { marginTop: space.sm, backgroundColor: color.signalStrong, borderRadius: radius.md, paddingVertical: 14, alignItems: 'center', justifyContent: 'center', minHeight: 48 },
  confirmBtnDisabled: { opacity: 0.6 },
  confirmBtnText: { ...t.bodyStrong, color: color.onInk, fontSize: 15 },

  toast: { position: 'absolute', alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: color.ink, paddingHorizontal: space.lg, paddingVertical: space.md, borderRadius: radius.pill, ...shadow.float },
  toastText: { ...t.bodyStrong, color: color.onInk },
});

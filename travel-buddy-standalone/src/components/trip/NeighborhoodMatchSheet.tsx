/**
 * NeighborhoodMatchSheet — two-step sheet for the "Where should I stay?" flow.
 *
 * Step 1 — Preferences: sleep-vs-play selector + five priority sliders.
 * Step 2 — Ranked areas: neighborhood cards with compass pick highlighted,
 *           OSM disclaimer, and "Check this location" CTA.
 */
import { codeWords } from '../../lib/codeWords.ts';
import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  TextInput,
  Platform,
} from 'react-native'; import { ClockRoom } from '../ui/ClockRoom.tsx'; import { FormScrollView } from '../ui/FormScrollView.tsx';
import { showAlert } from '../../lib/showAlert.ts';
import { notDone } from '../../lib/notDone.ts';
import Slider from '@react-native-community/slider';
import { X, MapPin, Star, AlertTriangle, Check, Map, Maximize2, Search } from 'lucide-react-native'; import { List } from '../icons/directional.tsx';
import { LocationCheckMapPicker } from './LocationCheckMapPicker';
import { GlobalPlacePicker } from '../selectors/GlobalPlacePicker.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color, space, radius, type as t, shadow, dot} from '../../theme/tokens.ts';
import {
  setTripAreaPreferences,
  fetchNeighborhoodMatch,
  runLocationCheck,
  type NeighborhoodArea,
} from '../../services/neighborhoods.ts';
import { useTripSavedPlaces } from '../../hooks/useTripSavedPlaces.ts';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { loadViewMode, saveViewMode } from './locationCheckViewModeStorage.ts'; import { formatDistance, formatPercent, tr, sentenceGap, labelled } from '../../i18n/index.ts'; import { trx } from '../../i18n/rich.ts'; import { sliderInverted } from '../../i18n/direction.ts';

// ── Types ─────────────────────────────────────────────────────────────────────

type SleepVsPlay = 'inside' | 'close' | 'away';

interface Prefs {
  sleepVsPlay: SleepVsPlay | null;
  priorities: {
    nightlife: number;
    food: number;
    culture: number;
    shopping: number;
    quiet: number;
  };
}

interface MatchResult {
  areas: NeighborhoodArea[];
  compassPick?: { name: string; why: string } | null;
  disclaimer?: string;
}

interface LocationVerdict {
  verdict: 'good_fit' | 'moderate' | 'consider_alternatives' | 'insufficient_data';
  distanceToCenterOfGravityKm: number | null;
  areaFit: { areaName: string; matchScore?: number } | null;
  nearestSavedPlaces: Array<{ name: string; distanceKm: number }>;
  centerOfGravity: { lat: number; lng: number; shares?: Record<string, number> } | null;
  locatedPoints: number;
  thresholdNote?: string;
}

// ── Session memory ────────────────────────────────────────────────────────────

// Remembers the last map-size preference within a session (no persistence
// across app restarts needed).  Starts compact; flips to true the first time
// the user expands to full-screen, stays true so subsequent sheet opens skip
// straight to full-screen.
let _sessionMapFullScreen = false;

// ── Constants ─────────────────────────────────────────────────────────────────

const SLEEP_OPTIONS: Array<{ value: SleepVsPlay; label: string; sub: string }> = [
  { value: 'inside', label: tr('itinerary.insideTheAction'), sub: tr('itinerary.stayWhereAllHappens') },
  { value: 'close', label: tr('itinerary.closeToTheAction'), sub: tr('itinerary.easyAccessQuieterNights') },
  { value: 'away', label: tr('itinerary.awayFromTheAction'), sub: tr('itinerary.peacefulThenVentureOut') },
];

const PRIORITY_KEYS: Array<{ key: keyof Prefs['priorities']; label: string }> = [
  { key: 'nightlife', label: tr('itinerary.nightlife') },
  { key: 'food', label: tr('itinerary.foodDining') },
  { key: 'culture', label: tr('itinerary.cultureArts') },
  { key: 'shopping', label: tr('itinerary.shopping') },
  { key: 'quiet', label: tr('itinerary.quietGreenSpace') },
];

const DEFAULT_PREFS: Prefs = {
  sleepVsPlay: null,
  priorities: { nightlife: 50, food: 50, culture: 50, shopping: 50, quiet: 50 },
};

// ── Sub-components ────────────────────────────────────────────────────────────

function StepIndicator({ step }: { step: 1 | 2 }) {
  return (
    <View style={styles.stepRow}>
      {[1, 2].map((n) => (
        <View
          key={n}
          style={[styles.stepDot, n === step && styles.stepDotActive, n < step && styles.stepDotDone]}
        />
      ))}
    </View>
  );
}

function AreaCard({
  area,
  isCompassPick,
  compassWhy,
}: {
  area: NeighborhoodArea;
  isCompassPick: boolean;
  compassWhy?: string;
}) {
  const matchPct = area.matchScore != null ? Math.round(area.matchScore) : null;
  const lowConf = area.confidence === 'low';

  return (
    <View style={[styles.areaCard, isCompassPick && styles.areaCardCompass]}>
      <View style={styles.areaCardHeader}>
        <View style={{ flex: 1 }}>
          <Text style={styles.areaName}>{area.nameText ?? area.name}</Text>
          {isCompassPick && (
            <View style={styles.compassBadge}>
              <Star size={11} color={color.deep} />
              <Text style={styles.compassBadgeText}>{tr('itinerary.compassPick2')}</Text>
            </View>
          )}
        </View>
        {matchPct != null && (
          <View style={styles.matchBadge}>
            <Text style={styles.matchBadgeText}>{formatPercent(matchPct)}</Text>
          </View>
        )}
      </View>

      {/* Factor tags */}
      {area.factors && area.factors.length > 0 && (
        <View style={styles.factorRow}>
          {area.factors.map((f) => (
            <View key={f.key} style={styles.factorTag}>
              <Text style={styles.factorTagText}>
                {f.label} ({Math.round(f.contribution)}/100)
              </Text>
            </View>
          ))}
        </View>
      )}

      {/* Day / Night description */}
      {Object.entries(area.dayNight).map(([period, desc]) => (
        <Text key={period} style={styles.dayNightLine}>
          <Text style={styles.dayNightPeriod}>{labelled(period === 'day' ? tr('itinerary.day') : tr('itinerary.night'), '')}</Text>
          {desc}
        </Text>
      ))}

      {/* Compass pick "why" */}
      {isCompassPick && compassWhy ? (
        <View style={styles.compassWhy}>
          <Text style={styles.compassWhyText}>{compassWhy}</Text>
        </View>
      ) : null}

      {/* Low-confidence caveat */}
      {lowConf && (
        <View style={styles.caveatRow}>
          <AlertTriangle size={12} color={color.warn} />
          <Text style={styles.caveatText}>
            {area.caveat ?? tr('itinerary.limitedDataTreatRoughGuide')}
          </Text>
        </View>
      )}
    </View>
  );
}

export function LocationCheckSheet({
  tripId,
  onClose,
}: {
  tripId: string;
  onClose: () => void;
}) {
  const [lat, setLat] = useState('');
  const [lng, setLng] = useState('');
  const [selectedPlaceName, setSelectedPlaceName] = useState<string | null>(null);
  const [selectedPlaceId, setSelectedPlaceId] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [loading, setLoading] = useState(false);
  const [verdict, setVerdict] = useState<LocationVerdict | null>(null);
  // The persisted user preference — loaded from AsyncStorage, updated when the
  // toggle is pressed.  Defaults to 'map' until storage resolves.
  const [preferredMode, setPreferredMode] = useState<'map' | 'list'>('map');
  // Ephemeral session override — set to 'list' after a map-pin selection so the
  // user lands on the coordinate-entry form; cleared when they tap "Check another".
  const [sessionOverride, setSessionOverride] = useState<'list' | null>(null);
  const [mapFullScreen, setMapFullScreen] = useState(_sessionMapFullScreen);

  const insets = useSafeAreaInsets();
  const { places, loading: placesLoading, error: placesError } = useTripSavedPlaces(tripId);
  // Only show places that have coordinates
  const geoPlaces = places.filter((p) => p.lat != null && p.lng != null);

  // Show the map toggle only on native where MapLibre is available.
  const canShowMap = Platform.OS !== 'web' && geoPlaces.length > 0;

  // Derive the actual display mode:
  //  • sessionOverride wins (e.g. after selecting a pin from the map)
  //  • otherwise respect preferredMode when the map is available
  //  • fall back to 'list' when the map cannot be shown
  const viewMode: 'map' | 'list' = sessionOverride ?? (canShowMap ? preferredMode : 'list');

  // Load the stored preference once on mount.  Because we derive viewMode from
  // preferredMode + canShowMap, there is no race with the async place-fetch:
  // as soon as both resolve the derived value is correct without a second effect.
  useEffect(() => {
    loadViewMode(AsyncStorage, tripId).then(setPreferredMode);
    // tripId is stable for the lifetime of this sheet instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tripId]);

  function handleSelectPlace(place: { id?: string; name: string; lat?: number | null; lng?: number | null }) {
    setLat(String(place.lat ?? ''));
    setLng(String(place.lng ?? ''));
    setSelectedPlaceName(place.name);
    setSelectedPlaceId(place.id ?? null);
    // After picking from the map, drop into list mode so the user can
    // confirm the pre-filled coordinates and hit "Check location".
    // Use a session override (not preferredMode) so the persisted preference
    // is unaffected — "Check another" will restore it.
    setSessionOverride('list');
  }

  async function handleCheck() {
    const latNum = parseFloat(lat);
    const lngNum = parseFloat(lng);
    if (isNaN(latNum) || isNaN(lngNum)) {
      showAlert(tr('itinerary.choosePlaceFirst'), selectedPlaceName ? tr('itinerary.placeWithoutPosition') : tr('itinerary.choosePlaceFirstHint'));
      return;
    }
    setLoading(true);
    const result = await runLocationCheck(tripId, {
      lat: latNum,
      lng: lngNum,
      ...(selectedPlaceName ? { name: selectedPlaceName } : {}),
    });
    setLoading(false);
    if (result) {
      setVerdict(result as unknown as LocationVerdict);
    } else {
      showAlert(tr('itinerary.checkFailed'), tr('itinerary.couldNotVerifyLocationTryAgain'));
    }
  }

  function handleCheckAnother() {
    setVerdict(null);
    setLat('');
    setLng('');
    setSelectedPlaceName(null);
    setSelectedPlaceId(null);
    // Clear the session override so viewMode falls back to the persisted
    // preference (or 'list' when the map is unavailable).
    setSessionOverride(null);
  }

  return (
    <View style={styles.locationSheet}>
      <View style={styles.locationSheetHeader}>
        <Text style={styles.locationSheetTitle}>{tr('itinerary.checkThisLocation')}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('itinerary.closeNeighborhoodMatches')} onPress={onClose} hitSlop={8}>
          <X size={20} color={color.mute} />
        </Pressable>
      </View>

      {/* ── Map / List toggle (only when geo places exist on native) ── */}
      {!verdict && canShowMap && (
        <View style={styles.viewModeToggle}>
          <Pressable
            style={[styles.viewModeBtn, viewMode === 'map' && styles.viewModeBtnActive]}
            onPress={() => { setPreferredMode('map'); setSessionOverride(null); saveViewMode(AsyncStorage, tripId, 'map'); }}
            accessibilityRole="tab"
            accessibilityState={{ selected: viewMode === 'map' }}
            accessibilityLabel={tr('itinerary.mapView')}
          >
            <Map size={14} color={viewMode === 'map' ? color.onInk : color.mute} />
            <Text style={[styles.viewModeBtnText, viewMode === 'map' && styles.viewModeBtnTextActive]}>
              {tr('itinerary.map')}
            </Text>
          </Pressable>
          <Pressable
            style={[styles.viewModeBtn, viewMode === 'list' && styles.viewModeBtnActive]}
            onPress={() => { setPreferredMode('list'); setSessionOverride(null); saveViewMode(AsyncStorage, tripId, 'list'); }}
            accessibilityRole="tab"
            accessibilityState={{ selected: viewMode === 'list' }}
            accessibilityLabel={tr('itinerary.listView')}
          >
            <List size={14} color={viewMode === 'list' ? color.onInk : color.mute} />
            <Text style={[styles.viewModeBtnText, viewMode === 'list' && styles.viewModeBtnTextActive]}>
              {tr('itinerary.list')}
            </Text>
          </Pressable>
        </View>
      )}

      {verdict ? (
        <View style={styles.verdictCard}>
          {/* Checked place name */}
          {selectedPlaceName ? (
            <Text style={[styles.verdictLabel, { marginBottom: space.xs }]}>
              {trx('itinerary.checking2', { selectedPlaceName: <Text style={styles.verdictValue}>{selectedPlaceName}</Text> })}
            </Text>
          ) : null}

          {/* Verdict label */}
          <Text style={styles.verdictLabel} testID="verdict-label">
            {trx('itinerary.fit', { value: <Text style={styles.verdictValue}>
              {verdict.verdict === 'good_fit' ? tr('itinerary.goodFit')
                : verdict.verdict === 'moderate' ? tr('itinerary.moderateFit')
                : verdict.verdict === 'consider_alternatives' ? tr('itinerary.considerAlternatives')
                : tr('itinerary.insufficientData')}
            </Text> })
}
          </Text>

          {/* Distance to center of gravity */}
          {verdict.distanceToCenterOfGravityKm != null && (
            <Text style={styles.verdictLabel}>
              {trx('itinerary.distanceToTripCenter', { distance: <Text style={styles.verdictValue}>{formatDistance(verdict.distanceToCenterOfGravityKm, 'km')}</Text> })
}
            </Text>
          )}

          {/* Area fit */}
          {verdict.areaFit != null && (
            <Text style={styles.verdictLabel}>
              {trx('itinerary.nearestArea', { text: <Text style={styles.verdictValue}>
                {verdict.areaFit.areaName}
                {verdict.areaFit.matchScore != null ? `${sentenceGap()}${tr('itinerary.match', { matchScore: Math.round(verdict.areaFit.matchScore * 100) })}` : ''}
              </Text> })
}
            </Text>
          )}

          {/* Nearest saved places */}
          {verdict.nearestSavedPlaces.length > 0 && (
            <>
              <Text style={[styles.verdictLabel, { marginTop: space.xs }]}>{tr('itinerary.nearbySavedPlaces')}</Text>
              {verdict.nearestSavedPlaces.slice(0, 3).map((p) => (
                <Text key={p.name} style={styles.verdictLabel}>
                  {'  '}{trx('itinerary.placeAtDistance', { name: <Text style={styles.verdictValue}>{p.name}</Text>, distance: formatDistance(p.distanceKm, 'km') })}
                </Text>
              ))}
            </>
          )}

          {/* Center-of-gravity shares */}
          {verdict.centerOfGravity?.shares && Object.keys(verdict.centerOfGravity.shares).length > 0 && (
            <>
              <Text style={[styles.verdictLabel, { marginTop: space.xs }]}>{tr('itinerary.tripGravityBreakdown')}</Text>
              {Object.entries(verdict.centerOfGravity.shares).map(([k, v]) => (
                <Text key={k} style={styles.verdictLabel}>
                  {'  '}{trx('itinerary.shareOfArea', { name: k, percent: <Text style={styles.verdictValue}>{formatPercent(Math.round(Number(v) * 100))}</Text> })}
                </Text>
              ))}
            </>
          )}

          <Pressable style={styles.locationCheckBtn} onPress={handleCheckAnother}>
            <Text style={styles.locationCheckBtnText}>{tr('itinerary.checkAnother')}</Text>
          </Pressable>
        </View>
      ) : canShowMap && viewMode === 'map' ? (
        /* ── Map picker view ── */
        <>
          <View style={styles.mapPickerSection}>
            {placesLoading ? (
              <View style={styles.mapPickerContainer}>
                <ActivityIndicator size="small" color={color.signal} />
              </View>
            ) : (
              <View style={styles.mapPickerContainer}>
                <LocationCheckMapPicker
                  places={geoPlaces}
                  selectedId={selectedPlaceId}
                  onSelect={handleSelectPlace}
                />
                {/* Expand button — top-right corner of the map */}
                <Pressable
                  style={styles.mapExpandBtn}
                  onPress={() => { _sessionMapFullScreen = true; setMapFullScreen(true); }}
                  accessibilityRole="button"
                  accessibilityLabel={tr('itinerary.expandMapFullScreen')}
                  hitSlop={8}
                >
                  <Maximize2 size={14} color="#fff" />
                </Pressable>
              </View>
            )}
            <Text style={styles.mapPickerHint}>
              {tr('itinerary.tapPinThenUseLocationPreFill')}
            </Text>
          </View>

          {/* ── Full-screen map modal ── */}
          <Modal
            visible={mapFullScreen}
            animationType="slide"
            presentationStyle="fullScreen"
            onRequestClose={() => setMapFullScreen(false)}
          >
            <View style={[styles.fullScreenModal, { paddingTop: insets.top }]}>
              {/* Header */}
              <View style={styles.fullScreenHeader}>
                <Text style={styles.fullScreenHeaderTitle}>{tr('itinerary.pickALocation')}</Text>
                <Pressable
                  onPress={() => setMapFullScreen(false)}
                  hitSlop={8}
                  accessibilityLabel={tr('itinerary.closeFullScreenMap')}
                >
                  <X size={22} color={color.mute} />
                </Pressable>
              </View>
              {/* Map fills remaining space */}
              <View style={styles.fullScreenMapContainer}>
                <LocationCheckMapPicker
                  places={geoPlaces}
                  selectedId={selectedPlaceId}
                  onSelect={(place) => {
                    handleSelectPlace(place);
                    setMapFullScreen(false);
                  }}
                />
              </View>
            </View>
          </Modal>
        </>
      ) : (
        /* ── List + search view ── */
        <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets showsVerticalScrollIndicator={false}>
          {/* ── Saved places picker ── */}
          {placesLoading ? (
            <ActivityIndicator size="small" color={color.signal} style={{ marginBottom: space.md }} />
          ) : placesError ? (
            // Not the same as having no saved places: the picker is absent
            // because the list could not be read, and it says so rather than
            // implying there is nothing to pick.
            <Text style={styles.savedPlacesSectionLabel}>{placesError}</Text>
          ) : geoPlaces.length > 0 ? (
            <View style={styles.savedPlacesSection}>
              <Text style={styles.savedPlacesSectionLabel}>{tr('itinerary.pickASavedPlace')}</Text>
              {geoPlaces.map((place) => {
                const isSelected = selectedPlaceName === place.name;
                return (
                  <Pressable
                    accessibilityState={{ selected: Boolean(isSelected) }}
                    key={place.id}
                    style={[styles.savedPlaceRow, isSelected && styles.savedPlaceRowSelected]}
                    onPress={() => handleSelectPlace(place)}
                    accessibilityRole="button"
                    accessibilityLabel={tr('itinerary.select', { name: place.name })}
                  >
                    <View style={styles.savedPlaceIconWrap}>
                      <MapPin size={14} color={isSelected ? color.onInk : color.signal} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.savedPlaceName, isSelected && styles.savedPlaceNameSelected]} numberOfLines={1}>
                        {place.name}
                      </Text>
                      {place.category ? (
                        <Text style={styles.savedPlaceCategory} numberOfLines={1}>{codeWords(place.category)}</Text>
                      ) : null}
                    </View>
                    {isSelected && <Check size={16} color={color.onInk} />}
                  </Pressable>
                );
              })}
              <View style={styles.savedPlacesDivider}>
                <View style={styles.savedPlacesDividerLine} />
                <Text style={styles.savedPlacesDividerText}>{tr('itinerary.orSearch')}</Text>
                <View style={styles.savedPlacesDividerLine} />
              </View>
            </View>
          ) : null}

          {/* ── Any other place ── */}
          <Text style={styles.locationSheetSub}>
            {geoPlaces.length > 0
              ? tr('itinerary.anyOtherPlaceCanBeChecked')
              : tr('itinerary.pickPlaceSeeHowItFits')}
          </Text>
          {selectedPlaceName ? (
            <View style={styles.selectedPlacePill}>
              <MapPin size={12} color={color.signal} />
              <Text style={styles.selectedPlacePillText} numberOfLines={1}>{selectedPlaceName}</Text>
              <Pressable
                hitSlop={8}
                onPress={() => { setSelectedPlaceName(null); setSelectedPlaceId(null); setLat(''); setLng(''); }}
                accessibilityLabel={tr('itinerary.clearSelectedPlace')}
              >
                <X size={13} color={color.mute} />
              </Pressable>
            </View>
          ) : null}
          <Pressable
            style={styles.savedPlaceRow}
            onPress={() => setSearching(true)}
            accessibilityRole="button"
            testID="stay-search-place"
          >
            <View style={styles.savedPlaceIconWrap}>
              <Search size={14} color={color.signal} />
            </View>
            <Text style={[styles.savedPlaceName, { flexShrink: 1 }]}>{tr('itinerary.searchHotelAddressArea')}</Text>
          </Pressable>
          <GlobalPlacePicker
            visible={searching}
            title={tr('itinerary.whereThinkingOfStaying')}
            usedFor="trip_stay"
            onSelect={(place) => {
              handleSelectPlace({ name: place.displayName || place.name, lat: place.lat, lng: place.lng });
              setSearching(false);
            }}
            onClose={() => setSearching(false)}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr('itinerary.checkLocation')}
            accessibilityState={{ busy: Boolean(loading) }}
            style={[styles.locationCheckBtn, loading && { opacity: 0.6 }]}
            onPress={handleCheck}
            disabled={loading}
          >
            {loading
              ? <ActivityIndicator size="small" color={color.onInk} />
              : <Text style={styles.locationCheckBtnText}>{tr('itinerary.checkLocation')}</Text>}
          </Pressable>
        </FormScrollView>
      )}
    </View>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export interface NeighborhoodMatchSheetProps {
  visible: boolean;
  tripId: string;
  onClose: () => void;
}

export function NeighborhoodMatchSheet({ visible, tripId, onClose }: NeighborhoodMatchSheetProps) {
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState<1 | 2>(1);
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<MatchResult | null>(null);
  const [locationCheckOpen, setLocationCheckOpen] = useState(false);

  function handleClose() {
    setStep(1);
    setPrefs(DEFAULT_PREFS);
    setResult(null);
    setLocationCheckOpen(false);
    onClose();
  }

  async function handleSubmitPrefs() {
    setSubmitting(true);
    // Backend expects priorities as 0..1 floats; sliders store 0..100 integers.
    const scaledPriorities = Object.fromEntries(
      Object.entries(prefs.priorities).map(([k, v]) => [k, v / 100]),
    ) as Record<string, number>;
    const saved = await setTripAreaPreferences(tripId, {
      sleepVsPlay: prefs.sleepVsPlay,
      priorities: scaledPriorities,
    });
    // The areas are ranked with the wishes the server holds: unsaved ones would give the old answer.
    if (!saved) { setSubmitting(false); notDone('save what matters to you'); return; }
    const match = await fetchNeighborhoodMatch(tripId);
    setSubmitting(false);
    setResult(match);
    setStep(2);
  }

  function setPriority(key: keyof Prefs['priorities'], value: number) {
    setPrefs((p) => ({ ...p, priorities: { ...p.priorities, [key]: Math.round(value) } }));
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={handleClose}><ClockRoom sheet />
      <View style={[styles.container, { paddingTop: space.sm }]}>
        {/* Header */}
        <View style={styles.header}>
          <Text style={styles.headerTitle}>
            {step === 1 ? tr('itinerary.whereShouldIStay') : tr('itinerary.neighborhoodMatches')}
          </Text>
          <Pressable onPress={handleClose} hitSlop={8} accessibilityLabel={tr('common.close')}>
            <X size={22} color={color.mute} />
          </Pressable>
        </View>

        <StepIndicator step={step} />

        {/* ── Step 1: Preferences ── */}
        {step === 1 && (
          <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.step1Content} showsVerticalScrollIndicator={false}>
            <Text style={styles.sectionLabel}>{tr('itinerary.sleepStyle')}</Text>
            {SLEEP_OPTIONS.map((opt) => (
              <Pressable
                key={opt.value}
                style={[styles.sleepOption, prefs.sleepVsPlay === opt.value && styles.sleepOptionActive]}
                onPress={() => setPrefs((p) => ({ ...p, sleepVsPlay: opt.value }))}
                accessibilityRole="radio"
                accessibilityState={{ selected: prefs.sleepVsPlay === opt.value }}
              >
                <Text style={[styles.sleepOptionLabel, prefs.sleepVsPlay === opt.value && styles.sleepOptionLabelActive]}>
                  {opt.label}
                </Text>
                <Text style={[styles.sleepOptionSub, prefs.sleepVsPlay === opt.value && styles.sleepOptionSubActive]}>
                  {opt.sub}
                </Text>
              </Pressable>
            ))}

            <Text style={[styles.sectionLabel, { marginTop: space.xl }]}>{tr('itinerary.priorities')}</Text>
            {PRIORITY_KEYS.map(({ key, label }) => (
              <View key={key} style={styles.sliderRow}>
                <View style={styles.sliderLabelRow}>
                  <Text style={styles.sliderLabel}>{label}</Text>
                  <Text style={styles.sliderValue}>{prefs.priorities[key]}</Text>
                </View>
                <Slider inverted={sliderInverted()}
                  minimumValue={0}
                  maximumValue={100}
                  step={1}
                  value={prefs.priorities[key]}
                  onValueChange={(v) => setPriority(key, v)}
                  minimumTrackTintColor={color.signal}
                  maximumTrackTintColor={color.haze}
                  thumbTintColor={color.signal}
                  accessibilityLabel={label}
                />
              </View>
            ))}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr('itinerary.findNeighborhoods')}
              accessibilityState={{ busy: Boolean(submitting) }}
              style={[styles.submitBtn, submitting && { opacity: 0.6 }]}
              onPress={handleSubmitPrefs}
              disabled={submitting}
            >
              {submitting
                ? <ActivityIndicator size="small" color={color.onInk} />
                : <Text style={styles.submitBtnText}>{tr('itinerary.findNeighborhoods2')}</Text>}
            </Pressable>
          </ScrollView>
        )}

        {/* ── Step 2: Ranked areas ── */}
        {step === 2 && (
          <>
            <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.step2Content} showsVerticalScrollIndicator={false}>
              {result && result.areas.length > 0 ? (
                result.areas.map((area, i) => {
                  const isCompassPick = !!(result.compassPick && result.compassPick.name === area.name);
                  return (
                    <AreaCard
                      key={`${area.name}-${i}`}
                      area={area}
                      isCompassPick={isCompassPick}
                      compassWhy={isCompassPick ? result.compassPick?.why : undefined}
                    />
                  );
                })
              ) : (
                <View style={styles.emptyState}>
                  <MapPin size={28} color={color.mute} />
                  <Text style={styles.emptyStateText}>{tr('itinerary.noAreaDataAvailableTrip')}</Text>
                </View>
              )}

              {result?.disclaimer ? (
                <Text style={styles.disclaimer}>{result.disclaimer}</Text>
              ) : null}
            </ScrollView>

            {/* Check this location CTA */}
            <View style={[styles.step2Footer, { paddingBottom: insets.bottom + space.md }]}>
              <Pressable style={styles.locationCheckCta} onPress={() => setLocationCheckOpen(true)}>
                <MapPin size={15} color={color.signal} />
                <Text style={styles.locationCheckCtaText}>{tr('itinerary.checkThisLocation')}</Text>
              </Pressable>
              <Pressable style={styles.backBtn} onPress={() => setStep(1)}>
                <Text style={styles.backBtnText}>{tr('itinerary.adjustPreferences')}</Text>
              </Pressable>
            </View>

            {/* Location-check sub-sheet */}
            <Modal
              visible={locationCheckOpen}
              animationType="slide"
              presentationStyle="formSheet"
              onRequestClose={() => setLocationCheckOpen(false)}
            ><ClockRoom sheet />
              <LocationCheckSheet tripId={tripId} onClose={() => setLocationCheckOpen(false)} />
            </Modal>
          </>
        )}
      </View>
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: color.paper,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
  },
  headerTitle: {
    ...t.heading,
    color: color.ink,
    flex: 1,
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    paddingVertical: space.md,
  },
  stepDot: {
    width: dot.s8,
    height: dot.s8,
    borderRadius: dot.s8 / 2,
    backgroundColor: color.haze,
  },
  stepDotActive: {
    backgroundColor: color.signal,
    width: 20,
    borderRadius: 4,
  },
  stepDotDone: {
    backgroundColor: color.deep,
  },
  // Step 1
  step1Content: {
    paddingHorizontal: space.lg,
    paddingBottom: space.xxxl,
  },
  sectionLabel: {
    ...t.stamp,
    color: color.deep,
    letterSpacing: 1.2,
    marginBottom: space.sm,
    fontFamily: 'Courier',
  },
  sleepOption: {
    borderWidth: 1.5,
    borderColor: color.haze,
    borderRadius: radius.md,
    padding: space.lg,
    marginBottom: space.sm,
    backgroundColor: color.paperRaised,
  },
  sleepOptionActive: {
    borderColor: color.signal,
    backgroundColor: '#FFF5F3',
  },
  sleepOptionLabel: {
    ...t.bodyStrong,
    color: color.ink,
  },
  sleepOptionLabelActive: {
    color: color.signal,
  },
  sleepOptionSub: {
    ...t.small,
    color: color.mute,
    marginTop: 2,
  },
  sleepOptionSubActive: {
    color: color.signal,
    opacity: 0.8,
  },
  sliderRow: {
    marginBottom: space.md,
  },
  sliderLabelRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 2,
  },
  sliderLabel: {
    ...t.small,
    color: color.ink,
    fontWeight: '600',
  },
  sliderValue: {
    ...t.stamp,
    color: color.deep,
    fontFamily: 'Courier',
  },
  submitBtn: {
    backgroundColor: color.signal,
    borderRadius: radius.md,
    paddingVertical: space.md,
    alignItems: 'center',
    marginTop: space.xl,
  },
  submitBtnText: {
    ...t.bodyStrong,
    color: color.onInk,
  },
  // Step 2
  step2Content: {
    padding: space.lg,
    paddingBottom: space.xxl,
    gap: space.md,
  },
  areaCard: {
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    padding: space.lg,
    gap: space.sm,
    ...shadow.card,
  },
  areaCardCompass: {
    borderColor: color.deep,
    borderWidth: 2,
    backgroundColor: '#F0F7F9',
  },
  areaCardHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.sm,
  },
  areaName: {
    ...t.heading,
    color: color.ink,
    fontSize: 17,
  },
  compassBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 4,
  },
  compassBadgeText: {
    ...t.stamp,
    color: color.deep,
    fontFamily: 'Courier',
    fontSize: 10,
    letterSpacing: 1,
  },
  matchBadge: {
    backgroundColor: color.signal,
    borderRadius: radius.pill,
    paddingHorizontal: space.sm,
    paddingVertical: 3,
    alignSelf: 'flex-start',
  },
  matchBadgeText: {
    ...t.stamp,
    color: color.onInk,
    fontFamily: 'Courier',
    fontSize: 12,
  },
  factorRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.xs,
  },
  factorTag: {
    backgroundColor: color.paper,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: color.haze,
    paddingHorizontal: space.sm,
    paddingVertical: 3,
  },
  factorTagText: {
    ...t.stamp,
    color: color.deep,
    fontFamily: 'Courier',
    fontSize: 10,
  },
  dayNightLine: {
    ...t.small,
    color: color.mute,
  },
  dayNightPeriod: {
    fontWeight: '600',
    color: color.ink,
  },
  compassWhy: {
    backgroundColor: color.paper,
    borderRadius: radius.sm,
    padding: space.sm,
    borderStartWidth: 3,
    borderStartColor: color.deep,
  },
  compassWhyText: {
    ...t.small,
    color: color.ink,
    fontStyle: 'italic',
  },
  caveatRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.xs,
  },
  caveatText: {
    ...t.stamp,
    color: color.warn,
    fontFamily: 'Courier',
    flex: 1,
    fontSize: 11,
  },
  disclaimer: {
    ...t.small,
    color: color.mute,
    textAlign: 'center',
    paddingHorizontal: space.md,
    marginTop: space.md,
    lineHeight: 18,
  },
  emptyState: {
    padding: space.xxl,
    alignItems: 'center',
    gap: space.sm,
  },
  emptyStateText: {
    ...t.small,
    color: color.mute,
    textAlign: 'center',
  },
  step2Footer: {
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    borderTopWidth: 1,
    borderTopColor: color.haze,
    gap: space.sm,
  },
  locationCheckCta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    borderWidth: 1.5,
    borderColor: color.signal,
    borderRadius: radius.md,
    paddingVertical: space.md,
    backgroundColor: color.paperRaised,
  },
  locationCheckCtaText: {
    ...t.bodyStrong,
    color: color.signal, flexShrink: 1,
  },
  backBtn: {
    alignItems: 'center',
    paddingVertical: space.sm,
  },
  backBtnText: {
    ...t.small,
    color: color.mute,
    fontWeight: '600',
  },
  // Location check sub-sheet
  locationSheet: {
    flex: 1,
    backgroundColor: color.paper,
    padding: space.lg,
  },
  locationSheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: space.md,
  },
  locationSheetTitle: {
    ...t.heading,
    color: color.ink, flexShrink: 1,
  },
  locationSheetSub: {
    ...t.small,
    color: color.mute,
    marginBottom: space.lg,
  },
  locationCheckBtn: {
    backgroundColor: color.signal,
    borderRadius: radius.md,
    paddingVertical: space.md,
    alignItems: 'center',
  },
  locationCheckBtnText: {
    ...t.bodyStrong,
    color: color.onInk,
  },
  verdictCard: {
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    padding: space.lg,
    gap: space.sm,
    ...shadow.card,
  },
  verdictLabel: {
    ...t.small,
    color: color.mute,
  },
  verdictValue: {
    ...t.small,
    color: color.ink,
    fontWeight: '700',
  },
  // View mode toggle (Map / List)
  viewModeToggle: {
    flexDirection: 'row',
    backgroundColor: color.haze,
    borderRadius: radius.sm,
    padding: 3,
    marginBottom: space.md,
    alignSelf: 'center',
  },
  viewModeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: space.lg,
    paddingVertical: 6,
    borderRadius: radius.sm - 2,
  },
  viewModeBtnActive: {
    backgroundColor: color.signal,
  },
  viewModeBtnText: {
    ...t.small,
    fontWeight: '600',
    color: color.mute,
    fontSize: 13,
  },
  viewModeBtnTextActive: {
    color: color.onInk,
  },
  // Map picker section
  mapPickerSection: {
    flex: 1,
    gap: space.sm,
  },
  mapPickerContainer: {
    flex: 1,
    borderRadius: radius.md,
    overflow: 'hidden',
    marginHorizontal: -space.lg,
    minHeight: 240,
  },
  mapPickerHint: {
    ...t.small,
    fontSize: 11,
    color: color.faint,
    textAlign: 'center',
  },
  mapExpandBtn: {
    position: 'absolute',
    top: 10,
    end: 10,
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Full-screen map modal
  fullScreenModal: {
    flex: 1,
    backgroundColor: color.paper,
  },
  fullScreenHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
  },
  fullScreenHeaderTitle: {
    ...t.heading,
    color: color.ink,
    flex: 1,
  },
  fullScreenMapContainer: {
    flex: 1,
  },
  // Saved places picker (inside LocationCheckSheet)
  savedPlacesSection: {
    marginBottom: space.sm,
  },
  savedPlacesSectionLabel: {
    ...t.stamp,
    color: color.deep,
    letterSpacing: 1.1,
    fontFamily: 'Courier',
    marginBottom: space.sm,
  },
  savedPlaceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingVertical: space.sm,
    paddingHorizontal: space.sm,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: color.haze,
    backgroundColor: color.paperRaised,
    marginBottom: space.xs,
  },
  savedPlaceRowSelected: {
    borderColor: color.signal,
    backgroundColor: color.signal,
  },
  savedPlaceIconWrap: {
    width: 26,
    height: 26,
    borderRadius: 6,
    backgroundColor: `${color.signal}15`,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  savedPlaceName: {
    ...t.bodyStrong,
    fontSize: 13,
    color: color.ink,
  },
  savedPlaceNameSelected: {
    color: color.onInk,
  },
  savedPlaceCategory: {
    ...t.small,
    fontSize: 11,
    color: color.mute,
    textTransform: 'capitalize',
  },
  savedPlacesDivider: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginTop: space.sm,
    marginBottom: space.md,
  },
  savedPlacesDividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: color.haze,
  },
  savedPlacesDividerText: {
    ...t.small,
    color: color.faint,
    fontSize: 11,
  },
  selectedPlacePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    backgroundColor: `${color.signal}12`,
    borderRadius: radius.pill,
    paddingHorizontal: space.sm,
    paddingVertical: 5,
    alignSelf: 'flex-start',
    marginBottom: space.sm,
    borderWidth: 1,
    borderColor: `${color.signal}30`,
  },
  selectedPlacePillText: {
    ...t.small,
    color: color.signal,
    fontWeight: '600',
    maxWidth: 200,
  },
});

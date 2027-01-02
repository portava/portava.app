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
  Pressable,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  Platform,
} from 'react-native';
import { Modal, DraftChoices, DraftDismiss } from '../ui/Modal.tsx'; import { ClockRoom } from '../ui/ClockRoom.tsx'; import { FormScrollView } from '../ui/FormScrollView.tsx';
import { showAlert } from '../../lib/showAlert.ts';
import { notDone } from '../../lib/notDone.ts';
import Slider from '@react-native-community/slider';
import { ArrowLeft, ArrowRight, X, MapPin, Star, AlertTriangle, Check, Map, List, Maximize2, Moon, Search, Sun } from 'lucide-react-native';
import { LocationCheckMapPicker } from './LocationCheckMapPicker';
import { GlobalPlacePicker } from '../selectors/GlobalPlacePicker.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { avatar, dot } from '../../theme/tokens.ts';
import { brand, corner, displayText, voice } from '../../theme/brand.ts';
import { SIDE, tripCard } from '../../features/trips/shared/tripLook.tsx';
import { sheet as sheetKit } from '../ui/formKit.tsx';
import {
  setTripAreaPreferences,
  fetchNeighborhoodMatch,
  runLocationCheck,
  type NeighborhoodArea,
} from '../../services/neighborhoods.ts';
import { useTripSavedPlaces } from '../../hooks/useTripSavedPlaces.ts';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { loadViewMode, saveViewMode } from './locationCheckViewModeStorage.ts'; import { spokenValue } from '../../lib/spokenValue.ts';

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
  { value: 'inside', label: 'Inside the Action', sub: 'Stay where it all happens' },
  { value: 'close', label: 'Close to the Action', sub: 'Easy access, quieter nights' },
  { value: 'away', label: 'Away from the Action', sub: 'Peaceful, then venture out' },
];

const PRIORITY_KEYS: Array<{ key: keyof Prefs['priorities']; label: string }> = [
  { key: 'nightlife', label: 'Nightlife' },
  { key: 'food', label: 'Food & Dining' },
  { key: 'culture', label: 'Culture & Arts' },
  { key: 'shopping', label: 'Shopping' },
  { key: 'quiet', label: 'Quiet & Green Space' },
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
          <Text accessibilityRole="header" style={[styles.areaName, isCompassPick && styles.onInk]}>{area.name}</Text>
          {isCompassPick && (
            <View style={styles.compassBadge}>
              <Star size={18} strokeWidth={2.3} color={brand.accent} />
              <Text style={styles.compassBadgeText}>Compass Pick</Text>
            </View>
          )}
        </View>
        {matchPct != null && (
          <Text style={[styles.matchBadgeText, isCompassPick && styles.onInk]}>{matchPct}%</Text>
        )}
      </View>

      {/* Factor tags */}
      {area.factors && area.factors.length > 0 && (
        <View style={styles.factorRow}>
          {area.factors.map((f) => (
            <View key={f.key} style={[styles.factorTag, isCompassPick && styles.factorOnInk]}>
              <Text style={[styles.factorTagText, isCompassPick && styles.onInk]}>
                {f.label} ({Math.round(f.contribution)}/100)
              </Text>
            </View>
          ))}
        </View>
      )}

      {/* Day / Night description */}
      {Object.entries(area.dayNight).map(([period, desc]) => (
        <View key={period} style={styles.dayNight}>
          {period === 'day' ? <Sun size={20} strokeWidth={2.2} color={isCompassPick ? brand.paper : brand.ink} /> : <Moon size={20} strokeWidth={2.2} color={isCompassPick ? brand.paper : brand.ink} />}
          <Text style={[styles.dayNightLine, isCompassPick && styles.onInk]}>
            <Text style={styles.dayNightPeriod}>{period === 'day' ? 'Day' : 'Night'}: </Text>
            {desc}
          </Text>
        </View>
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
          <AlertTriangle size={20} strokeWidth={2.2} color={isCompassPick ? brand.accent : brand.strong} />
          <Text style={[styles.caveatText, isCompassPick && styles.onInk]}>
            {area.caveat ?? 'Limited data. Treat this as a rough guide.'}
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
      showAlert('Choose a place first', selectedPlaceName ? 'We do not know where this place is. Choose another one near it.' : 'Pick a saved place, or search for one.');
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
      showAlert('Check failed', 'Could not verify this location. Try again.');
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
        <Text accessibilityRole="header" style={styles.locationSheetTitle}>Check this location</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Close neighborhood matches" onPress={onClose} style={styles.close}>
          <X size={21} strokeWidth={2.3} color={brand.ink} />
        </Pressable>
      </View>

      {/* ── Map / List toggle (only when geo places exist on native) ── */}
      {!verdict && canShowMap && (
        <View style={styles.viewModeToggle}>
          <Pressable
            style={[styles.viewModeBtn, viewMode === 'map' && styles.viewModeBtnActive]}
            onPress={() => { setPreferredMode('map'); setSessionOverride(null); saveViewMode(AsyncStorage, tripId, 'map'); }}
            accessibilityRole="tab"
            accessibilityState={{ selected: viewMode === 'map' }} aria-selected={viewMode === 'map'}
            accessibilityLabel="Map view"
          >
            <Map size={18} strokeWidth={2.3} color={viewMode === 'map' ? brand.paper : brand.ink} />
            <Text style={[styles.viewModeBtnText, viewMode === 'map' && styles.viewModeBtnTextActive]}>
              Map
            </Text>
          </Pressable>
          <Pressable
            style={[styles.viewModeBtn, viewMode === 'list' && styles.viewModeBtnActive]}
            onPress={() => { setPreferredMode('list'); setSessionOverride(null); saveViewMode(AsyncStorage, tripId, 'list'); }}
            accessibilityRole="tab"
            accessibilityState={{ selected: viewMode === 'list' }} aria-selected={viewMode === 'list'}
            accessibilityLabel="List view"
          >
            <List size={18} strokeWidth={2.3} color={viewMode === 'list' ? brand.paper : brand.ink} />
            <Text style={[styles.viewModeBtnText, viewMode === 'list' && styles.viewModeBtnTextActive]}>
              List
            </Text>
          </Pressable>
        </View>
      )}

      {verdict ? (
        <View style={styles.verdictCard}>
          {/* Checked place name */}
          {selectedPlaceName ? (
            <Text style={styles.verdictLabel}>
              Checking: <Text style={styles.verdictValue}>{selectedPlaceName}</Text>
            </Text>
          ) : null}

          {/* Verdict label */}
          <Text style={styles.verdictFit} testID="verdict-label">
            Fit:{' '}
            <Text>
              {verdict.verdict === 'good_fit' ? 'Good fit'
                : verdict.verdict === 'moderate' ? 'Moderate fit'
                : verdict.verdict === 'consider_alternatives' ? 'Consider alternatives'
                : 'Insufficient data'}
            </Text>
          </Text>

          {/* Distance to center of gravity */}
          {verdict.distanceToCenterOfGravityKm != null && (
            <Text style={styles.verdictLabel}>
              Distance to trip center:{' '}
              <Text style={styles.verdictValue}>{verdict.distanceToCenterOfGravityKm} km</Text>
            </Text>
          )}

          {/* Area fit */}
          {verdict.areaFit != null && (
            <Text style={styles.verdictLabel}>
              Nearest area:{' '}
              <Text style={styles.verdictValue}>
                {verdict.areaFit.areaName}
                {verdict.areaFit.matchScore != null ? ` (${Math.round(verdict.areaFit.matchScore * 100)}% match)` : ''}
              </Text>
            </Text>
          )}

          {/* Nearest saved places */}
          {verdict.nearestSavedPlaces.length > 0 && (
            <>
              <Text style={styles.verdictHead}>Nearby saved places:</Text>
              {verdict.nearestSavedPlaces.slice(0, 3).map((p) => (
                <Text key={p.name} style={styles.verdictLabel}>
                  <Text style={styles.verdictValue}>{p.name}</Text>, {p.distanceKm} km
                </Text>
              ))}
            </>
          )}

          {/* Center-of-gravity shares */}
          {verdict.centerOfGravity?.shares && Object.keys(verdict.centerOfGravity.shares).length > 0 && (
            <>
              <Text style={styles.verdictHead}>What your plans are made of:</Text>
              {Object.entries(verdict.centerOfGravity.shares).map(([k, v]) => (
                <Text key={k} style={styles.verdictLabel}>
                  {k}: <Text style={styles.verdictValue}>{Math.round(Number(v) * 100)}%</Text>
                </Text>
              ))}
            </>
          )}

          <Pressable accessibilityRole="button" style={styles.locationCheckBtn} onPress={handleCheckAnother}>
            <Text style={styles.locationCheckBtnText}>Check another</Text>
          </Pressable>
        </View>
      ) : canShowMap && viewMode === 'map' ? (
        /* ── Map picker view ── */
        <>
          <View style={styles.mapPickerSection}>
            {placesLoading ? (
              <View style={[styles.mapPickerContainer, styles.mapWaiting]}>
                <ActivityIndicator size="small" color={brand.ink} />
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
                  accessibilityLabel="Expand map to full screen"
                >
                  <Maximize2 size={20} strokeWidth={2.3} color={brand.paper} />
                </Pressable>
              </View>
            )}
            <Text style={styles.mapPickerHint}>
              Tap a pin, then "Use this location".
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
                <Text style={styles.fullScreenHeaderTitle}>Pick a location</Text>
                <Pressable
                  onPress={() => setMapFullScreen(false)}
                  style={styles.close}
                  accessibilityRole="button" accessibilityLabel="Close full-screen map"
                >
                  <X size={21} strokeWidth={2.3} color={brand.ink} />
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
            <ActivityIndicator size="small" color={brand.ink} style={{ alignSelf: 'flex-start', marginBottom: 14 }} />
          ) : placesError ? (
            // Not the same as having no saved places: the picker is absent
            // because the list could not be read, and it says so rather than
            // implying there is nothing to pick.
            <Text style={styles.savedPlacesSectionLabel}>{placesError}</Text>
          ) : geoPlaces.length > 0 ? (
            <View style={styles.savedPlacesSection}>
              <Text style={styles.savedPlacesSectionLabel}>Pick a saved place</Text>
              {geoPlaces.map((place) => {
                const isSelected = selectedPlaceName === place.name;
                return (
                  <Pressable
                    accessibilityState={{ selected: Boolean(isSelected) }} aria-pressed={Boolean(isSelected)}
                    key={place.id}
                    style={[styles.savedPlaceRow, isSelected && styles.savedPlaceRowSelected]}
                    onPress={() => handleSelectPlace(place)}
                    accessibilityRole="button"
                    accessibilityLabel={`Select ${place.name}`} accessibilityValue={spokenValue(place.category && codeWords(place.category))}
                  >
                    <MapPin size={22} strokeWidth={2.2} color={isSelected ? brand.paper : brand.ink} />
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.savedPlaceName, isSelected && styles.savedPlaceNameSelected]} numberOfLines={2}>
                        {place.name}
                      </Text>
                      {place.category ? (
                        <Text style={[styles.savedPlaceCategory, isSelected && { color: brand.onInk }]} numberOfLines={1}>{codeWords(place.category)}</Text>
                      ) : null}
                    </View>
                    {isSelected && <Check size={22} strokeWidth={2.6} color={brand.paper} />}
                  </Pressable>
                );
              })}
              <View style={styles.savedPlacesDivider}>
                <View style={styles.savedPlacesDividerLine} />
                <Text style={styles.savedPlacesDividerText}>or search</Text>
                <View style={styles.savedPlacesDividerLine} />
              </View>
            </View>
          ) : null}

          {/* ── Any other place ── */}
          <Text style={styles.locationSheetSub}>
            {geoPlaces.length > 0
              ? 'Any other place can be checked too.'
              : 'Pick a place, and see how it fits what you want from this trip.'}
          </Text>
          {selectedPlaceName ? (
            <View style={styles.selectedPlacePill}>
              <MapPin size={18} strokeWidth={2.3} color={brand.ink} />
              <Text style={styles.selectedPlacePillText} numberOfLines={1}>{selectedPlaceName}</Text>
              <Pressable
                hitSlop={{ top: 17, right: 13, bottom: 14, left: 18 }}
                onPress={() => { setSelectedPlaceName(null); setSelectedPlaceId(null); setLat(''); setLng(''); }}
                accessibilityRole="button" accessibilityLabel="Clear selected place"
              >
                <X size={18} strokeWidth={2.5} color={brand.ink} />
              </Pressable>
            </View>
          ) : null}
          <Pressable
            style={styles.savedPlaceRow}
            onPress={() => setSearching(true)}
            accessibilityRole="button"
            testID="stay-search-place"
          >
            <Search size={22} strokeWidth={2.2} color={brand.ink} />
            <Text style={[styles.savedPlaceName, { flex: 1 }]}>Search for a hotel, address or area</Text>
          </Pressable>
          <GlobalPlacePicker
            visible={searching}
            title="Where are you thinking of staying?"
            usedFor="trip_stay"
            onSelect={(place) => {
              handleSelectPlace({ name: place.displayName || place.name, lat: place.lat, lng: place.lng });
              setSearching(false);
            }}
            onClose={() => setSearching(false)}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Check location"
            accessibilityState={{ busy: Boolean(loading) }}
            style={[styles.locationCheckBtn, loading && { opacity: 0.6 }]}
            onPress={handleCheck}
            disabled={loading}
          >
            {loading
              ? <ActivityIndicator size="small" color={brand.ink} />
              : <Text style={styles.locationCheckBtnText}>Check location</Text>}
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
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={handleClose}><ClockRoom sheet />{step === 1 ? <DraftChoices now={[prefs]} saved={[DEFAULT_PREFS]} /> : null}
      <View style={[styles.container, { paddingTop: 14 }]}>
        {/* Header */}
        <View style={styles.header}>
          <Text accessibilityRole="header" style={styles.headerTitle}>
            {step === 1 ? 'Where should I stay?' : 'Neighborhood matches'}
          </Text>
          <DraftDismiss accessibilityRole="button" onPress={handleClose} style={styles.close} accessibilityLabel="Close">
            <X size={21} strokeWidth={2.3} color={brand.ink} />
          </DraftDismiss>
        </View>

        <StepIndicator step={step} />

        {/* ── Step 1: Preferences ── */}
        {step === 1 && (
          <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.step1Content} showsVerticalScrollIndicator={false}>
            <Text style={styles.sectionLabel}>Sleep style</Text>
            {SLEEP_OPTIONS.map((opt) => (
              <Pressable
                key={opt.value}
                style={[styles.sleepOption, prefs.sleepVsPlay === opt.value && styles.sleepOptionActive]}
                onPress={() => setPrefs((p) => ({ ...p, sleepVsPlay: opt.value }))}
                accessibilityRole="radio"
                accessibilityState={{ selected: prefs.sleepVsPlay === opt.value }} aria-checked={prefs.sleepVsPlay === opt.value}
              >
                <Text style={[styles.sleepOptionLabel, prefs.sleepVsPlay === opt.value && styles.sleepOptionLabelActive]}>
                  {opt.label}
                </Text>
                <Text style={[styles.sleepOptionSub, prefs.sleepVsPlay === opt.value && styles.sleepOptionSubActive]}>
                  {opt.sub}
                </Text>
              </Pressable>
            ))}

            <Text style={[styles.sectionLabel, { marginTop: 30 }]}>Priorities</Text>
            {PRIORITY_KEYS.map(({ key, label }) => (
              <View key={key} style={styles.sliderRow}>
                <View style={styles.sliderLabelRow}>
                  <Text style={styles.sliderLabel}>{label}</Text>
                  <Text style={styles.sliderValue}>{prefs.priorities[key]}</Text>
                </View>
                <Slider
                  minimumValue={0}
                  maximumValue={100}
                  step={1}
                  value={prefs.priorities[key]}
                  onValueChange={(v) => setPriority(key, v)}
                  minimumTrackTintColor={brand.orange}
                  maximumTrackTintColor={brand.line}
                  thumbTintColor={brand.ink}
                  accessibilityLabel={label}
                />
              </View>
            ))}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Find neighborhoods"
              accessibilityState={{ busy: Boolean(submitting) }}
              style={[styles.submitBtn, submitting && { opacity: 0.6 }]}
              onPress={handleSubmitPrefs}
              disabled={submitting}
            >
              {submitting
                ? <ActivityIndicator size="small" color={brand.ink} />
                : <><Text style={styles.submitBtnText}>Find neighborhoods</Text><ArrowRight size={21} strokeWidth={2.4} color={brand.ink} /></>}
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
                  <Text style={styles.emptyStateText}>No area data available for this trip.</Text>
                </View>
              )}

              {result?.disclaimer ? (
                <Text style={styles.disclaimer}>{result.disclaimer}</Text>
              ) : null}
            </ScrollView>

            {/* Check this location CTA */}
            <View style={[styles.step2Footer, { paddingBottom: insets.bottom + 14 }]}>
              <Pressable accessibilityRole="button" style={styles.locationCheckCta} onPress={() => setLocationCheckOpen(true)}>
                <MapPin size={21} strokeWidth={2.3} color={brand.ink} />
                <Text style={styles.locationCheckCtaText}>Check this location</Text>
              </Pressable>
              <Pressable accessibilityRole="button" style={styles.backBtn} onPress={() => setStep(1)}>
                <ArrowLeft size={19} strokeWidth={2.4} color={brand.ink} /><Text style={styles.backBtnText}>Adjust preferences</Text>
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
  container: { flex: 1, backgroundColor: brand.paper },
  close: sheetKit.close,
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, paddingHorizontal: SIDE },
  headerTitle: { ...displayText(34), color: brand.ink, flex: 1 },
  stepRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: SIDE, paddingTop: 14, paddingBottom: 18 },
  stepDot: { width: 34, height: dot.s6, borderRadius: 3, backgroundColor: brand.line },
  stepDotActive: { backgroundColor: brand.orange },
  stepDotDone: { backgroundColor: brand.ink },
  // Step 1
  step1Content: { paddingHorizontal: SIDE, paddingBottom: 64 },
  sectionLabel: { ...voice.section, color: brand.ink, marginBottom: 12 },
  sleepOption: { borderRadius: 22, paddingHorizontal: 20, paddingVertical: 18, marginBottom: 8, backgroundColor: brand.soft },
  sleepOptionActive: { backgroundColor: brand.ink },
  sleepOptionLabel: { ...voice.card, color: brand.ink },
  sleepOptionLabelActive: { color: brand.paper },
  sleepOptionSub: tripCard.detail,
  sleepOptionSubActive: { color: brand.onInk },
  sliderRow: { marginBottom: 14 },
  sliderLabelRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 2 },
  sliderLabel: tripCard.title,
  sliderValue: { ...voice.card, color: brand.ink, fontVariant: ['tabular-nums'] },
  submitBtn: { ...sheetKit.main, marginTop: 24 },
  submitBtnText: sheetKit.mainText,
  // Step 2
  step2Content: { paddingHorizontal: SIDE, paddingBottom: 32, gap: 12 },
  areaCard: { borderRadius: corner.card, padding: 20, gap: 12, backgroundColor: brand.soft },
  areaCardCompass: { backgroundColor: brand.ink },
  areaCardHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  areaName: { ...voice.section, color: brand.ink },
  onInk: { color: brand.paper },
  compassBadge: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 4 },
  compassBadgeText: { ...tripCard.buttonText, color: brand.accent },
  matchBadgeText: { ...displayText(34), color: brand.strong, fontVariant: ['tabular-nums'] },
  factorRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  factorTag: { borderRadius: 14, paddingHorizontal: 12, paddingVertical: 5, backgroundColor: brand.paper },
  factorOnInk: { backgroundColor: brand.inkLine },
  factorTagText: { fontSize: 14, lineHeight: 19, fontWeight: '600', color: brand.ink, fontVariant: ['tabular-nums'] },
  dayNight: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  dayNightLine: { ...tripCard.body, flex: 1 },
  dayNightPeriod: { fontWeight: '700' },
  compassWhy: { borderRadius: 18, padding: 16, backgroundColor: brand.orange },
  compassWhyText: { ...tripCard.body, fontWeight: '600' },
  caveatRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  caveatText: { ...tripCard.detail, marginTop: 0, color: brand.ink, flex: 1 },
  disclaimer: { ...tripCard.detail, marginTop: 6 },
  emptyState: { paddingVertical: 20 },
  emptyStateText: voice.card,
  step2Footer: { paddingHorizontal: SIDE, paddingTop: 12, borderTopWidth: 1, borderTopColor: brand.line, gap: 4 },
  locationCheckCta: sheetKit.main,
  locationCheckCtaText: sheetKit.mainText,
  backBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 48 },
  backBtnText: tripCard.buttonText,
  // Location check sub-sheet
  locationSheet: { flex: 1, backgroundColor: brand.paper, paddingHorizontal: SIDE, paddingTop: 20, paddingBottom: 16 },
  locationSheetHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 14, marginBottom: 18 },
  locationSheetTitle: { ...displayText(34), color: brand.ink, flex: 1 },
  locationSheetSub: { ...tripCard.body, color: brand.secondary, marginBottom: 14 },
  locationCheckBtn: { ...sheetKit.main, marginTop: 14 },
  locationCheckBtnText: sheetKit.mainText,
  verdictCard: { borderRadius: corner.card, padding: 20, gap: 8, backgroundColor: brand.soft },
  verdictFit: { ...displayText(32), color: brand.ink, marginBottom: 6 },
  verdictHead: { ...tripCard.title, marginTop: 8 },
  verdictLabel: tripCard.body,
  verdictValue: { fontWeight: '700' },
  // View mode toggle (Map / List)
  viewModeToggle: { flexDirection: 'row', gap: 4, borderRadius: 26, padding: 4, marginBottom: 14, backgroundColor: brand.soft },
  viewModeBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 44, borderRadius: 22 },
  viewModeBtnActive: { backgroundColor: brand.ink },
  viewModeBtnText: tripCard.buttonText,
  viewModeBtnTextActive: { color: brand.paper },
  // Map picker section
  mapPickerSection: { flex: 1, gap: 10 },
  mapPickerContainer: { flex: 1, borderRadius: corner.card, overflow: 'hidden', minHeight: 240 },
  mapWaiting: { alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  mapPickerHint: { ...tripCard.detail, marginTop: 0 },
  mapExpandBtn: {
    position: 'absolute', top: 12, right: 12, width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2,
    alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink,
  },
  // Full-screen map modal
  fullScreenModal: { flex: 1, backgroundColor: brand.paper },
  fullScreenHeader: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: SIDE, paddingVertical: 14 },
  fullScreenHeaderTitle: { ...voice.section, color: brand.ink, flex: 1 },
  fullScreenMapContainer: { flex: 1 },
  // Saved places picker (inside LocationCheckSheet)
  savedPlacesSection: { marginBottom: 10 },
  savedPlacesSectionLabel: { ...voice.card, color: brand.ink, marginBottom: 12 },
  savedPlaceRow: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 60, borderRadius: 20, paddingHorizontal: 18, paddingVertical: 12, marginBottom: 8, backgroundColor: brand.soft },
  savedPlaceRowSelected: { backgroundColor: brand.ink },
  savedPlaceName: tripCard.title,
  savedPlaceNameSelected: { color: brand.paper },
  savedPlaceCategory: { ...tripCard.detail, marginTop: 1, textTransform: 'capitalize' },
  savedPlacesDivider: { flexDirection: 'row', alignItems: 'center', gap: 12, marginVertical: 10 },
  savedPlacesDividerLine: { flex: 1, height: 1, backgroundColor: brand.line },
  savedPlacesDividerText: { ...tripCard.detail, marginTop: 0 },
  selectedPlacePill: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 10, minHeight: 44, borderRadius: 22, paddingHorizontal: 16, paddingVertical: 8, marginBottom: 10, backgroundColor: brand.tint },
  selectedPlacePillText: { ...tripCard.buttonText, maxWidth: 220 },
});

/**
 * GeofenceSettingsSheet — host geofence configuration for plan meetups.
 * Only renders when plan_geofence_enabled feature flag is on.
 * Gated: shows nothing until featureEnabled=true from the API.
 */
import React, { useState, useEffect, useCallback } from 'react'; import { showAlert } from '../../lib/showAlert.ts';
import {
  View, Text, Pressable,   Alert, StyleSheet,
} from 'react-native'; import { FormScrollView } from '../ui/FormScrollView.tsx'; import { Modal, DraftChoices, DraftDismiss } from '../ui/Modal.tsx';
import { CheckCircle2, Lock, Search } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts'; import { color } from '../../theme/tokens.ts';
import { FieldInput, choice, field, people } from '../ui/formKit.tsx'; import { SheetButton, SheetEnd, SheetFoot, SheetHandle, SheetHeader, sheetLook } from '../ui/SheetParts.tsx';
import { FormLabel, OptionRow, SwitchRow } from './planForm.tsx'; import { Outcome, PlanButton } from '../../features/trips/planning/planKit.tsx';
import { GpsLocationCapture } from '../location/GpsLocationCapture.tsx';
import { GlobalPlacePicker } from '../selectors/GlobalPlacePicker.tsx';
import { resolvePickedPlace } from '../../lib/location/applyPickedPlace.ts';
import type { Place } from '../../lib/location/placeTypes.ts';
import { KeyboardSafeScrollView } from '../ui/KeyboardSafeView.tsx'; import { errorCopy } from '../../lib/errorCopy.ts';
import {
  setGeofence, revealExactLocation,
  type PublicPreviewLevel, type ExactVisibility, type GeofenceData,
} from '../../services/geofence.ts';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface GeofenceSettingsSheetProps {
  tripId: string;
  isOwner: boolean;
  featureEnabled: boolean;
  existing: GeofenceData | null;
  onClose: () => void;
  onSaved: () => void;
}

// ── Option maps ───────────────────────────────────────────────────────────────

const PREVIEW_OPTIONS: { value: PublicPreviewLevel; label: string; desc: string }[] = [
  { value: 'city_only',     label: 'City only',         desc: 'Guests see the city name only' },
  { value: 'neighborhood',  label: 'Neighborhood',      desc: 'Guests see the neighborhood area' },
  { value: 'venue_tagged',  label: 'Venue name',        desc: 'Guests see the venue name (no address)' },
];

const EXACT_VIS_OPTIONS: { value: ExactVisibility; label: string; desc: string }[] = [
  { value: 'exact_after_acceptance', label: 'Reveal after acceptance', desc: 'Accepted guests see the full location immediately' },
  { value: 'exact_private_host_reveal', label: "I'll reveal it manually", desc: 'You reveal the exact location when ready' },
];

const RADIUS_PRESETS = [50, 100, 150, 250, 500];

// ── Main component ────────────────────────────────────────────────────────────

export function GeofenceSettingsSheet({
  tripId, isOwner, featureEnabled, existing, onClose, onSaved,
}: GeofenceSettingsSheetProps) {
  // The server never tells the exact place, not even its owner. So a stored one stays unless another is chosen here.
  const [chosen, setChosen] = useState<{ lat: number; lng: number; name: string } | null>(null);
  const [searched, setSearched] = useState(0);
  const stored = !!existing && !existing.placeMissing;
  const [locationName, setLocationName] = useState(existing?.locationName ?? '');
  const [city, setCity] = useState(existing?.city ?? '');
  const [neighborhood, setNeighborhood] = useState(existing?.neighborhood ?? '');
  const [venueName, setVenueName] = useState(existing?.venueName ?? '');
  const [placePickerOpen, setPlacePickerOpen] = useState(false);
  const [publicPreviewLevel, setPublicPreviewLevel] = useState<PublicPreviewLevel>(existing?.publicPreviewLevel ?? 'neighborhood');

  /**
   * Picking a canonical place fills the public-preview labels.
   *
   * These three fields were free text with no autocomplete: whatever was typed
   * was persisted verbatim, so "Bkk", "bangkok" and "Bangkok" were three
   * different cities to every consumer that groups by this string.
   *
   * The picker is available and preferred, never required — a host whose venue
   * is in a town no global place index carries must still be able to save. What
   * a pick must NOT do is overwrite text the host already typed; that is the
   * defect EventComposerSheet.tsx:604 and app/events/create/index.tsx:927 both
   * carry a "QA round 2, bug 6" comment about. resolvePickedPlace draws that
   * line once, here and in the other composers alike.
   */
  const handlePlacePicked = useCallback((place: Place) => {
    setPlacePickerOpen(false);
    const { fill, conflict, hasConflict } = resolvePickedPlace(place, {
      city, neighborhood,
    });
    if (fill.city) setCity(fill.city);
    if (fill.neighborhood) setNeighborhood(fill.neighborhood);
    if (place.lat != null && place.lng != null) { setChosen({ lat: place.lat, lng: place.lng, name: place.displayName }); setSearched((n) => n + 1); }
    if (!locationName.trim() && place.displayName) setLocationName(place.displayName);
    if (!hasConflict) return;
    Alert.alert(
      'Replace what you typed?',
      `${place.displayName} is linked. Replace the public labels you entered with its own?`,
      [
        { text: 'Keep mine', style: 'cancel' },
        {
          text: 'Use this place',
          onPress: () => {
            if (conflict.city) setCity(conflict.city);
            if (conflict.neighborhood) setNeighborhood(conflict.neighborhood);
          },
        },
      ],
    );
  }, [city, neighborhood, locationName]);
  const [exactVisibility, setExactVisibility] = useState<ExactVisibility>(existing?.exactVisibility ?? 'exact_after_acceptance');
  const [checkInRequired, setCheckInRequired] = useState(existing?.checkInRequired ?? false);
  const [radiusM, setRadiusM] = useState(existing?.checkInRadiusM ?? 150);
  const [arrivalStatusVisible, setArrivalStatusVisible] = useState(existing?.arrivalStatusVisible ?? true);
  const [noShowAffectsReliability, setNoShowAffectsReliability] = useState(existing?.noShowAffectsReliability ?? false);
  const [hostEnabled, setHostEnabled] = useState(existing?.hostEnabled ?? true);
  const [revealing, setRevealing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  if (!featureEnabled || !isOwner) return null;
  const typed = ([[locationName, existing?.locationName], [city, existing?.city], [neighborhood, existing?.neighborhood], [venueName, existing?.venueName]] as const).some(([now, was]) => now !== (was ?? ''));

  const handleSave = async () => {
    if (!chosen && !stored) {
      setErr('Choose the meeting place first.');
      return;
    }
    setSaving(true);
    setErr('');
    try {
      await setGeofence(tripId, {
        ...(chosen ? { lat: chosen.lat, lng: chosen.lng } : {}),
        locationName: locationName.trim() || null,
        city: city.trim() || null,
        neighborhood: neighborhood.trim() || null,
        venueName: venueName.trim() || null,
        publicPreviewLevel,
        exactVisibility,
        checkInRequired,
        checkInRadiusM: radiusM,
        checkInWindowStart: existing?.checkInWindowStart ?? null, // no field for them here, and a save would clear them
        checkInWindowEnd: existing?.checkInWindowEnd ?? null,
        arrivalStatusVisible,
        noShowAffectsReliability,
        hostEnabled,
      });
      onSaved();
      onClose();
    } catch (e: any) {
      setErr(errorCopy(e, 'Could not save the meeting place'));
    } finally {
      setSaving(false);
    }
  };

  const handleReveal = () => {
    Alert.alert(
      'Reveal exact location?',
      'Accepted members will immediately see the exact meetup details.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reveal now',
          onPress: async () => {
            setRevealing(true);
            try {
              await revealExactLocation(tripId);
              showAlert('Location revealed', 'Accepted members can now see the exact meetup details.');
              onSaved();
            } catch (e: any) {
              showAlert('There was a problem', errorCopy(e, 'Could not reveal location'));
            } finally {
              setRevealing(false);
            }
          },
        },
      ],
    );
  };

  return (
    <Modal visible dirty={typed || undefined} animationType="slide" transparent onRequestClose={onClose}>
      <DraftChoices now={[chosen, publicPreviewLevel, exactVisibility, checkInRequired, radiusM, arrivalStatusVisible, noShowAffectsReliability, hostEnabled]} />
      <KeyboardSafeScrollView style={{ justifyContent: 'flex-end' }}>
        <DraftDismiss accessible={false} tabIndex={-1} style={sheetLook.scrim} onPress={onClose} />
        <View style={[sheetLook.page, s.sheet]}>
          <SheetHandle />
          <SheetHeader title="Meeting place and check-in" onClose={onClose} />

          <FormScrollView style={s.scroll} contentContainerStyle={s.body} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">

            {/* Enable/disable toggle */}
            <SwitchRow label="Check-in at the meeting place" value={hostEnabled} onChange={setHostEnabled} />

            {hostEnabled && (
              <>
                {/* The exact meeting place (private — never shown to guests) */}
                <View style={s.section}>
                  <View style={s.head}>
                    <Text accessibilityRole="header" style={[people.section, s.sectionTitle]}>Meeting place</Text>
                    <View style={people.tag}>
                      <Lock size={15} strokeWidth={2.4} color={brand.ink} />
                      <Text style={people.tagText}>Private</Text>
                    </View>
                  </View>
                  <Text style={field.hint}>
                    Guests never see the coordinates.{stored && !chosen ? ' The saved place stays until you choose another.' : ''}
                  </Text>

                  {/* The map and the place search below rest while an answer is on its way: this sheet closes with it,
                      and on iOS closing it under an open one leaves the app without touches. */}
                  <View pointerEvents={saving || revealing ? 'none' : 'auto'}>
                    <GpsLocationCapture
                      key={searched} // a place found by its name is shown like one from the map
                      onLight
                      initialLabel={chosen?.name ?? (stored ? existing.locationName || 'The saved place' : undefined)}
                      onCapture={(result) => setChosen(result && result.lat != null && result.lng != null ? { lat: result.lat, lng: result.lng, name: result.displayName } : null)}
                    />
                  </View>
                  <PlanButton
                    testID="geofence-pick-place" icon={Search} tone="soft" label="Search for a place"
                    onPress={() => setPlacePickerOpen(true)} disabled={saving || revealing}
                  />

                  <Text style={[field.label, s.fieldLabel]}>Name <Text style={s.opt}>(shown to accepted members)</Text></Text>
                  <FieldInput
                    draft
                    value={locationName}
                    onChangeText={setLocationName}
                    placeholder="e.g. Le Labo Rooftop" accessibilityLabel="Name (shown to accepted members)"
                  />
                </View>

                {/* Public location labels */}
                <View style={s.section}>
                  <Text accessibilityRole="header" style={people.section}>What others see before they are accepted</Text>
                  <FormLabel>City</FormLabel>
                  <FieldInput draft value={city} onChangeText={setCity} accessibilityLabel="City" placeholder="e.g. Paris" />
                  <FormLabel optional>Neighborhood</FormLabel>
                  <FieldInput draft value={neighborhood} onChangeText={setNeighborhood} accessibilityLabel="Neighborhood (optional)" placeholder="e.g. Le Marais" />
                  <FormLabel optional>Venue name</FormLabel>
                  <FieldInput draft value={venueName} onChangeText={setVenueName} accessibilityLabel="Venue name (optional)" placeholder="e.g. Rooftop bar" />

                  <FormLabel>How much they see</FormLabel>
                  <View style={s.options}>
                    {PREVIEW_OPTIONS.map((opt) => (
                      <OptionRow key={opt.value} label={opt.label} detail={opt.desc} on={publicPreviewLevel === opt.value} onPress={() => setPublicPreviewLevel(opt.value)} />
                    ))}
                  </View>
                </View>

                {/* Exact location visibility */}
                <View style={s.section}>
                  <Text accessibilityRole="header" style={people.section}>When accepted guests see the exact place</Text>
                  <View style={s.options}>
                    {EXACT_VIS_OPTIONS.map((opt) => (
                      <OptionRow key={opt.value} label={opt.label} detail={opt.desc} on={exactVisibility === opt.value} onPress={() => setExactVisibility(opt.value)} />
                    ))}
                  </View>

                  {exactVisibility === 'exact_private_host_reveal' && existing?.id && !existing?.hostRevealed && (
                    <PlanButton wide tone="ink" label={revealing ? 'Revealing…' : 'Reveal exact location now'} onPress={handleReveal} disabled={revealing} style={s.reveal} />
                  )}
                  {existing?.hostRevealed && (
                    <View style={s.revealed}>
                      <CheckCircle2 size={20} strokeWidth={2.3} color={color.success} />
                      <Text style={s.revealedText}>Exact location has been revealed to accepted members.</Text>
                    </View>
                  )}
                </View>

                {/* Check-in settings */}
                <View style={s.section}>
                  <Text accessibilityRole="header" style={people.section}>Check-in settings</Text>

                  <SwitchRow label="Require check-in" detail="Members must check in to confirm attendance" value={checkInRequired} onChange={setCheckInRequired} />

                  {checkInRequired && (
                    <>
                      <FormLabel>Check-in radius</FormLabel>
                      <View style={choice.row}>
                        {RADIUS_PRESETS.map((r) => (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityState={{ selected: Boolean(radiusM === r) }} aria-pressed={Boolean(radiusM === r)}
                            key={r}
                            style={({ pressed }) => [choice.chip, radiusM === r && choice.on, pressed && choice.pressed]}
                            onPress={() => setRadiusM(r)}
                          >
                            <Text style={[choice.text, radiusM === r && choice.textOn]}>{r} m</Text>
                          </Pressable>
                        ))}
                      </View>
                      <Text style={[field.hint, s.hint]}>Members must be within {radiusM} m of the meeting place to check in.</Text>
                    </>
                  )}
                </View>

                {/* Attendance visibility */}
                <View style={s.section}>
                  <Text accessibilityRole="header" style={people.section}>Attendance visibility</Text>

                  <SwitchRow label="Show arrival status to attendees" detail="Everyone sees who has arrived or is on the way, never where they are" value={arrivalStatusVisible} onChange={setArrivalStatusVisible} />

                  <SwitchRow label="Record late / no-show" detail="Late arrivals and no-shows are noted. Nothing follows from them automatically" spoken="Record late or no-show" value={noShowAffectsReliability} onChange={setNoShowAffectsReliability} />
                </View>
              </>
            )}

          </FormScrollView>
          <SheetFoot>
            {err ? <Outcome alert>{err}</Outcome> : null}
            <SheetButton label="Save" busy={saving} disabled={saving} onPress={() => { void handleSave(); }} />
          </SheetFoot>
          <SheetEnd />
        </View>
      </KeyboardSafeScrollView>

      {/* Mounted only while open: the picker reads safe-area insets and starts
          its own location work on mount, and neither is worth paying for while
          it is invisible. It also keeps this modal renderable without a
          SafeAreaProvider, which is how its existing tests render it. */}
      {placePickerOpen && (
      <GlobalPlacePicker
        visible={placePickerOpen}
        title="Meetup location"
        placeholder="City, venue or address…"
        allowGPS
        usedFor="geofence_location"
        onSelect={handlePlacePicked}
        onClose={() => setPlacePickerOpen(false)}
      />
      )}
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  sheet: { maxHeight: '93%' },
  scroll: { flexGrow: 0, flexShrink: 1 },
  body: { paddingHorizontal: 20, paddingBottom: 12 },
  section: { gap: 8, marginTop: 12 },
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 8 },
  sectionTitle: { marginTop: 0 },
  fieldLabel: { marginTop: 12 },
  opt: { fontWeight: '500', color: brand.secondary },
  options: { gap: 10 },
  reveal: { marginTop: 6 },
  revealed: { flexDirection: 'row', alignItems: 'flex-start', gap: 9, marginTop: 6 },
  revealedText: { flex: 1, fontSize: 15.5, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: brand.ink },
  hint: { marginTop: 8 },
});

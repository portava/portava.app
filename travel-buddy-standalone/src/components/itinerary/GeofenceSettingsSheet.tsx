/**
 * GeofenceSettingsSheet — host geofence configuration for plan meetups.
 * Only renders when plan_geofence_enabled feature flag is on.
 * Gated: shows nothing until featureEnabled=true from the API.
 */
import React, { useState, useEffect, useCallback } from 'react'; import { showAlert } from '../../lib/showAlert.ts';
import {
  View, Text, Pressable, Modal, ScrollView, Switch,
  Alert, StyleSheet, TextInput,
} from 'react-native';
import { X, MapPin, Clock, Users, Eye, Shield } from 'lucide-react-native';
import { color, space, radius, type as t, icon, dot} from '../../theme/tokens.ts';
import { GpsLocationCapture } from '../location/GpsLocationCapture.tsx';
import { GlobalPlacePicker } from '../selectors/GlobalPlacePicker.tsx';
import { resolvePickedPlace } from '../../lib/location/applyPickedPlace.ts';
import type { Place } from '../../lib/location/placeTypes.ts';
import { KeyboardSafeScrollView } from '../ui/KeyboardSafeView.tsx'; import { errorCopy } from '../../lib/errorCopy.ts';
import {
  setGeofence, revealExactLocation,
  type PublicPreviewLevel, type ExactVisibility, type GeofenceData,
} from '../../services/geofence.ts'; import { formatDistance, joinSentences, tr } from '../../i18n/index.ts'; import { trx } from '../../i18n/rich.ts';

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
  { value: 'city_only',     label: tr('tripLive.cityOnly'),         desc: tr('tripLive.guestsSeeCityNameOnly') },
  { value: 'neighborhood',  label: tr('tripLive.neighborhood'),      desc: tr('tripLive.guestsSeeNeighborhoodArea') },
  { value: 'venue_tagged',  label: tr('tripLive.venueTagged'),      desc: tr('tripLive.guestsSeeVenueNameNoAddress') },
];

const EXACT_VIS_OPTIONS: { value: ExactVisibility; label: string; desc: string }[] = [
  { value: 'exact_after_acceptance', label: tr('tripLive.revealAfterAcceptance'), desc: tr('tripLive.acceptedGuestsSeeFullLocationImmediately') },
  { value: 'exact_private_host_reveal', label: tr('tripLive.illRevealItManually'), desc: tr('tripLive.youRevealExactLocationWhenReady') },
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
      tr('tripLive.replaceWhatYouTyped'),
      tr('tripLive.isLinkedReplacePublicLabelsEnteredOwn', { displayName: place.displayName }),
      [
        { text: tr('tripLive.keepMine'), style: 'cancel' },
        {
          text: tr('tripLive.useThisPlace'),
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

  const handleSave = async () => {
    if (!chosen && !stored) {
      setErr(tr('tripLive.chooseMeetingPlaceFirst'));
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
      setErr(errorCopy(e, tr('tripLive.couldNotSaveMeetingPlace')));
    } finally {
      setSaving(false);
    }
  };

  const handleReveal = () => {
    Alert.alert(
      tr('tripLive.revealExactLocation'),
      tr('tripLive.acceptedMembersWillImmediatelySeeExact'),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('tripLive.revealNow'),
          onPress: async () => {
            setRevealing(true);
            try {
              await revealExactLocation(tripId);
              showAlert(tr('tripLive.locationRevealed'), tr('tripLive.acceptedMembersCanNowSeeExactMeetup'));
              onSaved();
            } catch (e: any) {
              showAlert(tr('common.error'), errorCopy(e, tr('tripLive.couldNotRevealLocation')));
            } finally {
              setRevealing(false);
            }
          },
        },
      ],
    );
  };

  return (
    <Modal visible animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardSafeScrollView style={{ justifyContent: 'flex-end' }}>
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={s.sheet}>
          <View style={s.handle} />

          <View style={s.header}>
            <Shield size={18} color={color.deep} />
            <Text style={s.headerTitle}>{tr('tripLive.meetingPlaceAndCheckIn')}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={tr('common.close')} onPress={onClose} hitSlop={8} style={{ marginStart: 'auto' }}>
              <X size={20} color={color.mute} />
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={s.body} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">

            {/* Enable/disable toggle */}
            <View style={s.row}>
              <Text style={s.label}>{tr('tripLive.checkInAtMeetingPlace')}</Text>
              <Switch accessibilityLabel={tr('tripLive.checkInAtMeetingPlace')} value={hostEnabled} onValueChange={setHostEnabled} trackColor={{ true: color.deep }} />
            </View>

            {hostEnabled && (
              <>
                {/* The exact meeting place (private — never shown to guests) */}
                <View style={s.section}>
                  <View style={s.sectionHeader}>
                    <MapPin size={14} color={color.deep} />
                    <Text style={s.sectionTitle}>{tr('tripLive.meetingPlace')}</Text>
                    <Text style={s.badge}>{tr('common.private')}</Text>
                  </View>
                  <Text style={s.sectionDesc}>
                    {joinSentences(tr('tripLive.guestsNeverSeeCoordinates'), stored && !chosen && tr('tripLive.savedPlaceStaysUntilAnother'))}
                  </Text>

                  {/* The map and the place search below rest while an answer is on its way: this sheet closes with it,
                      and on iOS closing it under an open one leaves the app without touches. */}
                  <View pointerEvents={saving || revealing ? 'none' : 'auto'}>
                    <GpsLocationCapture
                      key={searched} // a place found by its name is shown like one from the map
                      onLight
                      initialLabel={chosen?.name ?? (stored ? existing.locationName || tr('tripLive.theSavedPlace') : undefined)}
                      onCapture={(result) => setChosen(result && result.lat != null && result.lng != null ? { lat: result.lat, lng: result.lng, name: result.displayName } : null)}
                    />
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    testID="geofence-pick-place"
                    style={s.pickPlaceBtn}
                    onPress={() => setPlacePickerOpen(true)}
                    disabled={saving || revealing}
                  >
                    <MapPin size={13} color={color.signal} />
                    <Text style={s.pickPlaceText}>{tr('tripLive.searchForAPlace')}</Text>
                  </Pressable>

                  <Text style={s.fieldLabel}>{trx('tripLive.venueLocationName', { text: <Text style={s.opt}>{tr('tripLive.shownToAcceptedMembers')}</Text> })}</Text>
                  <TextInput
                    style={s.input}
                    value={locationName}
                    onChangeText={setLocationName}
                    placeholder={tr('tripLive.eGLeLaboRooftop')}
                    placeholderTextColor={color.faint}
                  />
                </View>

                {/* Public location labels */}
                <View style={s.section}>
                  <View style={s.sectionHeader}>
                    <Eye size={14} color={color.deep} />
                    <Text style={s.sectionTitle}>{tr('tripLive.whatNonAcceptedGuestsSee')}</Text>
                  </View>
                  <Text style={s.fieldLabel}>{tr('profile.city')}</Text>
                  <TextInput style={s.input} value={city} onChangeText={setCity} placeholder={tr('tripLive.eGParis')} placeholderTextColor={color.faint} />
                  <Text style={s.fieldLabel}>{trx('tripLive.neighborhood2', { text: <Text style={s.opt}>{tr('tripLive.optional')}</Text> })}</Text>
                  <TextInput style={s.input} value={neighborhood} onChangeText={setNeighborhood} placeholder={tr('tripLive.eGLeMarais')} placeholderTextColor={color.faint} />
                  <Text style={s.fieldLabel}>{trx('tripLive.venueTag', { text: <Text style={s.opt}>{tr('tripLive.optional')}</Text> })}</Text>
                  <TextInput style={s.input} value={venueName} onChangeText={setVenueName} placeholder={tr('tripLive.eGRooftopBar')} placeholderTextColor={color.faint} />

                  <Text style={[s.fieldLabel, { marginTop: space.md }]}>{tr('tripLive.previewLevelNonAcceptedGuests')}</Text>
                  {PREVIEW_OPTIONS.map((opt) => (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected: Boolean(publicPreviewLevel === opt.value) }}
                      key={opt.value}
                      style={[s.optionRow, publicPreviewLevel === opt.value && s.optionRowActive]}
                      onPress={() => setPublicPreviewLevel(opt.value)}
                    >
                      <View style={s.radioOuter}>
                        {publicPreviewLevel === opt.value && <View style={s.radioInner} />}
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={[s.optionLabel, publicPreviewLevel === opt.value && s.optionLabelActive]}>{opt.label}</Text>
                        <Text style={s.optionDesc}>{opt.desc}</Text>
                      </View>
                    </Pressable>
                  ))}
                </View>

                {/* Exact location visibility */}
                <View style={s.section}>
                  <View style={s.sectionHeader}>
                    <Eye size={14} color={color.deep} />
                    <Text style={s.sectionTitle}>{tr('tripLive.exactLocationVisibilityAcceptedGuests')}</Text>
                  </View>
                  {EXACT_VIS_OPTIONS.map((opt) => (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected: Boolean(exactVisibility === opt.value) }}
                      key={opt.value}
                      style={[s.optionRow, exactVisibility === opt.value && s.optionRowActive]}
                      onPress={() => setExactVisibility(opt.value)}
                    >
                      <View style={s.radioOuter}>
                        {exactVisibility === opt.value && <View style={s.radioInner} />}
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={[s.optionLabel, exactVisibility === opt.value && s.optionLabelActive]}>{opt.label}</Text>
                        <Text style={s.optionDesc}>{opt.desc}</Text>
                      </View>
                    </Pressable>
                  ))}

                  {exactVisibility === 'exact_private_host_reveal' && existing?.id && !existing?.hostRevealed && (
                    <Pressable style={[s.revealBtn, revealing && { opacity: 0.5 }]} onPress={handleReveal} disabled={revealing}>
                      <Text style={s.revealBtnText}>{revealing ? tr('tripLive.revealing') : tr('tripLive.revealExactLocationNow')}</Text>
                    </Pressable>
                  )}
                  {existing?.hostRevealed && (
                    <Text style={s.revealedLabel}>{tr('tripLive.exactLocationHasBeenRevealedAccepted')}</Text>
                  )}
                </View>

                {/* Check-in settings */}
                <View style={s.section}>
                  <View style={s.sectionHeader}>
                    <Clock size={14} color={color.deep} />
                    <Text style={s.sectionTitle}>{tr('tripLive.checkInSettings')}</Text>
                  </View>

                  <View style={s.row}>
                    <View style={{ flex: 1 }}>
                      <Text style={s.optionLabel}>{tr('tripLive.requireCheckIn')}</Text>
                      <Text style={s.optionDesc}>{tr('tripLive.membersMustCheckConfirmAttendance')}</Text>
                    </View>
                    <Switch accessibilityLabel={tr('tripLive.requireCheckIn')} value={checkInRequired} onValueChange={setCheckInRequired} trackColor={{ true: color.deep }} />
                  </View>

                  {checkInRequired && (
                    <>
                      <Text style={[s.fieldLabel, { marginTop: space.md }]}>{tr('tripLive.checkInRadius')}</Text>
                      <View style={s.presetRow}>
                        {RADIUS_PRESETS.map((r) => (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityState={{ selected: Boolean(radiusM === r) }}
                            key={r}
                            style={[s.presetChip, radiusM === r && s.presetChipActive]}
                            onPress={() => setRadiusM(r)}
                          >
                            <Text style={[s.presetText, radiusM === r && s.presetTextActive]}>{formatDistance(r, 'm')}</Text>
                          </Pressable>
                        ))}
                      </View>
                      <Text style={s.optionDesc}>{tr('tripLive.membersMustWithinMeetupCheck', { distance: formatDistance(radiusM, 'm') })}</Text>
                    </>
                  )}
                </View>

                {/* Attendance visibility */}
                <View style={s.section}>
                  <View style={s.sectionHeader}>
                    <Users size={14} color={color.deep} />
                    <Text style={s.sectionTitle}>{tr('tripLive.attendanceVisibility')}</Text>
                  </View>

                  <View style={s.row}>
                    <View style={{ flex: 1 }}>
                      <Text style={s.optionLabel}>{tr('tripLive.showArrivalStatusAttendees')}</Text>
                      <Text style={s.optionDesc}>{tr('tripLive.attendeesSeeEachOthersStatusArrived')}</Text>
                    </View>
                    <Switch accessibilityLabel={tr('tripLive.showArrivalStatusAttendees')} value={arrivalStatusVisible} onValueChange={setArrivalStatusVisible} trackColor={{ true: color.deep }} />
                  </View>

                  <View style={[s.row, { marginTop: space.md }]}>
                    <View style={{ flex: 1 }}>
                      <Text style={s.optionLabel}>{tr('tripLive.recordLateNoShow')}</Text>
                      <Text style={s.optionDesc}>{tr('tripLive.noShowsRecordedFutureReliabilityFeatures')}</Text>
                    </View>
                    <Switch accessibilityLabel={tr('tripLive.recordLateNoShow2')} value={noShowAffectsReliability} onValueChange={setNoShowAffectsReliability} trackColor={{ true: color.deep }} />
                  </View>
                </View>
              </>
            )}

            {err ? <Text style={s.errText}>{err}</Text> : null}

            <Pressable style={[s.saveBtn, saving && { opacity: 0.5 }]} onPress={handleSave} disabled={saving}>
              <Text style={s.saveBtnText}>{saving ? tr('common.saving') : tr('common.save')}</Text>
            </Pressable>
          </ScrollView>
        </View>
      </KeyboardSafeScrollView>

      {/* Mounted only while open: the picker reads safe-area insets and starts
          its own location work on mount, and neither is worth paying for while
          it is invisible. It also keeps this modal renderable without a
          SafeAreaProvider, which is how its existing tests render it. */}
      {placePickerOpen && (
      <GlobalPlacePicker
        visible={placePickerOpen}
        title={tr('tripLive.meetupLocation')}
        placeholder={tr('tripLive.cityVenueOrAddress')}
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
  overlay:       { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet:         { backgroundColor: '#fff', borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: '93%' },
  handle:        { width: 36, height: 4, borderRadius: 2, backgroundColor: color.haze, alignSelf: 'center', marginTop: 10, marginBottom: 4 },
  header:        { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: space.lg, paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: color.haze },
  headerTitle:   { ...t.body, color: color.ink, fontWeight: '700', fontSize: 16, flexShrink: 1 },
  body:          { paddingHorizontal: space.lg, paddingBottom: 48, gap: 4 },
  section:       { backgroundColor: '#F8F7F4', borderRadius: radius.md, padding: space.md, gap: 8, marginTop: space.md },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  sectionTitle:  { ...t.body, color: color.ink, fontWeight: '700', flexShrink: 1 },
  sectionDesc:   { ...t.small, color: color.mute },
  badge:         { backgroundColor: '#E3F1EA', borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2, ...t.small, color: color.success, fontWeight: '700', marginStart: 'auto', flexShrink: 1 },
  row:           { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  label:         { ...t.body, color: color.ink, fontWeight: '600', flex: 1 },
  fieldLabel:    { ...t.small, color: color.mute, fontWeight: '600' },
  opt:           { fontWeight: '400', color: color.faint },
  input:         { backgroundColor: '#fff', borderWidth: 1, borderColor: color.haze, borderRadius: radius.sm, padding: 10, ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink },
  optionRow:     { flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 10, borderRadius: radius.sm, backgroundColor: '#fff', borderWidth: 1, borderColor: color.haze },
  optionRowActive:{ borderColor: color.deep, backgroundColor: '#EFF5F7' },
  radioOuter:    { width: icon.s18, height: icon.s18, borderRadius: icon.s18 / 2, borderWidth: 2, borderColor: color.mute, alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  radioInner:    { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, backgroundColor: color.deep },
  optionLabel:   { ...t.body, color: color.ink, fontWeight: '600' },
  optionLabelActive: { color: color.deep },
  optionDesc:    { ...t.small, color: color.mute },
  presetRow:     { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 },
  presetChip:    { borderRadius: 20, paddingHorizontal: 14, paddingVertical: 7, backgroundColor: color.haze },
  presetChipActive:{ backgroundColor: color.deep },
  presetText:    { ...t.small, color: color.mute, fontWeight: '600' },
  presetTextActive:{ color: '#fff' },
  revealBtn:     { backgroundColor: color.signal, borderRadius: radius.sm, padding: 11, alignItems: 'center', marginTop: 8 },
  revealBtnText: { ...t.body, color: '#fff', fontWeight: '700' },
  revealedLabel: { ...t.small, color: color.success, fontWeight: '600' },
  errText:       { ...t.small, color: color.signal, marginTop: 4 },
  pickPlaceBtn:  { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 6 },
  pickPlaceText: { ...t.small, color: color.signal, fontWeight: '600' },
  saveBtn:       { backgroundColor: color.deep, borderRadius: radius.md, padding: 14, alignItems: 'center', marginTop: space.lg },
  saveBtnText:   { ...t.body, color: '#fff', fontWeight: '700' },
});

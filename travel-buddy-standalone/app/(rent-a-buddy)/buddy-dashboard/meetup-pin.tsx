/**
 * Buddy dashboard — Meetup spot pin.
 *
 * Lets a buddy set / adjust / clear their approximate meetup-base pin
 * (neighbourhood-level, never a home address). Saves via
 * PATCH /api/rent-a-buddy/me/profile — both coordinates or both null.
 */
import React, { useEffect, useState, useCallback } from 'react';
import { View, StyleSheet, Pressable, Alert } from 'react-native';
import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { MapPin, MapPinOff, ShieldCheck, Trash2 } from 'lucide-react-native';
import { TravelErrorState } from '../../../src/components/primitives';
import { FootButton, FormPage } from '../../../src/components/rentabuddy/BookingForm.tsx';
import { Big, PAD, Words, column } from '../../../src/components/rentabuddy/BookingKit.tsx';
import { BuddyPageHeader } from '../../../src/components/rentabuddy/BuddyPageHeader';
import { SettingsButton } from '../../../src/components/settings/SettingsUI.tsx';
import { Slab, WorkLoading } from '../../../src/components/buddyWork/WorkKit.tsx';
import { MapLocationPicker } from '../../../src/components/location/MapLocationPicker';
import type { Place } from '../../../src/lib/location/placeTypes';
import { brand, corner } from '../../../src/theme/brand.ts';
import { avatar } from '../../../src/theme/tokens.ts';
import {
  getMyBuddyProfile, updateMyBuddyProfile, bookingErrorCopy
} from '../../../src/services/rentABuddy';
import { changeNotice, REPEAT_IS_SAFE } from '../../../src/services/rentABuddyBookingErrors';
import { roundMeetupPin, buildMeetupPinPatch } from '../../../src/lib/meetupPin.ts';

export default function BuddyMeetupPin() {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Saved pin (as currently persisted on the profile).
  const [savedLat, setSavedLat] = useState<number | null>(null);
  const [savedLng, setSavedLng] = useState<number | null>(null);

  // Draft pin (pending save). Mirrors saved values until the user picks.
  const [draftLat, setDraftLat] = useState<number | null>(null);
  const [draftLng, setDraftLng] = useState<number | null>(null);
  const [draftLabel, setDraftLabel] = useState<string | null>(null);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    const res = await getMyBuddyProfile();
    if (!res.ok) {
      setLoadError(bookingErrorCopy(res.error, 'Please try again.'));
    } else {
      const p = res.data.profile;
      const lat = typeof p?.meetupBaseLat === 'number' ? p.meetupBaseLat : null;
      const lng = typeof p?.meetupBaseLng === 'number' ? p.meetupBaseLng : null;
      setSavedLat(lat);
      setSavedLng(lng);
      setDraftLat(lat);
      setDraftLng(lng);
      setDraftLabel(null);
    }
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const hasDraftPin = draftLat != null && draftLng != null;
  const dirty = draftLat !== savedLat || draftLng !== savedLng;

  const handlePicked = useCallback((place: Place) => {
    setPickerOpen(false);
    // Round to ~3 decimal places (≈110 m) so the stored pin is genuinely
    // approximate — neighbourhood-level, never an exact address.
    const rounded = roundMeetupPin(place.lat, place.lng);
    if (!rounded) return;
    setDraftLat(rounded.lat);
    setDraftLng(rounded.lng);
    setDraftLabel(place.displayName ?? place.name ?? null);
  }, []);

  async function save() {
    if (saving) return;
    setSaving(true);
    const res = await updateMyBuddyProfile(buildMeetupPinPatch(draftLat, draftLng));
    setSaving(false);
    if (!res.ok) {
      Alert.alert(...changeNotice(res, 'Could not save', 'Please try again.', REPEAT_IS_SAFE));
      return;
    }
    setSavedLat(draftLat);
    setSavedLng(draftLng);
    Alert.alert(
      hasDraftPin ? 'Meetup spot saved' : 'Meetup spot cleared',
      hasDraftPin
        ? 'Travelers will now see distances measured from this approximate area.'
        : 'Distances will fall back to your city center.',
    );
  }

  function clearDraft() {
    setDraftLat(null);
    setDraftLng(null);
    setDraftLabel(null);
  }

  const header = <BuddyPageHeader inColumn title="Meetup spot" onBack={() => returnToPreviousScreen('/(rent-a-buddy)/buddy-dashboard')} />;
  if (loading || loadError) {
    return (
      <View style={s.page}>
        {header}
        {loading ? <WorkLoading label="Loading your meetup spot…" tall={230} rows={2} />
          : <View style={[column, { paddingTop: 16 }]}><TravelErrorState sub={loadError ?? undefined} onRetry={() => { void load(); }} /></View>}
      </View>
    );
  }

  const Mark = hasDraftPin ? MapPin : MapPinOff;
  return (
    <View style={s.page}>
      <FormPage header={header} foot={<FootButton label={saving ? 'Saving…' : 'Save meetup spot'} ready={dirty && !saving} busy={saving} onPress={save} />}>
        {/* Current pin */}
        <View style={[s.pin, hasDraftPin && s.pinSet]}>
          <View style={s.pinTop}>
            <Mark size={38} strokeWidth={2.2} color={brand.ink} />
            {hasDraftPin && (
              <Pressable accessibilityRole="button" accessibilityLabel="Remove the pin" onPress={clearDraft} style={({ pressed }) => [s.remove, pressed && { opacity: 0.8 }]}>
                <Trash2 size={20} strokeWidth={2.3} color={brand.ink} />
              </Pressable>
            )}
          </View>
          <View style={{ gap: 6 }}>
            <Big most={38} inset={4 * PAD} style={{ color: brand.ink }}>{hasDraftPin ? draftLabel ?? 'Pinned meetup area' : 'No meetup spot pinned'}</Big>
            <Words as="strong">
              {hasDraftPin
                ? `${draftLat!.toFixed(3)}, ${draftLng!.toFixed(3)}${dirty ? ' · not saved yet' : ''}`
                : dirty ? 'Pin will be cleared when you save' : 'Distances use your city center'}
            </Words>
          </View>
          <SettingsButton tone="ink" icon={MapPin} label={hasDraftPin ? 'Adjust pin on map' : 'Drop a pin on the map'} onPress={() => setPickerOpen(true)} />
        </View>

        <Words>
          Pin the general area where you usually meet travelers: a neighborhood,
          landmark, or transit hub. Search results use it to show how far you are
          from a traveler.
        </Words>

        {/* Privacy note */}
        <Slab title="Approximate area only" icon={ShieldCheck}>
          <Words>
            This pin marks a rough area, never your home address. It's rounded to
            about 100 m. That rounded point is what others see on the map, and what
            distances in the app are measured from. Travelers never see the exact point.
          </Words>
        </Slab>
      </FormPage>

      <MapLocationPicker
        visible={pickerOpen}
        initialLat={draftLat ?? undefined}
        initialLng={draftLng ?? undefined}
        onConfirm={handlePicked}
        onCancel={() => setPickerOpen(false)}
      />
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  pin: { borderRadius: corner.card, padding: PAD, gap: 26, backgroundColor: brand.soft },
  pinSet: { backgroundColor: brand.orange },
  pinTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 },
  remove: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
});

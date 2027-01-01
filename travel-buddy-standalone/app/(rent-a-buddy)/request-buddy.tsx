/**
 * request-buddy.tsx — open-marketplace screen (Mode B only).
 *
 * Opened without `buddyId` from marketplace.tsx. Lets the traveller post an
 * open request that any eligible buddy can respond to. Submits via
 * createRequest() → navigates to the offers screen.
 *
 * Per-buddy booking (Mode A) was retired. All specific-buddy "Book" entry
 * points now route to `/(rent-a-buddy)/checkout`.
 */
import React, { useState, useCallback } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { GlobalPlacePicker } from '../../src/components/selectors/GlobalPlacePicker';
import type { Place } from '../../src/lib/location/placeTypes';
import { corner, brand } from '../../src/theme/brand.ts';
import { buddyServiceName } from '../../src/lib/buddyServices.ts';
import { SettingsSwitch, TextField } from '../../src/components/settings/SettingsUI.tsx';
import { BuddyPageHeader } from '../../src/components/rentabuddy/BuddyPageHeader.tsx';
import { Words } from '../../src/components/rentabuddy/BookingKit.tsx';
import { Choices, CityField, FootButton, FormPage, Question } from '../../src/components/rentabuddy/BookingForm.tsx';
import { createRequest, findSentRequest } from '../../src/services/rentABuddy';
import { noReply, wishRefused } from '../../src/services/rentABuddyBookingErrors';
import { useOneAtATime } from '../../src/hooks/useOneAtATime';
import { SentCheckNotice, useSentCheck } from '../../src/components/rentabuddy/SentCheck';

// ── Open-request form (Mode B) ─────────────────────────────────────────────

const OPEN_CATEGORIES = ['city', 'nightlife', 'language', 'arrival', 'content', 'shopping', 'food', 'adventure', 'other'];
const DURATIONS = [
  { label: '1h', value: 60 }, { label: '2h', value: 120 }, { label: '3h', value: 180 },
  { label: 'Half day', value: 240 }, { label: 'Full day', value: 480 },
];
const BUDGET_OPTS = [
  { label: 'Under $20/hr', min: 0,   max: 20   },
  { label: '$20 to $40/hr', min: 20,  max: 40   },
  { label: '$40 to $70/hr', min: 40,  max: 70   },
  { label: 'Open budget', min: null, max: null  },
];
const POLICY_TEXT = "Requests must be for legitimate travel services only. Escort, adult, romantic, or illegal service requests are not permitted and result in a permanent ban.";

function OpenRequestForm() {
  const [city, setCity]                       = useState('');
  const [cityCoords, setCityCoords]           = useState<{ lat: number; lng: number } | null>(null);
  const [cityPickerOpen, setCityPickerOpen]   = useState(false);
  const [category, setCategory]               = useState('city');
  const [durationMinutes, setDurationMinutes] = useState(120);
  const [budgetIdx, setBudgetIdx]             = useState(1);
  const [language, setLanguage]               = useState('');
  const [groupSize, setGroupSize]             = useState(1);
  const [notes, setNotes]                     = useState('');
  const [publicOnly, setPublicOnly]           = useState(false);
  const [loading, setLoading]                 = useState(false);

  const budget = BUDGET_OPTS[budgetIdx];
  const form = JSON.stringify([city, cityCoords, category, durationMinutes, budgetIdx, language, groupSize, notes, publicOnly]);
  const once = useOneAtATime(), check = useSentCheck(form), { look, clear } = check;

  const submit = useCallback(async () => {
    if (!city.trim()) { Alert.alert('Missing city', 'Please enter the city for your request.'); return; }
    setLoading(true); clear();
    const asked = {
      city: city.trim(),
      lat: cityCoords?.lat,
      lng: cityCoords?.lng,
      category, durationMinutes, groupSize,
      budgetMinUsd: budget.min ?? undefined,
      budgetMaxUsd: budget.max ?? undefined,
      languageNeeded: language.trim() || undefined,
      safetyPrefs: { publicOnly },
      notes: notes.trim() || undefined,
    };
    const at = Date.now(), result = await createRequest(asked);
    setLoading(false);
    if (noReply(result)) { await look(() => findSentRequest(asked, at)); return; } // a second one would be a second request
    if (!result.ok) {
      const { title, body, action } = wishRefused(result); // the form stays as it is
      Alert.alert(title, body, action ? [{ text: 'Not now', style: 'cancel' }, { text: action.label, onPress: () => router.push(action.route as any) }] : undefined);
      return;
    }
    Alert.alert(
      'Request Posted!',
      'Eligible Buddies in your city will see your request and can send you offers.',
      [{ text: 'View Offers', onPress: () => router.replace({ pathname: '/(rent-a-buddy)/offers' as any, params: { requestId: result.data.request.id } }) }]
    );
  }, [city, cityCoords, category, durationMinutes, groupSize, budget, language, publicOnly, notes, look, clear]);

  return (
    <FormPage
      header={<BuddyPageHeader inColumn title="Request a Buddy" onBack={() => returnToPreviousScreen('/(rent-a-buddy)/marketplace')} />}
      foot={<>
        <SentCheckNotice check={check} what="request" onOpen={(requestId, sure) => router[sure ? 'replace' : 'push']({ pathname: '/(rent-a-buddy)/offers' as any, params: { requestId } })} />
        <FootButton label={loading ? 'Posting…' : 'Post Request'} busy={loading} ready={!(loading || check.locked || !city.trim())} onPress={() => void once(submit)} />
      </>}
    >
      <View style={s.start}>
        <CityField city={city} empty="e.g. Tokyo, Barcelona…" onPress={() => setCityPickerOpen(true)} />
        <Words as="quiet">{POLICY_TEXT}</Words>
      </View>
      <GlobalPlacePicker
        visible={cityPickerOpen}
        onClose={() => setCityPickerOpen(false)}
        onSelect={(place: Place) => {
          setCity(place.city ?? place.name);
          setCityCoords(place.lat != null && place.lng != null ? { lat: place.lat, lng: place.lng } : null);
        }}
        mode="city"
        title="Which city?"
        usedFor="buddy_request"
      />

      <Question title="What kind of Buddy?">
        <Choices options={OPEN_CATEGORIES.map((key) => ({ key, label: key === 'other' ? 'Other' : buddyServiceName(key) }))} chosen={category} onPick={setCategory} />
      </Question>

      <Question title="For how long?">
        <Choices options={DURATIONS.map((d) => ({ key: d.value, label: d.label }))} chosen={durationMinutes} onPick={setDurationMinutes} />
      </Question>

      <Question title="Your budget">
        <Choices options={BUDGET_OPTS.map((b, i) => ({ key: i, label: b.label }))} chosen={budgetIdx} onPick={setBudgetIdx} />
      </Question>

      <Question title="Group size">
        <Choices options={[1, 2, 3, 4, 5, 6].map((n) => ({ key: n, label: n < 6 ? String(n) : '6+' }))} chosen={groupSize} onPick={setGroupSize} />
      </Question>

      <Question title="Language needed (optional)">
        <TextField accessibilityLabel="Language needed (optional)" placeholder="e.g. English, Spanish…" value={language} onChangeText={setLanguage} />
      </Question>

      <Question title="Additional notes">
        <TextField style={s.many} accessibilityLabel="Additional notes" placeholder="Describe what you're looking for…" value={notes} onChangeText={setNotes} multiline numberOfLines={4} textAlignVertical="top" />
      </Question>

      <View style={s.toggle}>
        <View style={s.toggleWords}>
          <Text style={s.toggleTitle}>Public meetup only</Text>
          <Words as="quiet">Require all Buddies to meet in public places</Words>
        </View>
        <SettingsSwitch accessibilityLabel="Public meetup only" value={publicOnly} onValueChange={setPublicOnly} />
      </View>
    </FormPage>
  );
}

// ── Entry point ───────────────────────────────────────────────────────────

export default function RequestBuddy() {
  return <OpenRequestForm />;
}

// ── Styles ────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  start: { gap: 14 },
  many: { minHeight: 124 },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: 16, borderRadius: corner.tile, padding: 20, backgroundColor: brand.soft },
  toggleWords: { flex: 1, gap: 3 },
  toggleTitle: { fontSize: 18, lineHeight: 24, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
});

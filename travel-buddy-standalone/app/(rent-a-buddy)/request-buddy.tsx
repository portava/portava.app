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
import {
  View, Text, TextInput, Pressable, StyleSheet, Alert, Switch,
} from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { KeyboardSafeScrollView } from '../../src/components/ui/KeyboardSafeView';
import { GlobalPlacePicker } from '../../src/components/selectors/GlobalPlacePicker';
import type { Place } from '../../src/lib/location/placeTypes';
import { ArrowLeft, Send } from '../../src/components/icons/directional';
import { color, space, radius, type as t } from '../../src/theme/tokens';
import { TravelChip } from '../../src/components/primitives';
import { createRequest, bookingErrorCopy, findSentRequest } from '../../src/services/rentABuddy';
import { noReply } from '../../src/services/rentABuddyBookingErrors';
import { useOneAtATime } from '../../src/hooks/useOneAtATime';
import { SentCheckNotice, useSentCheck } from '../../src/components/rentabuddy/SentCheck'; import { codeLabel, formatSpan, formatUsd, ltrText, tr } from '../../src/i18n/index.ts'; import { storedLanguages } from '../../src/lib/typedNames.ts';

// ── Open-request form (Mode B) ─────────────────────────────────────────────

const OPEN_CATEGORIES = ['city', 'nightlife', 'language', 'arrival', 'content', 'shopping', 'food', 'adventure', 'other'];
const DURATIONS = [
  { label: formatSpan(1, 'hour'), value: 60 }, { label: formatSpan(2, 'hour'), value: 120 }, { label: formatSpan(3, 'hour'), value: 180 },
  { label: tr('buddyBooking.halfDay'), value: 240 }, { label: tr('buddyBooking.fullDay'), value: 480 },
];
const BUDGET_OPTS = [
  { label: tr('buddyBooking.underPerHour', { money: formatUsd(20) }), min: 0,   max: 20   },
  { label: tr('buddyBooking.fromToPerHour', { from: formatUsd(20), to: formatUsd(40) }),  min: 20,  max: 40   },
  { label: tr('buddyBooking.fromToPerHour', { from: formatUsd(40), to: formatUsd(70) }),  min: 40,  max: 70   },
  { label: tr('buddyBooking.openBudget'), min: null, max: null  },
];
const POLICY_TEXT = tr('buddyBooking.requestsMustLegitimateTravelServices');

function OpenRequestForm() {
  const insets = useSafeAreaInsets();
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
    if (!city.trim()) { Alert.alert(tr('buddyBooking.missingCity'), tr('buddyBooking.pleaseEnterCityRequest')); return; }
    setLoading(true); clear();
    const asked = {
      city: city.trim(),
      lat: cityCoords?.lat,
      lng: cityCoords?.lng,
      category, durationMinutes, groupSize,
      budgetMinUsd: budget.min ?? undefined,
      budgetMaxUsd: budget.max ?? undefined,
      languageNeeded: storedLanguages(language) || undefined,
      safetyPrefs: { publicOnly },
      notes: notes.trim() || undefined,
    };
    const at = Date.now(), result = await createRequest(asked);
    setLoading(false);
    if (noReply(result)) { await look(() => findSentRequest(asked, at)); return; } // a second one would be a second request
    if (!result.ok) { Alert.alert(tr('common.error'), bookingErrorCopy(result.error)); return; }
    Alert.alert(
      tr('buddyBooking.requestPosted'),
      tr('buddyBooking.eligibleBuddiesCityWillSeeRequestCan'),
      [{ text: tr('buddyBooking.viewOffers'), onPress: () => router.replace({ pathname: '/(rent-a-buddy)/offers' as any, params: { requestId: result.data.request.id } }) }]
    );
  }, [city, cityCoords, category, durationMinutes, groupSize, budget, language, publicOnly, notes, look, clear]);

  return (
    <KeyboardSafeScrollView style={[s.root, { paddingTop: insets.top }]}>
      <View style={s.header}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.back()} style={s.backBtn}>
          <ArrowLeft size={20} color={color.ink} />
        </Pressable>
        <Text style={s.title}>{tr('buddyBooking.requestABuddy')}</Text>
      </View>
      <FormScrollView style={s.body} contentContainerStyle={s.content} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        <Text style={s.notice}>{POLICY_TEXT}</Text>

        <Text style={s.label}>{tr('buddyBooking.city')}</Text>
        <Pressable onPress={() => setCityPickerOpen(true)}>
          <Text style={[s.input, !city && { color: color.mute }]} numberOfLines={1}>
            {city || tr('buddyBooking.eGTokyoBarcelona')}
          </Text>
        </Pressable>
        <GlobalPlacePicker
          visible={cityPickerOpen}
          onClose={() => setCityPickerOpen(false)}
          onSelect={(place: Place) => {
            setCity(place.city ?? place.name);
            setCityCoords(place.lat != null && place.lng != null ? { lat: place.lat, lng: place.lng } : null);
          }}
          mode="city"
          title={tr('buddyBooking.whichCity')}
          usedFor="buddy_request"
        />

        <Text style={s.label}>{tr('buddyBooking.category')}</Text>
        <View style={s.chips}>
          {OPEN_CATEGORIES.map((cat) => (
            <TravelChip key={cat} label={codeLabel(cat)} active={category === cat} onPress={() => setCategory(cat)} />
          ))}
        </View>

        <Text style={s.label}>{tr('buddyBooking.duration')}</Text>
        <View style={s.chips}>
          {DURATIONS.map((d) => (
            <TravelChip key={d.value} label={d.label} active={durationMinutes === d.value} onPress={() => setDurationMinutes(d.value)} />
          ))}
        </View>

        <Text style={s.label}>{tr('buddyBooking.budget2')}</Text>
        <View style={s.chips}>
          {BUDGET_OPTS.map((b, i) => (
            <TravelChip key={i} label={b.label} active={budgetIdx === i} onPress={() => setBudgetIdx(i)} />
          ))}
        </View>

        <Text style={s.label}>{tr('buddyBooking.groupSize')}</Text>
        <View style={s.row}>
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <Pressable key={n} style={[s.numBtn, groupSize === n && s.numBtnSel]} onPress={() => setGroupSize(n)}>
              <Text style={[s.numLabel, groupSize === n && s.numLabelSel]}>{n < 6 ? String(n) : ltrText('6+')}</Text>
            </Pressable>
          ))}
        </View>

        <Text style={s.label}>{tr('buddyBooking.languageNeededOptional')}</Text>
        <TextInput style={s.input} placeholder={tr('buddyBooking.eGEnglishSpanish')} placeholderTextColor={color.mute} value={language} onChangeText={setLanguage} />

        <Text style={s.label}>{tr('buddyBooking.additionalNotes')}</Text>
        <TextInput style={[s.input, s.textarea]} placeholder={tr('buddyBooking.describeWhatYoureLooking')} placeholderTextColor={color.mute} value={notes} onChangeText={setNotes} multiline numberOfLines={4} textAlignVertical="top" />

        <View style={s.toggleRow}>
          <View style={{ flex: 1 }}>
            <Text style={s.toggleLabel}>{tr('buddyBooking.publicMeetupOnly')}</Text>
            <Text style={s.toggleSub}>{tr('buddyBooking.requireAllBuddiesMeetPublicPlaces')}</Text>
          </View>
          <Switch value={publicOnly} onValueChange={setPublicOnly} trackColor={{ false: color.haze, true: color.deep }} />
        </View>

        <SentCheckNotice check={check} what="request" onOpen={(requestId, sure) => router[sure ? 'replace' : 'push']({ pathname: '/(rent-a-buddy)/offers' as any, params: { requestId } })} />
        <Pressable style={[s.submitBtn, (loading || check.locked || !city.trim()) && s.submitBtnDisabled]} onPress={() => void once(submit)} disabled={loading || check.locked || !city.trim()}>
          <Send size={16} color="#fff" />
          <Text style={s.submitBtnLabel}>{loading ? tr('buddyBooking.posting') : tr('buddyBooking.postRequest')}</Text>
        </Pressable>
      </FormScrollView>
    </KeyboardSafeScrollView>
  );
}

// ── Entry point ───────────────────────────────────────────────────────────

export default function RequestBuddy() {
  return <OpenRequestForm />;
}

// ── Styles ────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  root:              { flex: 1, backgroundColor: color.paper },
  header:            { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg, borderBottomWidth: 1, borderBottomColor: color.haze },
  backBtn:           { padding: space.xs },
  title:             { ...t.heading, color: color.ink },
  body:              { flex: 1 },
  content:           { padding: space.lg, paddingBottom: 60 },
  notice:            { ...t.small, color: color.mute, backgroundColor: color.haze, padding: space.md, borderRadius: radius.sm, marginBottom: space.lg, lineHeight: 18 },
  label:             { ...t.small, color: color.mute, fontWeight: '600', marginBottom: space.sm, marginTop: space.lg },
  input:             { ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink, backgroundColor: color.haze, borderRadius: radius.md, padding: space.md, borderWidth: 1, borderColor: color.haze, marginBottom: space.sm },
  textarea:          { minHeight: 72 },
  chips:             { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  row:               { flexDirection: 'row', gap: space.sm },
  numBtn:            { width: 44, height: 44, borderRadius: radius.sm, borderWidth: 1.5, borderColor: color.haze, alignItems: 'center', justifyContent: 'center' },
  numBtnSel:         { borderColor: color.deep, backgroundColor: `${color.deep}12` },
  numLabel:          { ...t.body, color: color.ink },
  numLabelSel:       { color: color.deep, fontWeight: '700' },
  toggleRow:         { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space.lg, padding: space.lg, backgroundColor: color.haze, borderRadius: radius.md },
  toggleLabel:       { ...t.body, color: color.ink, fontWeight: '600' },
  toggleSub:         { ...t.small, color: color.mute },
  submitBtn:         { marginTop: space.xl, backgroundColor: color.deep, borderRadius: radius.md, paddingVertical: space.lg, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm },
  submitBtnDisabled: { opacity: 0.4 },
  submitBtnLabel:    { ...t.body, color: '#fff', fontWeight: '700', flexShrink: 1 },
});

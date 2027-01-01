import React, { useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Calendar, Clock } from 'lucide-react-native';
import { GlobalPlacePicker } from '../../src/components/selectors/GlobalPlacePicker';
import type { Place } from '../../src/lib/location/placeTypes';
import { GlobalCalendarPicker } from '../../src/components/selectors/GlobalCalendarPicker';
import { GlobalTimePicker } from '../../src/components/selectors/GlobalTimePicker';
import { formatDisplayDate, fromISODate, fromHHmm, formatDisplayTime } from '../../src/lib/dateTime/formatters';
import { brand, corner, displayText, voice } from '../../src/theme/brand.ts';
import { TextField } from '../../src/components/settings/SettingsUI.tsx';
import { BuddyPageHeader } from '../../src/components/rentabuddy/BuddyPageHeader.tsx';
import { Words } from '../../src/components/rentabuddy/BookingKit.tsx';
import { Choices, CityField, DoneScene, DoneWords, FootButton, FormPage, PickField, Question } from '../../src/components/rentabuddy/BookingForm.tsx';
import { joinWaitlist, type BuddyCategory } from '../../src/services/rentABuddy';
import { changeNotice, REPEAT_IS_SAFE } from '../../src/services/rentABuddyBookingErrors';

const CATEGORIES: { key: BuddyCategory; label: string }[] = [
  { key: 'city', label: 'City Explorer' },
  { key: 'nightlife', label: 'Nightlife Guide' },
  { key: 'language', label: 'Language Bridge' },
  { key: 'shopping', label: 'Shopping Helper' },
  { key: 'arrival', label: 'Airport Arrival' },
  { key: 'content', label: 'Content Creator' },
  { key: 'adventure', label: 'Group Adventures' },
  { key: 'other', label: 'Custom' },
];

/** The most a person wants to pay an hour, in dollars; "Flexible" names none. */
const BUDGETS: Record<string, number | undefined> = { 'Under $20/hr': 20, '$20 to $40/hr': 40, '$40 to $70/hr': 70, Flexible: undefined };

/** The choice that covers this price, or none. */
const budgetFor = (max: string | undefined) =>
  Number(max) > 0 ? Object.keys(BUDGETS).find((name) => (BUDGETS[name] ?? Infinity) >= Number(max)) ?? '' : '';

export default function RentABuddyWaitlist() {
  const params = useLocalSearchParams<{ city?: string; budget?: string; notes?: string }>(); // the Match quiz hands over all three

  const [city, setCity] = useState(params.city ?? '');
  const [cityCoords, setCityCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [cityPickerOpen, setCityPickerOpen] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<BuddyCategory | null>(null);
  const [desiredDate, setDesiredDate] = useState('');
  const [desiredTime, setDesiredTime] = useState('');
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [showTimePicker, setShowTimePicker] = useState(false);
  const [budget, setBudget] = useState(() => budgetFor(params.budget));
  const [notes, setNotes] = useState(params.notes ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [queuePosition, setQueuePosition] = useState<number | null>(null);

  const canSubmit = city.trim().length > 0 && !submitting;

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    const res = await joinWaitlist(city.trim(), selectedCategory ?? undefined, cityCoords ?? undefined, {
      desiredDate: desiredDate || undefined,
      desiredTime: desiredTime || undefined,
      budgetUsd: BUDGETS[budget],
      notes: notes.trim() || undefined,
    });
    setSubmitting(false);
    if (!res.ok) {
      Alert.alert(...changeNotice(res, 'There was a problem', undefined, REPEAT_IS_SAFE));
      return;
    }
    // The API doesn't return a queue position — never invent one. The
    // confirmation screen simply omits the position card when null.
    setQueuePosition(null);
    setConfirmed(true);
  };

  if (confirmed) {
    const kind = selectedCategory ? CATEGORIES.find(c => c.key === selectedCategory)?.label : null;
    return (
      <DoneScene city={city} mark="You're on the list" headline="We'll find you a Buddy" action="Back to Rent a Buddy"
        onAction={() => router.push('/(rent-a-buddy)/' as any)} onBack={() => router.push('/(rent-a-buddy)/' as any)}>
        <DoneWords strong>You're in the queue for {city}{kind ? ` (${kind})` : ''}.</DoneWords>

        {queuePosition != null && (
          <View style={styles.position}>
            <Text style={styles.positionLabel}>Your position</Text>
            <Text style={styles.positionNumber}>#{queuePosition}</Text>
            <Text style={styles.positionLabel}>in the {city} waitlist</Text>
          </View>
        )}

        <DoneWords>
          We'll send you a push notification as soon as a Buddy is available for your criteria. You can leave the waitlist under My bookings.
        </DoneWords>
      </DoneScene>
    );
  }

  return (
    <FormPage
      header={<BuddyPageHeader inColumn title="Join Waitlist" onBack={() => router.canGoBack() ? router.back() : router.push('/(rent-a-buddy)/' as any)} />}
      foot={<FootButton label={submitting ? 'Joining…' : 'Notify me when a Buddy is matched'} busy={submitting} ready={canSubmit} onPress={handleSubmit} />}
    >
      <View style={styles.start}>
        <CityField city={city} empty="Which city are you visiting?" onPress={() => setCityPickerOpen(true)} />
        <Text accessibilityRole="header" style={styles.startTitle}>No Buddies available yet</Text>
        <Words>Join the waitlist and we'll notify you the moment a Buddy matches your criteria in this city.</Words>
      </View>

      <GlobalPlacePicker
        visible={cityPickerOpen}
        onClose={() => setCityPickerOpen(false)}
        onSelect={(place: Place) => {
          setCity(place.city ?? place.name);
          setCityCoords(place.lat != null && place.lng != null ? { lat: place.lat, lng: place.lng } : null);
        }}
        mode="city"
        title="Which city are you visiting?"
        usedFor="buddy_waitlist"
      />

      <Question title="Type of Buddy (optional)">
        <Choices options={CATEGORIES} chosen={selectedCategory} onPick={(key) => setSelectedCategory(c => c === key ? null : key)} />
      </Question>

      <Question title="Desired date & time (optional)">
        <View style={styles.when}>
          <PickField icon={Calendar} style={styles.date} empty="Select date" onPress={() => setShowDatePicker(true)}
            value={desiredDate ? (() => { const d = fromISODate(desiredDate); return d ? formatDisplayDate(d) : desiredDate; })() : null} />
          <PickField icon={Clock} style={styles.time} empty="Time" onPress={() => setShowTimePicker(true)}
            value={desiredTime ? (() => { const d = fromHHmm(desiredTime); return d ? formatDisplayTime(d) : desiredTime; })() : null} />
        </View>
        <GlobalCalendarPicker
          visible={showDatePicker}
          mode="single"
          value={desiredDate || null}
          title="Desired date"
          onConfirm={(v) => { setDesiredDate(v ?? ''); setShowDatePicker(false); }}
          onCancel={() => setShowDatePicker(false)}
        />
        <GlobalTimePicker
          visible={showTimePicker}
          value={desiredTime || null}
          title="Desired time"
          allowClear
          onChange={(v) => setDesiredTime(v ?? '')}
          onClose={() => setShowTimePicker(false)}
        />
      </Question>

      <Question title="Budget (optional)">
        <Choices options={Object.keys(BUDGETS).map((b) => ({ key: b, label: b }))} chosen={budget} onPick={(b) => setBudget(bv => bv === b ? '' : b)} />
      </Question>

      <Question title="Additional notes (optional)">
        <TextField style={styles.many} value={notes} onChangeText={setNotes} multiline numberOfLines={3} textAlignVertical="top"
          placeholder="Any specific needs or details for your Buddy search…" accessibilityLabel="Additional notes (optional)" />
      </Question>
    </FormPage>
  );
}

const styles = StyleSheet.create({
  start: { gap: 10 },
  startTitle: { ...voice.section, color: brand.ink, marginTop: 12 },
  when: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  date: { flexGrow: 3, flexBasis: 170 },
  time: { flexGrow: 2, flexBasis: 130 },
  many: { minHeight: 112 },
  position: { borderRadius: corner.tile, padding: 20, backgroundColor: brand.ink },
  positionLabel: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: brand.onInk },
  positionNumber: { ...displayText(56), color: brand.paper, fontVariant: ['tabular-nums'] },
});

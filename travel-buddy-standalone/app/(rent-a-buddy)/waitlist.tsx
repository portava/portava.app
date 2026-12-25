import React, { useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, TextInput, Alert,
} from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { router, useLocalSearchParams } from 'expo-router';
import { Bell, MapPin, CheckCircle, Calendar, Clock } from 'lucide-react-native'; import { ArrowLeft } from '../../src/components/icons/directional';
import { GlobalPlacePicker } from '../../src/components/selectors/GlobalPlacePicker';
import type { Place } from '../../src/lib/location/placeTypes';
import { GlobalCalendarPicker } from '../../src/components/selectors/GlobalCalendarPicker';
import { GlobalTimePicker } from '../../src/components/selectors/GlobalTimePicker';
import { formatDisplayDate, fromISODate, fromHHmm, formatDisplayTime } from '../../src/lib/dateTime/formatters';
import { color, space, radius, type as t, shadow, layout } from '../../src/theme/tokens';
import { Stamp } from '../../src/components/ui';
import { joinWaitlist, type BuddyCategory } from '../../src/services/rentABuddy';
import { changeNotice, REPEAT_IS_SAFE } from '../../src/services/rentABuddyBookingErrors';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { formatUsd, tr } from '../../src/i18n/index.ts';

const CATEGORIES: { key: BuddyCategory; label: string }[] = [
  { key: 'city', label: tr('buddyBooking.cityExplorer') },
  { key: 'nightlife', label: tr('buddyBooking.nightlifeGuide') },
  { key: 'language', label: tr('buddyBooking.languageBridge') },
  { key: 'shopping', label: tr('buddyBooking.shoppingHelper') },
  { key: 'arrival', label: tr('buddyBooking.airportArrival') },
  { key: 'content', label: tr('buddyBooking.contentCreator') },
  { key: 'adventure', label: tr('buddyBooking.groupAdventures') },
  { key: 'other', label: tr('buddyBooking.custom') },
];

/** The most a person wants to pay an hour, in dollars; "Flexible" names none. */
const BUDGETS: BudgetChoice[] = [budgetChoice(0, 20), budgetChoice(20, 40), budgetChoice(40, 70), { label: tr('buddyBooking.flexible') }];

/** The choice that covers this price, or none. */
const budgetFor = (max: string | undefined): BudgetChoice | null =>
  Number(max) > 0 ? BUDGETS.find(({ mostUsd = Infinity }) => mostUsd >= Number(max)) ?? null : null;

export default function RentABuddyWaitlist() {
  const insets = useSafeAreaInsets();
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
      budgetUsd: budget?.mostUsd,
      notes: notes.trim() || undefined,
    });
    setSubmitting(false);
    if (!res.ok) {
      Alert.alert(...changeNotice(res, tr('common.error'), undefined, REPEAT_IS_SAFE));
      return;
    }
    // The API doesn't return a queue position — never invent one. The
    // confirmation screen simply omits the position card when null.
    setQueuePosition(null);
    setConfirmed(true);
  };

  if (confirmed) {
    return (
      <View style={[styles.page, styles.confirmedPage]}>
        <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} style={styles.backBtn} onPress={() => router.push('/(rent-a-buddy)/' as any)}>
            <ArrowLeft size={20} color={color.ink} />
          </Pressable>
          <Text style={styles.headerTitle}>{tr('buddyBooking.waitlist')}</Text>
        </View>

        <View style={styles.confirmedBody}>
          <View style={styles.confirmedIcon}>
            <CheckCircle size={48} color={color.success} />
          </View>
          <Stamp label={tr('buddyBooking.youreOnTheList')} tone="signal" rotate={-2} style={{ marginBottom: space.md }} />
          <Text style={styles.confirmedTitle}>{tr('buddyBooking.wellFindBuddy')}</Text>
          <Text style={styles.confirmedSub}>
            {selectedCategory ? tr('buddyBooking.youreQueueFor', { city, category: CATEGORIES.find(c => c.key === selectedCategory)?.label ?? '' })
              : tr('buddyBooking.youreQueue', { city })}
          </Text>

          {queuePosition != null && (
            <View style={styles.positionCard}>
              <Text style={styles.positionLabel}>{tr('buddyBooking.yourPosition')}</Text>
              <Text style={styles.positionNumber}>#{queuePosition}</Text>
              <Text style={styles.positionSub}>{tr('buddyBooking.inTheWaitlist', { city })}</Text>
            </View>
          )}

          <Text style={styles.notifyText}>
            {tr('buddyBooking.wellSendPushNotificationSoonVerified')}
          </Text>

          <Pressable
            style={styles.backHomeBtn}
            onPress={() => router.push('/(rent-a-buddy)/' as any)}
          >
            <Text style={styles.backHomeBtnText}>{tr('buddyBooking.backRentBuddy')}</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.page}>
      <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} style={styles.backBtn} onPress={() => router.canGoBack() ? router.back() : router.push('/(rent-a-buddy)/' as any)}>
          <ArrowLeft size={20} color={color.ink} />
        </Pressable>
        <Text style={styles.headerTitle}>{tr('buddyBooking.joinWaitlist')}</Text>
      </View>

      <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={styles.intro}>
          <Bell size={24} color={color.signal} />
          <Text style={styles.introTitle}>{tr('buddyBooking.noBuddiesAvailableYet')}</Text>
          <Text style={styles.introSub}>
            {tr('buddyBooking.joinWaitlistWellNotifyMomentVerified')}
          </Text>
        </View>

        {/* City */}
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>{tr('buddyBooking.city')}</Text>
          <View style={styles.inputRow}>
            <MapPin size={14} color={color.mute} />
            <Pressable accessibilityRole="button" style={{ flex: 1 }} onPress={() => setCityPickerOpen(true)}>
              <Text style={[styles.input, { flex: 0 }, !city && { color: color.mute }]} numberOfLines={1}>
                {city || tr('buddyBooking.whichCityVisiting')}
              </Text>
            </Pressable>
          </View>
        </View>

        <GlobalPlacePicker
          visible={cityPickerOpen}
          onClose={() => setCityPickerOpen(false)}
          onSelect={(place: Place) => {
            setCity(place.city ?? place.name);
            setCityCoords(place.lat != null && place.lng != null ? { lat: place.lat, lng: place.lng } : null);
          }}
          mode="city"
          title={tr('buddyBooking.whichCityVisiting')}
          usedFor="buddy_waitlist"
        />

        {/* Category */}
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>{tr('buddyBooking.typeOfBuddyOptional')}</Text>
          <View style={styles.catGrid}>
            {CATEGORIES.map(cat => (
              <Pressable
                key={cat.key}
                style={[styles.catChip, selectedCategory === cat.key && styles.catChipActive]}
                onPress={() => setSelectedCategory(c => c === cat.key ? null : cat.key)}
              >
                <Text style={[styles.catChipText, selectedCategory === cat.key && styles.catChipTextActive]}>
                  {cat.label}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>

        {/* Desired date & time */}
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>{tr('buddyBooking.desiredDateTimeOptional')}</Text>
          <View style={styles.dateTimeRow}>
            <Pressable style={[styles.inputRow, styles.dateInput]} onPress={() => setShowDatePicker(true)}>
              <Calendar size={14} color={desiredDate ? color.ink : color.mute} />
              <Text style={[styles.input, !desiredDate && { color: color.mute }]} numberOfLines={1}>
                {desiredDate
                  ? (() => { const d = fromISODate(desiredDate); return d ? formatDisplayDate(d) : desiredDate; })()
                  : tr('buddyBooking.selectDate')}
              </Text>
            </Pressable>
            <Pressable style={[styles.inputRow, styles.timeInput]} onPress={() => setShowTimePicker(true)}>
              <Clock size={14} color={desiredTime ? color.ink : color.mute} />
              <Text style={[styles.input, !desiredTime && { color: color.mute }]} numberOfLines={1}>
                {desiredTime
                  ? (() => { const d = fromHHmm(desiredTime); return d ? formatDisplayTime(d) : desiredTime; })()
                  : tr('buddyBooking.time2')}
              </Text>
            </Pressable>
          </View>
          <GlobalCalendarPicker
            visible={showDatePicker}
            mode="single"
            value={desiredDate || null}
            title={tr('buddyBooking.desiredDate')}
            onConfirm={(v) => { setDesiredDate(v ?? ''); setShowDatePicker(false); }}
            onCancel={() => setShowDatePicker(false)}
          />
          <GlobalTimePicker
            visible={showTimePicker}
            value={desiredTime || null}
            title={tr('buddyBooking.desiredTime')}
            allowClear
            onChange={(v) => setDesiredTime(v ?? '')}
            onClose={() => setShowTimePicker(false)}
          />
        </View>

        {/* Budget */}
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>{tr('buddyBooking.budgetOptional')}</Text>
          <View style={styles.budgetRow}>
            {BUDGETS.map(b => (
              <Pressable
                key={b.label}
                style={[styles.catChip, budget === b && styles.catChipActive]}
                onPress={() => setBudget(bv => bv === b ? null : b)}
              >
                <Text style={[styles.catChipText, budget === b && styles.catChipTextActive]}>{b.label}</Text>
              </Pressable>
            ))}
          </View>
        </View>

        {/* Notes */}
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>{tr('buddyBooking.additionalNotesOptional')}</Text>
          <TextInput
            style={styles.textArea}
            value={notes}
            onChangeText={setNotes}
            placeholder={tr('buddyBooking.anySpecificNeedsDetailsBuddySearch')}
            placeholderTextColor={color.mute}
            multiline
            numberOfLines={3}
          />
        </View>

        <View style={{ height: 120 + insets.bottom }} />
      </FormScrollView>

      {/* Submit */}
      <View style={[styles.stickyBottom, { paddingBottom: insets.bottom + space.md }]}>
        <Bell size={16} color={color.mute} />
        <Pressable
          style={({ pressed }) => [
            styles.submitBtn,
            !canSubmit && styles.submitBtnDisabled,
            pressed && canSubmit && { opacity: layout.pressedOpacity },
          ]}
          onPress={handleSubmit}
          disabled={!canSubmit}
        >
          <Text style={[styles.submitBtnText, !canSubmit && { color: color.mute }]}>
            {submitting ? tr('buddyBooking.joining') : tr('buddyBooking.notifyMeWhenBuddyMatched')}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.paper },
  confirmedPage: {},
  header: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingHorizontal: space.lg, paddingBottom: space.md,
    backgroundColor: color.paper, borderBottomWidth: 1, borderBottomColor: color.haze,
  },
  backBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { ...t.heading, color: color.ink, flexShrink: 1 },
  scroll: { padding: space.lg },
  intro: {
    alignItems: 'center', gap: space.sm, paddingVertical: space.xl,
    borderBottomWidth: 1, borderBottomColor: color.haze, marginBottom: space.lg,
  },
  introTitle: { ...t.title, color: color.ink, textAlign: 'center' },
  introSub: { ...t.body, color: color.mute, textAlign: 'center', lineHeight: 22 },
  field: { marginBottom: space.lg },
  fieldLabel: { ...t.small, fontWeight: '700', color: color.mute, marginBottom: space.sm, letterSpacing: 0.3, textTransform: 'uppercase' },
  inputRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, height: 48, paddingHorizontal: space.md,
  },
  input: { ...t.body, color: color.ink, flex: 1, minWidth: 0 },
  catGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  catChip: {
    paddingHorizontal: space.md, paddingVertical: space.sm,
    borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze,
    backgroundColor: color.paperRaised,
  },
  catChipActive: { backgroundColor: color.signal, borderColor: color.signal },
  catChipText: { ...t.small, fontWeight: '600', color: color.ink },
  catChipTextActive: { color: color.onInk },
  budgetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  dateTimeRow: { flexDirection: 'row', gap: space.sm },
  dateInput: { flex: 2 },
  timeInput: { flex: 1, minWidth: 0 },
  textArea: {
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze,
    padding: space.md, ...t.body, color: color.ink,
    height: 90, textAlignVertical: 'top',
  },
  stickyBottom: {
    position: 'absolute', bottom: 0, left: 0, right: 0,
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: color.paperRaised, borderTopWidth: 1, borderTopColor: color.haze,
    paddingHorizontal: space.lg, paddingTop: space.md,
    ...shadow.float,
  },
  submitBtn: { flex: 1, paddingHorizontal: space.xs, backgroundColor: color.signal, borderRadius: radius.md, paddingVertical: space.md, alignItems: 'center' },
  submitBtnDisabled: { backgroundColor: color.haze },
  submitBtnText: { ...t.bodyStrong, textAlign: 'center', color: color.onInk },
  confirmedBody: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl, gap: space.md },
  confirmedIcon: { marginBottom: space.md },
  confirmedTitle: { ...t.title, color: color.ink, textAlign: 'center' },
  confirmedSub: { ...t.body, color: color.mute, textAlign: 'center', lineHeight: 22 },
  positionCard: {
    backgroundColor: color.ink, borderRadius: radius.lg, padding: space.xl,
    alignItems: 'center', width: '100%', ...shadow.float,
  },
  positionLabel: { fontFamily: 'Courier', fontSize: 10, fontWeight: '700', color: color.onInkMute, letterSpacing: 2 },
  positionNumber: { fontSize: 56, fontWeight: '800', color: color.onInk, fontFamily: 'Courier', letterSpacing: -2 },
  positionSub: { ...t.small, color: color.onInkMute },
  notifyText: { ...t.body, color: color.mute, textAlign: 'center', lineHeight: 22 },
  backHomeBtn: { backgroundColor: color.ink, borderRadius: radius.md, paddingHorizontal: space.xl, paddingVertical: space.md, marginTop: space.sm },
  backHomeBtnText: { ...t.bodyStrong, color: color.onInk },
});

interface BudgetChoice {
  label: string;
  /** What the server gets: the most the person would pay for an hour. */
  mostUsd?: number;
}
function budgetChoice(from: number, to: number): BudgetChoice {
  const most = formatUsd(to);
  return { label: from ? tr('buddyBooking.fromToPerHour', { from: formatUsd(from), to: most }) : tr('buddyBooking.underPerHour', { money: most }), mostUsd: to };
}

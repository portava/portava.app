import React, { useState, useRef } from 'react';
import {
  View, Text, ScrollView, TextInput, StyleSheet, Pressable, Alert, ActivityIndicator,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { FrontStatusBar } from '../../../src/components/ui/FrontStatusBar.tsx';
import { Plus, X } from 'lucide-react-native'; import { ArrowLeft, Send } from '../../../src/components/icons/directional';
import { TravelButton, TravelCard, TravelChip } from '../../../src/components/primitives';
import { KeyboardSafeView } from '../../../src/components/ui/KeyboardSafeView';
import { DatePickerField } from '../../../src/components/DatePickerField';
import { DatePickerField as TimePickerField } from '../../../src/components/DateTimePickerField';
import { color, space, radius, type as t } from '../../../src/theme/tokens';
import * as rentABuddy from '../../../src/services/rentABuddy';
import type { BuddyCategory } from '../../../src/services/rentABuddy';
import { bookingErrorCopy, noReply } from '../../../src/services/rentABuddyBookingErrors';
import { SentCheckNotice, useSentCheck } from '../../../src/components/rentabuddy/SentCheck'; import { codeText, parseTypedNumber, tr } from '../../../src/i18n/index.ts'; import { fromHHmm } from '../../../src/lib/dateTime/formatters';

const CATEGORIES: { value: BuddyCategory; label: string }[] = [
  { value: 'arrival', label: tr('buddyHost.arrivalSupport') },
  { value: 'city', label: tr('buddyHost.cityTour') },
  { value: 'nightlife', label: tr('buddyHost.nightlife') },
  { value: 'food', label: tr('buddyHost.foodMarkets') },
  { value: 'content', label: tr('buddyHost.contentPhoto') },
  { value: 'nature', label: tr('buddyHost.natureAdventure') },
  { value: 'culture', label: tr('buddyHost.cultureArts') },
  { value: 'shopping', label: tr('buddyHost.shopping') },
];

const INCLUDED_PRESETS = [
  'Airport pickup', 'City orientation', 'SIM card help', 'Local food stops', // i18n-ignore: stored in English, codeText() shows them
  'Temple visit', 'Night market', 'Street art walk', 'Translation support', // i18n-ignore: the same
  'Photo spots', 'Local transport navigation', // i18n-ignore: the same
];

function FieldLabel({ label, optional }: { label: string; optional?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: space.xs }}>
      <Text style={fl.label}>{label}</Text>
      {optional && <Text style={fl.opt}>{tr('buddyHost.optional')}</Text>}
    </View>
  );
}

export default function BuddyOffer() {
  const insets = useSafeAreaInsets();
  const { requestId } = useLocalSearchParams<{ requestId?: string }>();
  const [category, setCategory] = useState<BuddyCategory | null>(null);
  const [price, setPrice] = useState(''), usd = Math.max(0, parseTypedNumber(price, 2) ?? 0);
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [location, setLocation] = useState('');
  const [message, setMessage] = useState('');
  const [included, setIncluded] = useState<string[]>([]);
  const [customIncluded, setCustomIncluded] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const sendLockRef = useRef(false);
  const check = useSentCheck(JSON.stringify([price, date, time, location, message, included]));

  function toggleIncluded(item: string) {
    setIncluded((prev) => prev.includes(item) ? prev.filter((i) => i !== item) : [...prev, item]);
  }

  function addCustom() {
    const v = customIncluded.trim();
    if (v && !included.includes(v)) {
      setIncluded((prev) => [...prev, v]);
    }
    setCustomIncluded('');
  }

  function validate(): boolean {
    const errs: Record<string, string> = {};
    if (!category) errs.category = tr('buddyHost.selectACategory');
    if (!usd) {
      errs.price = tr('buddyHost.enterAValidPrice');
    }
    if (!date.trim()) errs.date = tr('buddyHost.enterAProposedDate');
    setErrors(errs);
    return Object.keys(errs).length === 0;
  }

  function canSend() {
    return category != null && !!usd && date.trim().length > 0;
  }

  async function handleSend() {
    if (!validate() || !category || !usd) return;
    if (!requestId) {
      Alert.alert(
        tr('buddyHost.noRequestSelected'),
        tr('buddyHost.offersSentResponseTravellerRequestOpen'),
      );
      return;
    }
    if (sendLockRef.current || check.locked) return;
    sendLockRef.current = true;
    setSending(true); check.clear();
    try {
      const offer = {
        priceUsd: usd,
        proposedDate: date.trim(),
        proposedTime: time.trim() || undefined,
        meetupLocation: location.trim() || undefined,
        includedServices: included,
        message: message.trim() || undefined,
      }, at = Date.now();
      const res = await rentABuddy.createBuddyOffer(requestId, offer);
      if (res.ok) {
        setSent(true);
      } else if (noReply(res)) {
        await check.look(() => rentABuddy.findSentOffer(requestId, rentABuddy.buddyOfferBody(offer), at)); // a second one would be a second offer
      } else {
        Alert.alert(tr('buddyHost.couldNotSendOffer'), bookingErrorCopy(res.error, tr('common.pleaseTryAgain')));
      }
    } finally {
      sendLockRef.current = false;
      setSending(false);
    }
  }

  if (sent) {
    return (
      <View style={[done.wrap, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <Text style={done.emoji}>📨</Text>
        <Text style={done.title}>{tr('buddyHost.offerSent2')}</Text>
        <Text style={done.sub}>
          {tr('buddyHost.theTravellerHasBeenNotifiedOfferYoull')
}
        </Text>
        <TravelButton label={tr('buddyHost.backToDashboard')} onPress={() => router.back()} variant="primary" full />
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      <View style={[s.header, { paddingTop: insets.top + space.md }]}><FrontStatusBar style="light" />
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.back()} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
          <ArrowLeft size={20} color={color.onInk} />
        </Pressable>
        <Text style={s.headerTitle}>{tr('buddyHost.createOffer')}</Text>
      </View>

      <KeyboardSafeView
        contentContainerStyle={{ padding: space.lg, paddingBottom: insets.bottom + 120 }}
      >
        <Text style={s.intro}>
          {tr('buddyHost.sendCustomOfferResponseTravellerEnquiry')
}
        </Text>

        {/* Category */}
        <FieldLabel label={tr('buddyHost.category')} />
        {errors.category ? <Text style={s.err}>{errors.category}</Text> : null}
        <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: space.lg }}>
          <View style={{ flexDirection: 'row', gap: space.sm }}>
            {CATEGORIES.map((c) => (
              <TravelChip
                key={c.value}
                label={c.label}
                active={category === c.value}
                onPress={() => {
                  setCategory(c.value);
                  setErrors((e) => ({ ...e, category: '' }));
                }}
              />
            ))}
          </View>
        </ScrollView>

        {/* Price */}
        <FieldLabel label={tr('buddyHost.proposedPriceUsd')} />
        {errors.price ? <Text style={s.err}>{errors.price}</Text> : null}
        <TextInput
          style={[fi.input, { marginBottom: space.lg }, errors.price ? fi.inputError : undefined]}
          value={price}
          onChangeText={(v) => { setPrice(v); setErrors((e) => ({ ...e, price: '' })); }}
          placeholder={tr('buddyHost.forExample', { value: 75 })}
          placeholderTextColor={color.mute}
          keyboardType="numeric"
        />

        {/* Date + time */}
        <View style={{ flexDirection: 'row', gap: space.sm, marginBottom: space.lg }}>
          <View style={{ flex: 1 }}>
            <FieldLabel label={tr('buddyHost.proposedDate')} />
            {errors.date ? <Text style={s.err}>{errors.date}</Text> : null}
            <DatePickerField
              value={date}
              onChange={(v) => { setDate(v); setErrors((e) => ({ ...e, date: '' })); }}
              placeholder={tr('buddyHost.selectDate')}
              style={errors.date ? fi.inputError : undefined}
            />
          </View>
          <View style={{ flex: 1 }}>
            <FieldLabel label={tr('buddyHost.startTime')} optional />
            <TimePickerField
              mode="time"
              value={fromHHmm(time.slice(0, 5))}
              onChange={(d) => setTime(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`)}
              onClear={() => setTime('')}
              placeholder={tr('buddyHost.selectTime')}
            />
          </View>
        </View>

        {/* Meetup location */}
        <FieldLabel label={tr('buddyHost.meetupLocation')} optional />
        <TextInput
          style={[fi.input, { marginBottom: space.lg }]}
          value={location}
          onChangeText={setLocation}
          placeholder={tr('buddyHost.eGSuvarnabhumiAirportArrivalsGate3')}
          placeholderTextColor={color.mute}
        />

        {/* Included services */}
        <FieldLabel label={tr('buddyHost.whatsIncluded')} optional />
        <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: space.sm }}>
          <View style={{ flexDirection: 'row', gap: space.sm }}>
            {INCLUDED_PRESETS.map((item) => (
              <TravelChip
                key={item}
                label={codeText(item)}
                active={included.includes(item)}
                onPress={() => toggleIncluded(item)}
              />
            ))}
          </View>
        </ScrollView>
        <View style={custom.row}>
          <TextInput
            style={[fi.input, { flex: 1 }]}
            value={customIncluded}
            onChangeText={setCustomIncluded}
            placeholder={tr('buddyHost.addCustomItem')}
            placeholderTextColor={color.mute}
            onSubmitEditing={addCustom}
          />
          <Pressable accessibilityRole="button" accessibilityLabel={tr('common.add')} style={custom.addBtn} onPress={addCustom}>
            <Plus size={16} color={color.onInk} />
          </Pressable>
        </View>
        {included.length > 0 && (
          <View style={custom.chips}>
            {included.map((i) => (
              <View key={i} style={custom.chip}>
                <Text style={custom.chipText}>{codeText(i)}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel={tr('circle.remove', { name: codeText(i) })}
                  onPress={() => setIncluded((prev) => prev.filter((x) => x !== i))}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                >
                  <X size={12} color={color.mute} />
                </Pressable>
              </View>
            ))}
          </View>
        )}

        {/* Message */}
        <FieldLabel label={tr('buddyHost.messageToTraveller')} optional />
        <TextInput
          style={[fi.input, fi.multiline, { marginBottom: space.lg }]}
          value={message}
          onChangeText={setMessage}
          placeholder={tr('buddyHost.addPersonalNoteAboutOffer')}
          placeholderTextColor={color.mute}
          multiline
        />

        <TravelCard style={{ padding: space.md, marginBottom: space.lg }}>
          <Text style={s.disclaimerTitle}>{tr('buddyHost.estimatedOnly2')}</Text>
          <Text style={s.disclaimerBody}>
            {tr('buddyHost.allPricesEstimatesPayoutsNotYetConnected')
}
          </Text>
        </TravelCard>
      </KeyboardSafeView>

      <View style={[s.footer, { paddingBottom: insets.bottom + space.md }]}>
        <SentCheckNotice check={check} what="offer" onOpen={(_, sure) => router[sure ? 'replace' : 'push']('/(rent-a-buddy)/buddy-dashboard/my-offers' as any)} />
        <TravelButton
          label={sending ? tr('common.sending') : tr('buddyHost.sendOffer2')}
          onPress={check.locked ? undefined : () => { void handleSend(); }}
          variant={canSend() && !check.locked ? 'primary' : 'ghost'}
          full
          icon={sending
            ? <ActivityIndicator size="small" color={color.onInk} />
            : <Send size={14} color={canSend() ? color.onInk : color.mute} />}
        />
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  header: {
    backgroundColor: color.ink, flexDirection: 'row',
    alignItems: 'center', gap: space.md,
    paddingHorizontal: space.lg, paddingBottom: space.lg,
  },
  headerTitle: { ...t.heading, color: color.onInk, flex: 1 },
  intro: { ...t.body, color: color.mute, marginBottom: space.xl, lineHeight: 22 },
  footer: {
    paddingHorizontal: space.lg, paddingTop: space.md,
    borderTopWidth: 1, borderTopColor: color.haze,
    backgroundColor: color.paper,
  },
  disclaimerTitle: { ...t.bodyStrong, color: color.ink, marginBottom: 4 },
  disclaimerBody: { ...t.small, color: color.mute, lineHeight: 17 },
  err: { ...t.small, color: color.signal, marginBottom: space.xs },
});

const fi = StyleSheet.create({
  input: {
    borderWidth: 1.5, borderColor: color.haze, borderRadius: radius.md,
    paddingHorizontal: space.md, paddingVertical: space.md,
    ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink, backgroundColor: color.paperRaised,
  },
  inputError: { borderColor: color.signal },
  multiline: { height: 100, textAlignVertical: 'top' },
});

const fl = StyleSheet.create({
  label: { ...t.bodyStrong, color: color.ink, fontSize: 13 },
  opt: { ...t.small, color: color.mute },
});

const custom = StyleSheet.create({
  row: { flexDirection: 'row', gap: space.sm, marginBottom: space.sm },
  addBtn: {
    width: 48, borderRadius: radius.md, backgroundColor: color.signal,
    alignItems: 'center', justifyContent: 'center',
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginBottom: space.lg },
  chip: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: space.md, paddingVertical: space.xs,
    backgroundColor: color.paperRaised, borderRadius: radius.pill,
    borderWidth: 1, borderColor: color.haze,
  },
  chipText: { ...t.small, color: color.ink, fontWeight: '600' },
});

const done = StyleSheet.create({
  wrap: {
    flex: 1, backgroundColor: color.paper,
    alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: space.xl, gap: space.lg,
  },
  emoji: { fontSize: 48 },
  title: { ...t.heading, color: color.ink, textAlign: 'center' },
  sub: { ...t.body, color: color.mute, textAlign: 'center', lineHeight: 22 },
});

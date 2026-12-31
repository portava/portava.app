import React, { useState, useRef } from 'react';
import { View, StyleSheet, Alert } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { AlertCircle, Plus, X } from 'lucide-react-native';
import { DatePickerField } from '../../../src/components/DatePickerField';
import { DatePickerField as TimePickerField } from '../../../src/components/DateTimePickerField';
import { brand } from '../../../src/theme/brand.ts';
import { SettingsButton, TextField } from '../../../src/components/settings/SettingsUI.tsx';
import { Choices, DoneScene, DoneWords, FootButton, FormPage } from '../../../src/components/rentabuddy/BookingForm.tsx';
import { DANGER, Words } from '../../../src/components/rentabuddy/BookingKit.tsx';
import { BuddyPageHeader } from '../../../src/components/rentabuddy/BuddyPageHeader';
import { Ask, AskLabel } from '../../../src/components/buddyWork/WorkForm.tsx';
import { Slab } from '../../../src/components/buddyWork/WorkKit.tsx';
import * as rentABuddy from '../../../src/services/rentABuddy';
import type { BuddyCategory } from '../../../src/services/rentABuddy';
import { bookingErrorCopy, noReply } from '../../../src/services/rentABuddyBookingErrors'; import { typedNumber } from '../../../src/lib/typedNumber.ts';
import { SentCheckNotice, useSentCheck } from '../../../src/components/rentabuddy/SentCheck';

const CATEGORIES: { value: BuddyCategory; label: string }[] = [
  { value: 'arrival', label: 'Arrival Support' },
  { value: 'city', label: 'City Tour' },
  { value: 'nightlife', label: 'Nightlife' },
  { value: 'food', label: 'Food & Markets' },
  { value: 'content', label: 'Content & Photo' },
  { value: 'nature', label: 'Nature & Adventure' },
  { value: 'culture', label: 'Culture & Arts' },
  { value: 'shopping', label: 'Shopping' },
];

const INCLUDED_PRESETS = [
  'Airport pickup', 'City orientation', 'SIM card help', 'Local food stops',
  'Temple visit', 'Night market', 'Street art walk', 'Translation support',
  'Photo spots', 'Local transport navigation',
];

/** What is wrong with a field, right below its label. */
const Wrong = ({ text }: { text?: string }) => (text ? <Words as="danger" accessibilityRole="alert">{text}</Words> : null);

export default function BuddyOffer() {
  const { requestId } = useLocalSearchParams<{ requestId?: string }>();
  const [category, setCategory] = useState<BuddyCategory | null>(null);
  const [price, setPrice] = useState(''), usd = typedNumber(price);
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
    if (!category) errs.category = 'Select a category';
    if (!usd) {
      errs.price = 'Enter a valid price';
    }
    if (!date.trim()) errs.date = 'Enter a proposed date';
    setErrors(errs);
    return Object.keys(errs).length === 0;
  }

  async function handleSend() {
    if (!validate() || !category || !usd) return;
    if (!requestId) {
      Alert.alert(
        'No request selected',
        'Offers are sent in response to a traveler request. Open a request from your Requests Inbox first.',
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
        Alert.alert('Could not send offer', bookingErrorCopy(res.error, 'Please try again.'));
      }
    } finally {
      sendLockRef.current = false;
      setSending(false);
    }
  }

  if (sent) {
    return (
      <DoneScene scene="wing" mark="Offer sent" headline="Offer sent!" action="Back to dashboard" onAction={() => returnToPreviousScreen('/(rent-a-buddy)/buddy-dashboard')}>
        <DoneWords>
          The traveler has been notified of your offer.
          You'll see their response in Booking Requests.
        </DoneWords>
      </DoneScene>
    );
  }

  return (
    <FormPage
      header={<BuddyPageHeader inColumn title="Create Offer" onBack={() => returnToPreviousScreen('/(rent-a-buddy)/buddy-dashboard')} />}
      foot={(
        <>
          <SentCheckNotice check={check} what="offer" onOpen={(_, sure) => router[sure ? 'replace' : 'push']('/(rent-a-buddy)/buddy-dashboard/my-offers' as any)} />
          <FootButton label={sending ? 'Sending…' : 'Send offer'} ready={!check.locked && !sending} busy={sending} onPress={() => { void handleSend(); }} />
        </>
      )}
    >
      <Words as="quiet">
        Send a custom offer in response to a traveler enquiry.
        Set your price, date, and what's included.
      </Words>

      {/* Category */}
      <View style={s.field}>
        <AskLabel>Category</AskLabel>
        <Wrong text={errors.category} />
        <Choices options={CATEGORIES.map((c) => ({ key: c.value, label: c.label }))} chosen={category}
          onPick={(c) => {
            setCategory(c);
            setErrors((e) => ({ ...e, category: '' }));
          }} />
      </View>

      {/* Price */}
      <View style={s.field}>
        <AskLabel>Proposed price (USD)</AskLabel>
        <Wrong text={errors.price} />
        <TextField
          style={[s.price, errors.price ? s.wrong : undefined]}
          value={price}
          onChangeText={(v) => { setPrice(v); setErrors((e) => ({ ...e, price: '' })); }}
          placeholder="e.g. 75" accessibilityLabel="Proposed price (USD)"
          keyboardType="numeric"
        />
      </View>

      {/* Date + time */}
      <View style={s.pair}>
        <View style={[s.field, s.half]}>
          <AskLabel>Proposed date</AskLabel>
          <Wrong text={errors.date} />
          <DatePickerField
            value={date}
            onChange={(v) => { setDate(v); setErrors((e) => ({ ...e, date: '' })); }}
            label="Proposed date" placeholder="Select date"
            style={errors.date ? s.wrong : undefined}
          />
        </View>
        <View style={[s.field, s.half]}>
          <AskLabel optional>Start time</AskLabel>
          <TimePickerField
            mode="time"
            value={time ? new Date(`1970-01-01T${time.length === 5 ? time : time.slice(0, 5)}:00`) : null}
            onChange={(d) => setTime(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`)}
            onClear={() => setTime('')}
            label="Start time" placeholder="Select time"
          />
        </View>
      </View>

      <Ask label="Meetup location" optional value={location} onChangeText={setLocation} placeholder="e.g. Suvarnabhumi Airport arrivals, Gate 3" />

      {/* Included services */}
      <View style={s.field}>
        <AskLabel optional>{"What's included"}</AskLabel>
        <Choices options={INCLUDED_PRESETS.map((item) => ({ key: item, label: item }))} chosen={included} onPick={toggleIncluded} />
        <View style={s.custom}>
          <View style={s.customField}>
            <TextField
              value={customIncluded}
              onChangeText={setCustomIncluded}
              placeholder="Add custom item…" accessibilityLabel="Custom item"
              onSubmitEditing={addCustom}
            />
          </View>
          <SettingsButton small tone="ink" icon={Plus} label="Add" onPress={addCustom} />
        </View>
        {included.length > 0 && (
          <View style={s.chosen}>
            {included.map((i) => (
              <SettingsButton key={i} small icon={X} label={i} accessibilityLabel={`Remove ${i}`} onPress={() => setIncluded((prev) => prev.filter((x) => x !== i))} />
            ))}
          </View>
        )}
      </View>

      <Ask label="Message to traveler" optional value={message} onChangeText={setMessage} placeholder="Add a personal note about this offer…" multiline style={s.tall} />

      <Slab title="Estimated only" icon={AlertCircle}>
        <Words>
          All prices are estimates. Payouts are not yet connected.
          This offer is subject to traveler acceptance.
        </Words>
      </Slab>
    </FormPage>
  );
}

const s = StyleSheet.create({
  field: { gap: 9 },
  pair: { flexDirection: 'row', flexWrap: 'wrap', gap: 18 },
  half: { flexGrow: 1, flexBasis: 148 },
  price: { minHeight: 72, fontSize: 30, fontWeight: '900', letterSpacing: -1, color: brand.ink },
  tall: { minHeight: 120, textAlignVertical: 'top' },
  wrong: { borderColor: DANGER, borderWidth: 2 },
  custom: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  customField: { flex: 1 },
  chosen: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});

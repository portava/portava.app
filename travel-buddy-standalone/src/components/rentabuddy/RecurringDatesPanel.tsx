import React, { useState } from 'react';
import { View } from 'react-native';
import { FieldLabel, SettingsButton, TextField } from '../settings/SettingsUI.tsx';
import { OfferRow, Panel, Words } from './BookingKit.tsx';
import { router } from 'expo-router';
import { recurringDates } from '../../lib/rentBuddyRecurrence.ts';
import { appointmentCivilTime, appointmentDay } from '../../lib/rentBuddyAppointmentTime.ts';
import { showClock, zoneWords } from '../../lib/meetupTime.ts';
import type { BuddyBooking } from '../../services/rentABuddy.ts';

export function RecurringDatesPanel({
  anchor,
  choices,
  onSelect,
}: {
  anchor: BuddyBooking;
  choices: BuddyBooking[];
  onSelect: (ids: string[]) => void;
}) {
  const [count, setCount] = useState('3'),
    [step, setStep] = useState('1'),
    [unit, setUnit] = useState<'day' | 'week'>('week');
  const [selected, setSelected] = useState<Record<string, string>>({});
  if (!anchor.startsAt || !anchor.timeZone) return null;
  const zone = anchor.timeZone,
    civil = appointmentCivilTime(Date.parse(anchor.startsAt) / 1000, zone);
  if (!civil) return null;
  const dates = recurringDates(civil.date, unit, Number(count), Number(step));
  const items = dates.slice(1).map((date) => {
    const offers = choices.filter((b) => {
      if (
        !b.startsAt ||
        b.quoteRetired ||
        b.timeZone !== zone ||
        b.category !== anchor.category ||
        b.durationH !== anchor.durationH ||
        !['requested', 'scheduled', 'confirmed'].includes(b.status)
      )
        return false;
      const time = appointmentCivilTime(Date.parse(b.startsAt) / 1000, zone);
      return time?.date === date && time.time === civil.time;
    });
    return {
      date,
      offers,
      picked: offers.find((b) => b.id === selected[date]) ?? (offers.length === 1 ? offers[0] : null),
    };
  });
  return (
    <Panel style={{ marginHorizontal: 0, marginTop: 4 }}>
      <Words as="strong">
        Recurring service · {showClock(civil.time, 'numeric')} ({zoneWords(zone)})
      </Words>
      <SettingsButton tone="paper"
        label={unit === 'week' ? 'Repeat by week' : 'Repeat by day'}
        onPress={() => setUnit(unit === 'week' ? 'day' : 'week')}
      />
      <View style={{ gap: 7 }}>
      <FieldLabel>Repeat every {unit === 'week' ? 'number of weeks' : 'number of days'}</FieldLabel>
      <TextField
        accessibilityLabel="Recurrence interval"
        value={step}
        keyboardType="number-pad"
        onChangeText={setStep}
      />
      </View>
      <View style={{ gap: 7 }}>
      <FieldLabel>Number of dates, including {appointmentDay(civil.date)}</FieldLabel>
      <TextField
        accessibilityLabel="Number of service dates"
        value={count}
        keyboardType="number-pad"
        onChangeText={setCount}
      />
      </View>
      {items.map(({ date, offers, picked }) => (
        <View key={date} style={{ gap: 8 }}>
          <Words as="strong">
            {appointmentDay(date)} · {showClock(civil.time, 'numeric')}
          </Words>
          {offers.map((b) => (
            <OfferRow
              onPanel
              key={b.id}
              chosen={picked?.id === b.id}
              label={
                (picked?.id === b.id ? 'Selected · ' : '') +
                ('Buddy ' + b.buddyId) +
                ' · USD ' +
                ((b.totalMinor ?? Math.round(b.totalUsd * 100)) / 100).toFixed(2)
              }
              onPress={() => setSelected((s) => ({ ...s, [date]: b.id }))}
            />
          ))}
          {offers.length === 0 && (
            <SettingsButton tone="paper"
              label={'Find an exact offer for ' + date}
              onPress={() =>
                router.push({
                  pathname: '/(rent-a-buddy)/checkout',
                  params: {
                    buddyId: anchor.buddyId,
                    exactDate: date,
                    exactTime: civil.time,
                    timezone: zone,
                    exactParty: String(anchor.groupSize),
                    exactDuration: String(anchor.durationH * 3600),
                    exactService: anchor.category,
                    publicPlace: anchor.meetingPlace ?? '',
                    ...(anchor.tripId ? { tripId: anchor.tripId } : {}),
                  },
                })
              }
            />
          )}
        </View>
      ))}
      <SettingsButton tone="ink"
        label="Review these dated offers"
        disabled={!items.length || items.some((x) => !x.picked)}
        onPress={() => onSelect(items.map((x) => x.picked!.id))}
      />
    </Panel>
  );
}

import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { TextBox } from '../ui/TextBox.tsx';
import { router } from 'expo-router';
import { recurringDates } from '../../lib/rentBuddyRecurrence.ts';
import { appointmentCivilTime, appointmentDay } from '../../lib/rentBuddyAppointmentTime.ts';
import { showClock, zoneWords } from '../../lib/meetupTime.ts';
import type { BuddyBooking } from '../../services/rentABuddy.ts';
import { SmallButton } from '../ui/SmallButton.tsx'; import { dotted } from '../../lib/inLine.ts'; import { formatStoredDay, formatWithCode, plainNumber, tr } from '../../i18n/index.ts';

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
  const dates = recurringDates(civil.date, unit, Number(plainNumber(count, 0)), Number(plainNumber(step, 0)));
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
    <View style={{ gap: 8 }}>
      <Text>
        {tr('buddyBooking.recurringServiceIn', { storedClock: showClock(civil.time, 'numeric'), zone: zoneWords(zone) })}
      </Text>
      <SmallButton
        label={unit === 'week' ? tr('buddyBooking.repeatByWeek') : tr('buddyBooking.repeatByDay')}
        onPress={() => setUnit(unit === 'week' ? 'day' : 'week')}
      />
      <Text>{unit === 'week' ? tr('buddyBooking.repeatEveryNumberWeeks') : tr('buddyBooking.repeatEveryNumberDays')}</Text>
      <TextBox
        accessibilityLabel={tr('buddyBooking.recurrenceInterval')}
        value={step}
        keyboardType="number-pad"
        onChangeText={setStep}
      />
      <Text>{tr('buddyBooking.numberOfDatesIncluding', { storedDay: appointmentDay(civil.date) })}</Text>
      <TextBox
        accessibilityLabel={tr('buddyBooking.numberOfServiceDates')}
        value={count}
        keyboardType="number-pad"
        onChangeText={setCount}
      />
      {items.map(({ date, offers, picked }) => (
        <View key={date}>
          <Text>
            {dotted(appointmentDay(date), showClock(civil.time, 'numeric'))}
          </Text>
          {offers.map((b) => (
            <SmallButton
              key={b.id}
              label={
                picked?.id === b.id ? tr('buddyBooking.selectedBuddy', { buddyId: b.buddyId, withCode: formatWithCode(((b.totalMinor ?? Math.round(b.totalUsd * 100)) / 100).toFixed(2), 'USD') }) : tr('buddyBooking.buddy2', { buddyId: b.buddyId, withCode: formatWithCode(((b.totalMinor ?? Math.round(b.totalUsd * 100)) / 100).toFixed(2), 'USD') }


)
              }
              onPress={() => setSelected((s) => ({ ...s, [date]: b.id }))}
            />
          ))}
          {offers.length === 0 && (
            <SmallButton
              label={tr('buddyBooking.findExactOffer', { date: formatStoredDay(date) })}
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
      <SmallButton
        label={tr('buddyBooking.reviewTheseDatedOffers')}
        disabled={!items.length || items.some((x) => !x.picked)}
        onPress={() => onSelect(items.map((x) => x.picked!.id))}
      />
    </View>
  );
}

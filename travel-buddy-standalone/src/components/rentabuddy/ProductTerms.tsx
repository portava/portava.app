import React from 'react';
import { Text, View } from 'react-native';
import { color, space } from '../../theme/tokens.ts';
import { dayTime } from '../../lib/dateTime/dayTime.ts';
import { buddyServiceName } from '../../lib/buddyServices.ts'; import { formatDecimal, formatWithCode, isolate, tr } from '../../i18n/index.ts';

const labels: Record<string, string> = {
  title: tr('buddyBooking.experience'),
  audience: tr('buddyBooking.whoItSuits'),
  market: tr('buddyBooking.market'),
  city: tr('buddyBooking.cityName'),
  service: tr('buddyBooking.service'),
  category: tr('buddyBooking.service'),
  hours: tr('buddyBooking.numberOfHours'),
  feeMinor: tr('buddyBooking.serviceFee'),
  capacity: tr('buddyBooking.capacity'),
  itinerary: tr('buddyBooking.itinerary'),
  meeting: tr('buddyBooking.meetingOptions'),
  includes: tr('buddyBooking.included'),
  excludes: tr('buddyBooking.excluded'),
  addons: tr('buddyBooking.optionalExtras'),
  transport: tr('buddyBooking.transport'),
  accessibility: tr('buddyBooking.accessibility'),
  fallback: tr('buddyBooking.fallback'),
  edition: tr('buddyBooking.edition'),
  content: tr('buddyBooking.purchasedTerms'),
  brief: tr('buddyBooking.sharedBrief'),
  shared: tr('buddyBooking.sharedBrief'),
  plan: tr('buddyBooking.acceptedRoute'),
  returnBy: tr('buddyBooking.firmReturn'),
  return_by: tr('buddyBooking.firmReturn'),
  opens_at: tr('buddyBooking.earliestStart'),
  goal: tr('buddyBooking.goal'),
  budgetMinor: tr('buddyBooking.totalBudget'),
  language: tr('buddyBooking.language'),
  party: tr('buddyBooking.partySize'),
  minutes: tr('buddyBooking.numberOfMinutes'),
  zone: tr('buddyBooking.timeZone'),
  startArea: tr('buddyBooking.startingArea'),
  finishArea: tr('buddyBooking.returnArea'),
  stops: tr('buddyBooking.timedStops'),
  area: tr('buddyBooking.area'),
  expensesMinor: tr('buddyBooking.estimatedExternalExpenses'),
  required: tr('buddyBooking.requiredStop'),
  name: tr('buddyBooking.nameToShare'),
  amount: tr('buddyBooking.amount'),
  label: tr('common.description'),
  priceUsd: tr('buddyBooking.priceInUsd'),
};
const INSTANTS = ['returnBy', 'return_by', 'opens_at'];
function lines(value: unknown, key = '', depth = 0): string[] {
  if (value == null || value === '' || depth > 5) return [];
  if (typeof value === 'number' && !Number.isFinite(value)) return []; // typed, but no number
  if (Array.isArray(value)) return value.flatMap((v) => lines(v, key, depth + 1));
  if (typeof value === 'object')
    return Object.entries(value)
      .filter(([k]) => k in labels)
      .flatMap(([k, v]) => lines(v, k, depth + 1));
  const amount =
    key.endsWith('Minor') && typeof value === 'number'
      ? formatWithCode((value / 100).toFixed(2), 'USD')
      : typeof value === 'boolean'
        ? value
          ? tr('common.yes')
          : tr('common.no')
        : INSTANTS.includes(key) && Number.isFinite(Date.parse(String(value)))
          ? dayTime(String(value))
          : ['service', 'category'].includes(key) ? buddyServiceName(String(value)) : typeof value === 'number' ? formatDecimal(value) : isolate(String(value)); // what somebody wrote
  return [key && labels[key] ? labels[key] + ' · ' + amount : amount];
}
export function ProductTerms({ title, value }: { title: string; value: unknown }) {
  let input = value;
  if (typeof input === 'string') {
    try {
      input = JSON.parse(input);
    } catch {
      return null;
    }
  }
  const rows = lines(input);
  return rows.length ? (
    <View style={{ gap: space.xs, paddingVertical: space.sm }}>
      <Text style={{ fontWeight: '700', color: color.ink }}>{title}</Text>
      {rows.map((v, i) => (
        <Text key={i} style={{ color: color.ink }}>
          {v}
        </Text>
      ))}
    </View>
  ) : null;
}

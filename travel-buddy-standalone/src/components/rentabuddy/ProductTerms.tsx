import React from 'react';
import { Text, View } from 'react-native';
import { color, space } from '../../theme/tokens.ts';
import { dayTime } from '../../lib/dateTime/dayTime.ts';
import { buddyServiceName } from '../../lib/buddyServices.ts';

const labels: Record<string, string> = {
  title: 'Experience',
  audience: 'Who it suits',
  market: 'Market',
  city: 'City',
  service: 'Service',
  category: 'Service',
  hours: 'Hours',
  feeMinor: 'Service fee',
  capacity: 'Capacity',
  itinerary: 'Itinerary',
  meeting: 'Meeting options',
  includes: 'Included',
  excludes: 'Excluded',
  addons: 'Optional extras',
  transport: 'Transport',
  accessibility: 'Accessibility',
  fallback: 'Fallback',
  edition: 'Edition',
  content: 'Purchased terms',
  brief: 'Shared brief',
  shared: 'Shared brief',
  plan: 'Accepted route',
  returnBy: 'Firm return',
  return_by: 'Firm return',
  opens_at: 'Earliest start',
  goal: 'Goal',
  budgetMinor: 'Total budget',
  language: 'Language',
  party: 'Party size',
  minutes: 'Minutes',
  zone: 'Time zone',
  startArea: 'Starting area',
  finishArea: 'Return area',
  stops: 'Timed stops',
  area: 'Area',
  expensesMinor: 'Estimated external expenses',
  required: 'Required stop',
  name: 'Name to share',
  amount: 'Amount',
  label: 'Description',
  priceUsd: 'Price in USD',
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
      ? 'USD ' + (value / 100).toFixed(2)
      : typeof value === 'boolean'
        ? value
          ? 'Yes'
          : 'No'
        : INSTANTS.includes(key) && Number.isFinite(Date.parse(String(value)))
          ? dayTime(String(value))
          : ['service', 'category'].includes(key) ? buddyServiceName(String(value)) : String(value);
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

/**
 * LivePulseRail.machine.ts — pure logic for the Live Pulse rail.
 *
 * No React Native imports. Testable with node:test.
 */
import type { LivePulseItem, LivePulseStatusLabel } from '../services/livePulse.ts'; import { tr } from '../i18n/index.ts';

// ── Filter chip definitions ────────────────────────────────────────────────────

export type RailFilter =
  | 'All'
  | 'Now'
  | 'Starting Soon'
  | 'Tonight'
  | 'My Trip'
  | 'Near Me'
  | 'Requests'
  | 'Buddies';

export const RAIL_FILTERS: RailFilter[] = [
  'All', 'Now', 'Starting Soon', 'Tonight', 'My Trip', 'Near Me', 'Requests', 'Buddies', // i18n-ignore: names the code compares, shown with railFilterLabel()
];

const NOW_LABELS: LivePulseStatusLabel[] = ['Ongoing', 'Ends Soon']; // i18n-ignore: what the server sends, in English in every language

export function filterItems(items: LivePulseItem[], chip: RailFilter): LivePulseItem[] {
  if (chip === 'All') return items;
  // 'Now' includes safe_return (always action-needed) + truly ongoing
  if (chip === 'Now') return items.filter(
    (i) => (NOW_LABELS as string[]).includes(i.status_label) || i.item_type === 'safe_return',
  );
  if (chip === 'Starting Soon') return items.filter((i) => i.status_label === 'Starting Soon');
  if (chip === 'Tonight') return items.filter((i) => i.status_label === 'Tonight');
  // 'My Trip' includes trip items AND active circle items (circles live inside trips)
  if (chip === 'My Trip') return items.filter((i) => i.item_type === 'trip' || i.item_type === 'trip_request' || i.item_type === 'circle');
  if (chip === 'Near Me') return items.filter(
    (i) => i.item_type === 'event' || i.item_type === 'hidden_gem' || i.item_type === 'compass',
  );
  if (chip === 'Requests') return items.filter(
    (i) => i.item_type === 'buddy_request' || i.status_label === 'Action Needed',
  );
  // Buddies chip: pending requests + discoverable available buddies nearby
  if (chip === 'Buddies') return items.filter(
    (i) => i.item_type === 'buddy_request' || i.item_type === 'available_buddy',
  );
  return items;
}

// ── Rail state machine ────────────────────────────────────────────────────────

export type RailState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'empty' }
  | { kind: 'ready'; items: LivePulseItem[] };

export interface RailStateInput {
  loading: boolean;
  error: string | null;
  items: LivePulseItem[];
}

/**
 * Derives the render state for the Live Pulse rail from fetch state.
 * Priority: loading > error > empty > ready.
 */
export function computeRailState(input: RailStateInput): RailState {
  if (input.loading) return { kind: 'loading' };
  if (input.error)   return { kind: 'error', message: input.error };
  if (input.items.length === 0) return { kind: 'empty' };
  return { kind: 'ready', items: input.items };
}

export function buildSummaryText(items: LivePulseItem[]): string {
  const startingSoon = items.filter((i) => i.status_label === 'Starting Soon').length;
  const ongoing      = items.filter((i) => i.status_label === 'Ongoing' || i.status_label === 'Ends Soon').length;
  const tonight      = items.filter((i) => i.status_label === 'Tonight').length;
  const requests     = items.filter((i) => i.status_label === 'Action Needed').length;

  const parts: string[] = [];
  if (requests > 0)     parts.push(tr('posts.actionsNeeded', { count: requests }));
  if (startingSoon > 0) parts.push(tr('posts.startingSoon', { count: startingSoon }));
  if (ongoing > 0)      parts.push(tr('posts.ongoing', { count: ongoing }));
  if (tonight > 0)      parts.push(tr('posts.tonight', { count: tonight }));
  return parts.join(' · ') || tr('posts.yourLivePlans');
}

/** What a filter is called on screen. RAIL_FILTERS holds the names the code compares. */
export function railFilterLabel(chip: RailFilter): string {
  switch (chip) {
    case 'All': return tr('common.all');
    case 'Now': return tr('posts.now');
    case 'Starting Soon': return tr('posts.startingSoonLabel');
    case 'Tonight': return tr('posts.tonightLabel');
    case 'My Trip': return tr('posts.myTrip');
    case 'Near Me': return tr('posts.nearMe');
    case 'Requests': return tr('posts.requests');
    case 'Buddies': return tr('posts.buddies');
  }
}

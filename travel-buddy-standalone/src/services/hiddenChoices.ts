/**
 * "Hide this category" and "Mute #topic" from a card's menu.
 *
 * The server leaves these cards out of the next answer. What is on the screen
 * already goes at once, on every list, so the choice is also kept here for as
 * long as the app runs. The page Compass Preferences shows and undoes it.
 */
import { useSyncExternalStore } from 'react';
import { choiceName, choiceSlug, hideableCategory } from '../lib/compassPreferenceOptions.ts';
import { patchCompassPreferences } from './compass.ts';
import { captureMessagingOwnerRequest } from './messagingOwnerRequest.ts';
import { currentDiscoveryScope, onDiscoveryScopeChange } from './discoveryViewerScope.ts';

export type HiddenKind = 'category' | 'topic';
export interface HiddenNotice { id: number; text: string; undo?: () => void }
interface State { viewer: string | undefined; category: ReadonlySet<string>; topic: ReadonlySet<string>; notice: HiddenNotice | null }

const COLUMN = { category: 'hidden_categories', topic: 'muted_hashtags' } as const;
const nothing = (viewer: string | undefined): State => ({ viewer, category: new Set(), topic: new Set(), notice: null });

let state = nothing(undefined);
let notices = 0;
const listeners = new Set<() => void>();
const set = (next: State) => { state = next; for (const tell of [...listeners]) tell(); };
/** Another account on this phone starts with nothing hidden. */
const mine = () => (state.viewer === currentDiscoveryScope().viewer ? state : nothing(currentDiscoveryScope().viewer));
const change = (kind: HiddenKind, slug: string, hidden: boolean, notice: HiddenNotice | null) => {
  const now = mine(), entries = new Set(now[kind]);
  if (hidden) entries.add(slug); else entries.delete(slug);
  set({ ...now, [kind]: entries, notice });
};

export const hiddenLabel = (kind: HiddenKind, slug: string) => (kind === 'topic' ? `#${slug}` : choiceName(slug));

let queue: Promise<unknown> = Promise.resolve();
/** One after the other: an undo must not overtake what it takes back. */
function save(kind: HiddenKind, slug: string, how: 'add' | 'remove'): Promise<boolean> {
  const owner = captureMessagingOwnerRequest();
  const work = queue.then(async () => Boolean(owner) && (await patchCompassPreferences({ list_changes: { [COLUMN[kind]]: { [how]: [slug] } } }, owner!)).ok).catch(() => false);
  queue = work;
  return work;
}

/** The cards go at once. Resolves to false when it was not saved: they are back then. */
export async function hideChoice(kind: HiddenKind, value: string): Promise<boolean> {
  const slug = choiceSlug(value), viewer = currentDiscoveryScope().viewer, name = hiddenLabel(kind, slug);
  const id = ++notices;
  change(kind, slug, true, { id, text: kind === 'topic' ? `Muted ${name}` : `Hidden: ${name}`, undo: () => { void undoHide(kind, slug); } });
  if (await save(kind, slug, 'add')) return true;
  if (currentDiscoveryScope().viewer === viewer) change(kind, slug, false, { id: ++notices, text: kind === 'topic' ? `Could not mute ${name}. Try again.` : `Could not hide ${name}. Try again.` });
  return false;
}

async function undoHide(kind: HiddenKind, slug: string): Promise<void> {
  const viewer = currentDiscoveryScope().viewer;
  change(kind, slug, false, null);
  if (await save(kind, slug, 'remove') || currentDiscoveryScope().viewer !== viewer) return;
  change(kind, slug, true, { id: ++notices, text: `Could not undo it. You can take ${hiddenLabel(kind, slug)} back in Compass Preferences.` });
}

/** Taken off the page Compass Preferences. */
export function showAgain(kind: HiddenKind, value: string): void {
  if (mine()[kind].has(choiceSlug(value))) change(kind, choiceSlug(value), false, null);
}

export function dismissHiddenNotice(id: number): void {
  if (state.notice?.id === id) set({ ...state, notice: null });
}

export interface HideableCard { category?: string | null; topics?: readonly string[] | null }
/** `feedback` as the server puts it on a suggested item. */
export interface CardFeedback { category: string | null; hashtags: string[] }
export const fromFeedback = (feedback: CardFeedback | null | undefined): HideableCard => ({ category: feedback?.category, topics: feedback?.hashtags });
/** A Compass pick. A person is no category. */
export const fromCompass = (item: { type?: string; category?: string | null; feedback?: CardFeedback }): HideableCard =>
  ['buddy', 'traveler', 'user'].includes(item.type ?? '') ? {} : { category: item.feedback?.category ?? item.category, topics: item.feedback?.hashtags };
/** Raw map ids among the tags are never shown. */
export const fromPlace = (place: { category?: string | null; tags?: string[] }): HideableCard =>
  ({ category: place.category, topics: place.tags?.filter((tag) => !/^osm[:/]/i.test(tag)) });

export const isHiddenCard = (now: Pick<State, 'category' | 'topic'>, card: HideableCard): boolean => {
  const category = hideableCategory(card.category);
  return (category !== null && now.category.has(category)) || (card.topics ?? []).some((topic) => now.topic.has(choiceSlug(topic)));
};

const subscribe = (tell: () => void) => {
  listeners.add(tell);
  const off = onDiscoveryScopeChange(tell); // another account on this phone
  return () => { listeners.delete(tell); off(); };
};
const EMPTY = nothing(undefined);
const shown = () => (state.viewer === currentDiscoveryScope().viewer ? state : EMPTY);
/** What was hidden since the app started. Only that: the server already leaves out the rest. */
export function useHiddenChoices(): State {
  return useSyncExternalStore(subscribe, shown, () => EMPTY);
}

export function _resetHiddenChoices(): void { queue = Promise.resolve(); set(nothing(undefined)); }

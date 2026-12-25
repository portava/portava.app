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
import { currentDiscoveryScope, onDiscoveryScopeChange } from './discoveryViewerScope.ts'; import { tr } from '../i18n/index.ts';

export type HiddenKind = 'category' | 'topic';
export interface HiddenNotice { id: number; text: string; undo?: () => void }
interface State { viewer: string | undefined; category: ReadonlySet<string>; topic: ReadonlySet<string>; /** Which tap hid it last: hiding it once more from a card that was asked for is newer than the asking. */ tapped: ReadonlyMap<string, number>; notice: HiddenNotice | null }

const COLUMN = { category: 'hidden_categories', topic: 'muted_hashtags' } as const;
const nothing = (viewer: string | undefined): State => ({ viewer, category: new Set(), topic: new Set(), tapped: new Map(), notice: null });

let state = nothing(undefined);
let notices = 0;
const listeners = new Set<() => void>();
const set = (next: State) => { state = next; for (const tell of [...listeners]) tell(); };
/** Another account on this phone starts with nothing hidden. */
const mine = () => (state.viewer === currentDiscoveryScope().viewer ? state : nothing(currentDiscoveryScope().viewer));
const tapKey = (kind: HiddenKind, slug: string) => `${kind}:${slug}`;
const change = (kind: HiddenKind, slug: string, hidden: boolean, notice: HiddenNotice | null, tap?: number) => {
  const now = mine(), entries = new Set(now[kind]), tapped = new Map(now.tapped);
  if (hidden) entries.add(slug); else entries.delete(slug);
  if (tap !== undefined) tapped.set(tapKey(kind, slug), tap);
  set({ ...now, [kind]: entries, tapped, notice });
};

export const hiddenLabel = (kind: HiddenKind, slug: string) => (kind === 'topic' ? `#${slug}` : choiceName(slug));

let queue: Promise<unknown> = Promise.resolve();
/** What the server knows of it. A list that was asked for after that is filtered already, and may keep something of theirs. */
let saved: HiddenSets & { viewer?: string } = { category: new Set(), topic: new Set() };
/** Resolves once every tap so far was sent: then a list can be read again. */
export const choicesSent = (): Promise<unknown> => Promise.resolve().then(() => queue);
export const savedChoices = (): HiddenSets => (saved.viewer === currentDiscoveryScope().viewer ? saved : NOTHING_HIDDEN);
const learn = (kind: HiddenKind, slug: string, known: boolean) => {
  const now = savedChoices(), entries = new Set(now[kind]);
  if (known) entries.add(slug); else entries.delete(slug);
  saved = { ...now, [kind]: entries, viewer: currentDiscoveryScope().viewer };
};
/** `already`: it was hidden before this tap, in an earlier run of the app or on another phone. */
interface Sent { ok: boolean; already: boolean }
/** Sent, but not answered: the server may have saved it, so what the next tap finds there can be this one. */
let unanswered: ReadonlySet<string> = new Set();
/** One after the other: an undo must not overtake what it takes back, and it leaves what was `already` there before that. */
function save(kind: HiddenKind, slug: string, how: 'add' | 'remove', takesBack?: Promise<Sent>): Promise<Sent> {
  const owner = captureMessagingOwnerRequest(), viewer = currentDiscoveryScope().viewer;
  const work = queue.then(async (): Promise<Sent> => {
    if (takesBack && (await takesBack).already) return { ok: true, already: true };
    const answer = owner ? await patchCompassPreferences({ list_changes: { [COLUMN[kind]]: { [how]: [slug] } } }, owner) : null;
    const tap = `${viewer}:${tapKey(kind, slug)}`, mayBeOurs = unanswered.has(tap), rest = [...unanswered].filter((one) => one !== tap);
    unanswered = new Set(answer && !answer.ok && how === 'add' ? [...rest, tap] : answer?.ok ? rest : unanswered);
    return { ok: answer?.ok === true, already: !mayBeOurs && answer?.already?.[COLUMN[kind]]?.includes(slug) === true };
  }).catch((): Sent => ({ ok: false, already: false }))
    .then((sent) => { if (currentDiscoveryScope().viewer === viewer && (sent.ok || how === 'remove')) learn(kind, slug, sent.ok && (how === 'add' || sent.already)); return sent; });
  queue = work;
  return work;
}

/** The cards go at once. Resolves to false when it was not saved: they are back then. */
export async function hideChoice(kind: HiddenKind, value: string): Promise<boolean> {
  const slug = choiceSlug(value), viewer = currentDiscoveryScope().viewer, name = hiddenLabel(kind, slug);
  const id = ++notices, before = mine(), hadIt = before[kind].has(slug), tapBefore = before.tapped.get(tapKey(kind, slug)) ?? 0;
  const sent = save(kind, slug, 'add');
  change(kind, slug, true, { id, text: kind === 'topic' ? tr('compass.choiceMuted', { topic: name }) : tr('compass.choiceHidden', { category: name }), undo: () => { if (hadIt) change(kind, slug, true, null, tapBefore); else void undoHide(kind, slug, sent); } }, id);
  if ((await sent).ok) return true;
  // What was hidden before this tap stays hidden; only this tap is taken back.
  if (currentDiscoveryScope().viewer === viewer) change(kind, slug, hadIt, { id: ++notices, text: kind === 'topic' ? tr('compass.couldNotMuteTopic', { topic: name }) : tr('compass.couldNotHideCategory', { category: name }) }, tapBefore);
  return false;
}

async function undoHide(kind: HiddenKind, slug: string, sent: Promise<Sent>): Promise<void> {
  const viewer = currentDiscoveryScope().viewer;
  change(kind, slug, false, null);
  if ((await save(kind, slug, 'remove', sent)).ok || currentDiscoveryScope().viewer !== viewer) return;
  change(kind, slug, true, { id: ++notices, text: tr('compass.couldNotUndoHide', { name: hiddenLabel(kind, slug) }) });
}

/** Taken off the page Compass Preferences. */
export function showAgain(kind: HiddenKind, value: string): void {
  learn(kind, choiceSlug(value), false);
  if (mine()[kind].has(choiceSlug(value))) change(kind, choiceSlug(value), false, null);
}

export function dismissHiddenNotice(id: number): void {
  if (state.notice?.id === id) set({ ...state, notice: null });
}

import type { CardFeedback, HideableCard } from '../types/hideableCard.ts';
/** `feedback` as the server puts it on a suggested item. */
export type { CardFeedback, HideableCard };
export const fromFeedback = (feedback: CardFeedback | null | undefined): HideableCard => ({ category: feedback?.category, topics: feedback?.hashtags });
/** A Compass pick. A person is no category. */
export const fromCompass = (item: { type?: string; category?: string | null; feedback?: CardFeedback }): HideableCard =>
  ['buddy', 'traveler', 'user'].includes(item.type ?? '') ? {} : { category: item.feedback?.category ?? item.category, topics: item.feedback?.hashtags };
/** Raw map ids among the tags are never shown. */
export const fromPlace = (place: { category?: string | null; tags?: string[] }): HideableCard =>
  ({ category: place.category, topics: place.tags?.filter((tag) => !/^osm[:/]/i.test(tag)) });
/** An event of a list; the lists do not all send its tags. */
export const fromEvent = (event: { category?: string | null; tags?: string[] }): HideableCard => ({ category: event.category, topics: event.tags });
/** A pin that the map suggests. People, trips, safety notices, their own saves and the stops of a trip are none. */
export const fromMapObject = (pin: { kind: string; payload?: unknown } | null | undefined): HideableCard => {
  const held = (pin?.payload ?? {}) as { role?: unknown; category?: string | null; tags?: string[]; vibeTags?: string[] };
  return pin && !held.role && ['hidden_gem', 'event', 'place'].includes(pin.kind) ? { category: held.category, topics: held.vibeTags ?? held.tags } : {};
};

/** Whether its menu has anything to offer. For a card that makes room for it. */
export const canHide = (card: HideableCard): boolean => hideableCategory(card.category) !== null || (card.topics ?? []).some((topic) => choiceSlug(topic) !== '');

export const isHiddenCard = (now: Pick<State, 'category' | 'topic'>, card: HideableCard): boolean => {
  const category = hideableCategory(card.category);
  return (category !== null && now.category.has(category)) || (card.topics ?? []).some((topic) => now.topic.has(choiceSlug(topic)));
};

export type HiddenSets = Pick<State, 'category' | 'topic'> & Partial<Pick<State, 'tapped'>>;
export const NOTHING_HIDDEN: HiddenSets = { category: new Set(), topic: new Set() };
/** What was hidden since `before`. */
export const hiddenSince = (now: HiddenSets, before: HiddenSets): HiddenSets => {
  const since = (kind: HiddenKind) => new Set([...now[kind]].filter((one) => !before[kind].has(one)
    || (now.tapped && before.tapped && now.tapped.get(tapKey(kind, one)) !== before.tapped.get(tapKey(kind, one)))));
  return { category: since('category'), topic: since('topic') };
};

/** The rows without what was hidden since `before`; the same list when nothing goes. */
export function leaveHidden<T>(rows: T[], card: (row: T) => HideableCard, now: HiddenSets, before: HiddenSets = NOTHING_HIDDEN): T[] {
  const since = hiddenSince(now, before);
  if (since.category.size + since.topic.size === 0) return rows;
  const kept = rows.filter((row) => !isHiddenCard(since, card(row)));
  return kept.length === rows.length ? rows : kept;
}

const subscribe = (tell: () => void) => {
  listeners.add(tell);
  const off = onDiscoveryScopeChange(tell); // another account on this phone
  return () => { listeners.delete(tell); off(); };
};
const EMPTY = nothing(undefined);
export const hiddenNow = (): HiddenSets => shown();
const shown = () => (state.viewer === currentDiscoveryScope().viewer ? state : EMPTY);
/** What was hidden since the app started. Only that: the server already leaves out the rest. */
export function useHiddenChoices(): State {
  return useSyncExternalStore(subscribe, shown, () => EMPTY);
}

export function _resetHiddenChoices(): void { queue = Promise.resolve(); saved = NOTHING_HIDDEN; unanswered = new Set(); set(nothing(undefined)); }

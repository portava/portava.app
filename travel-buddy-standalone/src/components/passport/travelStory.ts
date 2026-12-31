/**
 * travelStory: a passport read as a journey. It takes what the passport page has loaded (stamps, postcards, memories,
 * trips, the place of the profile) and lays it out as chapters: one place in one time, the newest first. What comes
 * next stands above them, and the day the traveler joined closes the book.
 *
 * It only sorts. Nothing here is estimated: a thing without a city is not put into one (it is counted in `unplaced`),
 * and a thing without a date stands in a chapter of its city or in one that says no date.
 */
import type { PassportPostcard, PassportStamp } from '../../types/models.ts';
import { postcardStill } from '../../lib/media/videoPosterRef.ts';
import { memoryCoverStill } from '../../lib/media/memoryCover.ts';
import { deriveTripDisplayStatus } from '../../lib/tripStatus.ts';
import { formatISODay } from '../../lib/dateTime/formatters.ts';

/** What the story needs of a memory. The owner's rows and the permitted rows of a visitor both fit. */
export interface StoryMemory {
  id: string;
  title: string | null;
  description?: string | null;
  city: string | null;
  country: string | null;
  photoUrl: string | null;
  mediaType?: string | null;
  earnedAt: string | null;
}

/** What the story needs of a trip. */
export interface StoryTrip {
  id: string;
  title: string;
  destinationCity: string | null;
  destinationCountry: string | null;
  startDate: string | null;
  endDate: string | null;
  status?: string | null;
  timezone?: string | null;
  coverUrl?: string | null;
  coverMediaType?: string | null;
}

export type StoryStamp = Pick<PassportStamp, 'id' | 'kind' | 'label' | 'sublabel' | 'locked' | 'city' | 'country' | 'verification' | 'universalArtworkUrl' | 'chipArtwork' | 'personalStyle' | 'artworkIconKey'>
  & { earnedAt: string | null };

export interface StoryChapter {
  key: string;
  city: string;
  country: string | null;
  /** The traveler is here now. */
  now: boolean;
  /** The first and the last moment in this chapter, in milliseconds. Null when nothing in it has a date. */
  from: number | null;
  to: number | null;
  trips: StoryTrip[];
  stamps: StoryStamp[];
  postcards: PassportPostcard[];
  memories: StoryMemory[];
  /** A picture of the traveler's own: a postcard first, then a memory, then the cover of the trip. */
  photo: { uri: string; isVideo: boolean; postcard: PassportPostcard | null } | null;
  /** The postcard whose words lead the chapter. */
  words: PassportPostcard | null;
}

export interface TravelStory {
  /** The next trip that has not begun. */
  next: StoryTrip | null;
  /** How many more trips are planned after it. */
  laterTrips: number;
  chapters: StoryChapter[];
  joinedAt: string | null;
  /** Things that name no city. They are in the collections, not in the story. */
  unplaced: number;
  /** Nothing has been collected and nothing is planned. */
  blank: boolean;
}

export interface TravelStoryInput {
  stamps: readonly StoryStamp[];
  postcards: readonly PassportPostcard[];
  memories: readonly StoryMemory[];
  trips: readonly StoryTrip[];
  /** Where the profile, or the server for this visitor, says the traveler is. */
  currentCity?: string | null;
  currentCountry?: string | null;
  joinedAt?: string | null;
}

const DAY = 86_400_000;
/** Two moments in one city belong to one chapter unless this much time lies between them. */
export const CHAPTER_GAP = 45 * DAY;

/** "Tokyo", "TOKYO" and "Tokyo, Japan" are one place; so are the two ways Unicode writes an accent. */
export function placeKey(city: string | null | undefined): string {
  return (city ?? '').split(',')[0].normalize('NFC').trim().toLowerCase();
}

function moment(value: string | null | undefined): number | null {
  if (!value) return null;
  // A stored day has no hour. Its noon is on that day in every zone from UTC-12 to UTC+11.
  const at = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00Z` : value);
  return Number.isFinite(at) ? at : null;
}

type Item =
  | { kind: 'stamp'; value: StoryStamp }
  | { kind: 'postcard'; value: PassportPostcard }
  | { kind: 'memory'; value: StoryMemory }
  | { kind: 'trip'; value: StoryTrip };
type Placed = Item & { city: string; country: string | null; from: number | null; to: number | null };

const OPEN_STATUS = new Set(['draft', 'planning', 'upcoming', 'active']);

/** Has not begun: it is ahead, whatever the stored status says. */
function isAhead(trip: StoryTrip, now: number): boolean {
  const status = trip.status ? deriveTripDisplayStatus(trip.status, trip.endDate, trip.timezone) : 'upcoming';
  if (!OPEN_STATUS.has(status)) return false;
  const days = daysUntil(trip, now);
  // Without a date a plan is still ahead, unless it is under way. A draft without one is only a thought.
  return days === null ? status === 'planning' || status === 'upcoming' : days > 0;
}

/** Began: it belongs to a chapter. A trip that was called off or put away never does. */
function hasBegun(trip: StoryTrip, now: number): boolean {
  if (trip.status === 'cancelled' || trip.status === 'archived' || trip.status === 'draft') return false;
  const days = daysUntil(trip, now);
  return days === null ? trip.status === 'active' || trip.status === 'completed' : days === 0;
}

const byStart = (a: StoryTrip, b: StoryTrip) => (moment(a.startDate) ?? Infinity) - (moment(b.startDate) ?? Infinity);
const newest = (a: number | null, b: number | null) => (a === b ? 0 : (b ?? -Infinity) - (a ?? -Infinity));

export function buildTravelStory(input: TravelStoryInput, now: number): TravelStory {
  const placed: Placed[] = [];
  let unplaced = 0;
  const put = (item: Item, city: string | null | undefined, country: string | null | undefined, from: number | null, to = from) => {
    const name = city?.split(',')[0].trim();
    if (!name) { unplaced += 1; return; }
    placed.push({ ...item, city: name, country: country?.trim() || null, from, to } as Placed);
  };

  for (const value of input.stamps) {
    if (!value.locked) put({ kind: 'stamp', value }, value.city, value.country, moment(value.earnedAt));
  }
  for (const value of input.postcards) put({ kind: 'postcard', value }, value.locationCity, value.locationCountry, moment(value.createdAt));
  for (const value of input.memories) put({ kind: 'memory', value }, value.city, value.country, moment(value.earnedAt));
  for (const value of input.trips) {
    if (!hasBegun(value, now)) continue;
    const start = moment(value.startDate), end = moment(value.endDate);
    const from = start === null ? null : Math.min(start, now);
    put({ kind: 'trip', value }, value.destinationCity, value.destinationCountry, from, end === null ? from : Math.min(end, now));
  }

  // One city at a time, from its last moment back, a new chapter where the trail goes cold.
  const cities = new Map<string, Placed[]>();
  for (const item of placed) {
    const key = placeKey(item.city);
    const list = cities.get(key);
    if (list) list.push(item); else cities.set(key, [item]);
  }
  const chapters: StoryChapter[] = [];
  for (const [key, items] of cities) {
    items.sort((a, b) => newest(a.to, b.to));
    let open: { items: Placed[]; from: number | null; to: number | null } | null = null;
    const close = () => { if (open) chapters.push(chapter(key, open.items, open.from, open.to)); };
    for (const item of items) {
      // Things without a date come last. They join the city's oldest chapter, or make one that says no date.
      const joins = open && (item.to === null || open.from === null || open.from - item.to <= CHAPTER_GAP);
      if (open && joins) {
        open.items.push(item);
        if (item.from !== null) open.from = open.from === null ? item.from : Math.min(open.from, item.from);
        if (item.to !== null) open.to = open.to === null ? item.to : Math.max(open.to, item.to);
      } else {
        close();
        open = { items: [item], from: item.from, to: item.to };
      }
    }
    close();
  }
  chapters.sort((a, b) => newest(a.to, b.to) || newest(a.from, b.from) || a.key.localeCompare(b.key));

  const here = placeKey(input.currentCity);
  if (here) {
    // Being somewhere now is only the same chapter as the last visit when that visit is recent.
    const at = chapters.findIndex(c => c.key.startsWith(`${here}:`) && c.to !== null && now - c.to <= CHAPTER_GAP);
    const current = at >= 0 ? chapters.splice(at, 1)[0] : chapter(here, [], null, null);
    // Its own key: the same city may also have a chapter whose things say no date.
    if (at < 0) { current.key = `${here}:now`; current.city = (input.currentCity ?? '').split(',')[0].trim(); current.country = input.currentCountry?.trim() || null; }
    current.now = true;
    chapters.unshift(current);
  }

  const ahead = input.trips.filter(trip => isAhead(trip, now)).sort(byStart);
  const collected = placed.length + unplaced;
  return {
    next: ahead[0] ?? null,
    laterTrips: Math.max(0, ahead.length - 1),
    chapters,
    joinedAt: input.joinedAt ?? null,
    unplaced,
    blank: collected === 0 && ahead.length === 0,
  };
}

function chapter(key: string, items: Placed[], from: number | null, to: number | null): StoryChapter {
  const of = <K extends Item['kind']>(kind: K) => items.filter(item => item.kind === kind).map(item => item.value) as Extract<Item, { kind: K }>['value'][];
  // Pinned postcards are the ones the traveler put first.
  const postcards = of('postcard').sort((a, b) => Number(!!b.pinnedAt) - Number(!!a.pinnedAt));
  const memories = of('memory'), trips = of('trip');
  const ready = postcards.map(card => ({ card, still: postcardStill(card) })).filter(({ still }) => still.uri);
  const own = ready.find(({ still }) => !still.isVideo) ?? ready[0];
  const memory = memories.map(m => memoryCoverStill(m.photoUrl, m.mediaType)).find(still => still.uri);
  const cover = trips.find(trip => trip.coverUrl && trip.coverMediaType !== 'video')?.coverUrl;
  const photo = own ? { uri: own.still.uri!, isVideo: own.still.isVideo, postcard: own.card }
    : memory ? { uri: memory.uri!, isVideo: memory.isVideo, postcard: null }
      : cover ? { uri: cover, isVideo: false, postcard: null } : null;
  const first = items.find(item => item.country) ?? items[0];
  return {
    key: `${key}:${to ?? 'undated'}`,
    city: items[0]?.city ?? key,
    country: first?.country ?? null,
    now: false, from, to, trips, stamps: of('stamp'), postcards, memories, photo,
    words: (own?.card.caption?.trim() ? own.card : postcards.find(card => card.caption?.trim())) ?? null,
  };
}

const MONTH = { month: 'long' } as const;
const at = (time: number, options: Intl.DateTimeFormatOptions) => new Date(time).toLocaleDateString('en-US', options);

/** When a chapter took place, by the month: "December 2026", "October to November 2026", "December 2025 to January 2026". */
export function chapterMonths(from: number | null, to: number | null): string | null {
  if (to === null) return null;
  const start = from ?? to;
  const month = at(to, { ...MONTH, year: 'numeric' });
  if (at(start, { ...MONTH, year: 'numeric' }) === month) return month;
  const sameYear = new Date(start).getFullYear() === new Date(to).getFullYear();
  return `${at(start, sameYear ? MONTH : { ...MONTH, year: 'numeric' })} to ${month}`;
}

/** The days of a trip: "Dec 28 to Jan 4". */
export function tripDays(trip: Pick<StoryTrip, 'startDate' | 'endDate'>): string | null {
  const day = { month: 'short', day: 'numeric' } as const;
  if (!trip.startDate || moment(trip.startDate) === null) return null;
  const from = formatISODay(trip.startDate, 'en-US', day);
  if (!trip.endDate || moment(trip.endDate) === null || trip.endDate === trip.startDate) return from;
  return `${from} to ${formatISODay(trip.endDate, 'en-US', day)}`;
}

/** Whole days until the trip begins, by the calendar of the phone: 0 from its first day on. Null without a date. */
export function daysUntil(trip: Pick<StoryTrip, 'startDate'>, now: number): number | null {
  if (!trip.startDate || !/^\d{4}-\d{2}-\d{2}/.test(trip.startDate)) return null;
  const [year, month, day] = trip.startDate.slice(0, 10).split('-').map(Number);
  const today = new Date(now);
  return Math.max(0, Math.round((Date.UTC(year, month - 1, day) - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / DAY));
}

/**
 * The time between two chapters, in words. By the week and the month: a stamp is dated by the day it was given, so a
 * count of days would say more than is known.
 */
export function timeBetween(later: StoryChapter, earlier: StoryChapter): string | null {
  if (later.from === null || earlier.to === null) return null;
  const days = Math.round((later.from - earlier.to) / DAY);
  // The two overlap, as a day trip from a longer stay does.
  if (days < 0) return null;
  if (days < 7) return 'the same week';
  if (days < 28) { const weeks = Math.round(days / 7); return weeks === 1 ? 'a week earlier' : `${weeks} weeks earlier`; }
  const months = Math.max(1, Math.round(days / 30.4));
  if (months < 12) return months === 1 ? 'a month earlier' : `${months} months earlier`;
  const years = Math.round(months / 12);
  return years === 1 ? 'a year earlier' : `${years} years earlier`;
}

/** "a", "a and b", "a, b and c". */
export function listWords(words: readonly string[]): string {
  return words.length < 2 ? words[0] ?? '' : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

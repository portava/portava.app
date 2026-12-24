import * as SecureStore from 'expo-secure-store';
import type { BuddyBooking } from './rentABuddy.ts';

export interface MeetingCard {
  bookingId: string;
  requestId: string;
  generation: number;
  place: string;
  zone: string;
  startsAt: string;
  checkedAt: number;
  expiresAt: number;
}
const storageKey = (user: string) => 'rab.meeting.v1.' + user;
const maxAge = 24 * 3600 * 1000;
let writes: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = writes.then(fn);
  writes = next.catch(() => {});
  return next;
}
async function read(user: string): Promise<MeetingCard | null> {
  const value = await SecureStore.getItemAsync(storageKey(user));
  if (!value) return null;
  try {
    const c = JSON.parse(value) as MeetingCard;
    if (typeof c.zone !== 'string' || !c.zone.length) throw new Error('Invalid meeting zone'); // i18n-ignore: caught below
    new Intl.DateTimeFormat('en', { timeZone: c.zone }); // locale-format-ok: only asks whether this zone exists
    if (
      typeof c.bookingId === 'string' &&
      typeof c.requestId === 'string' &&
      Number.isSafeInteger(c.generation) &&
      typeof c.place === 'string' &&
      c.place.length <= 160 &&
      typeof c.zone === 'string' &&
      Number.isFinite(Date.parse(c.startsAt)) &&
      Number.isFinite(c.checkedAt) &&
      Number.isFinite(c.expiresAt) &&
      c.expiresAt <= c.checkedAt + maxAge &&
      Date.now() >= c.checkedAt &&
      Date.now() < c.expiresAt
    )
      return c;
  } catch {
    /* An unreadable card cannot supply meeting details. */
  }
  await SecureStore.deleteItemAsync(storageKey(user));
  return null;
}
export function readMeetingCard(user: string) {
  return serial(() => read(user));
}
export function forgetMeetingCard(user: string, id?: string) {
  return serial(async () => {
    if (!id || (await read(user))?.bookingId === id) await SecureStore.deleteItemAsync(storageKey(user));
  });
}
export function updateMeetingCard(user: string, b: BuddyBooking, save = false) {
  return serial(async () => {
    const old = await read(user),
      requestId = b.requestId ?? b.id;
    const related = old?.requestId === requestId;
    if (!save && !related) return false;
    if (related && old && (b.generation ?? 0) < old.generation) return false;
    const now = Date.now(),
      start = Date.parse(b.startsAt ?? ''),
      end = start + b.durationH * 3600000;
    if (b.meetingCardViewerId !== user) {
      if (old?.bookingId === b.id) await SecureStore.deleteItemAsync(storageKey(user));
      return false;
    }
    if (
      !b.quoteVersion ||
      !b.generation ||
      b.viewerIsTraveler === undefined ||
      (b.viewerIsTraveler && b.travelerId !== user) ||
      b.quoteRetired ||
      !['confirmed', 'scheduled', 'in_progress'].includes(b.status) ||
      !b.meetingPlace?.trim() ||
      b.meetingPlace.length > 160 ||
      !b.timeZone ||
      !Number.isFinite(end) ||
      end <= now
    ) {
      if (old?.bookingId === b.id || (related && (b.generation ?? 0) > old!.generation))
        await SecureStore.deleteItemAsync(storageKey(user));
      return false;
    }
    const card: MeetingCard = {
      bookingId: b.id,
      requestId,
      generation: b.generation,
      place: b.meetingPlace,
      zone: b.timeZone,
      startsAt: new Date(start).toISOString(),
      checkedAt: now,
      expiresAt: Math.min(end, now + maxAge),
    };
    await SecureStore.setItemAsync(storageKey(user), JSON.stringify(card), {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
    return true;
  });
}

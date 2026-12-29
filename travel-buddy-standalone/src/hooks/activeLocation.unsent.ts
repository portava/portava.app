/**
 * What the traveler decided about their location while the server did not hear it: that the position goes, and which
 * city they chose by hand (or that they chose none any more). It is kept for the account that decided, and
 * useActiveLocation sends it once the server answers again.
 *
 * One rule decides what still counts: a decision of this phone ends only with something that is surely newer and surely
 * not from this phone itself. In doubt it is sent (again).
 *
 * Of a withdrawal and of the last position only the time is kept, of a city its names: never a position. After a
 * sign-out only the withdrawal stays, as the unsent messages go too (lib/endedLogins.ts). It waits for its account,
 * like an unfinished upload: without it the server would go on showing the position.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Place } from '../lib/location/placeTypes.ts';

interface CityNames {
  manualCity?: string | null;
  manualCountry?: string | null;
}

const namesOf = ({ manualCity, manualCountry }: CityNames): CityNames => ({ manualCity, manualCountry });

/** What useActiveLocation sends for a city, or for none. */
interface CityBody {
  source?: 'manual_city';
  manualCity: string | null;
  manualCountry: string | null;
  place?: Pick<Place, 'city' | 'district' | 'country' | 'countryCode'>;
}

/** The times are those of this phone, in ms. */
export interface UnsentLocation {
  withdrawnAt?: number;
  /** The last position that a screen of this phone saved for the account. It stays when nothing is unsent. */
  positionAt?: number;
  /** `earlier`: the choices of this phone before it, as far as the server can have got them late or has a newer time for them. */
  city?: { at: number; body: CityBody; earlier?: CityNames[]; /** When the server last confirmed something else of this phone. */ savedAt?: number };
}

/** What the comparison needs of the server's state. */
interface ServerState extends CityNames {
  source?: string | null;
  coords?: unknown;
  coordsPrecision?: unknown;
  manualSelectedAt?: string | null;
  lastKnownAt?: string | null;
  updatedAt?: string | null;
}

/** The server's state, null when it has none, and how far its clock is ahead of this phone's. */
export interface ServerReading<T extends ServerState> { row: T | null; aheadMs: number }

export const nothingUnsent = (unsent: UnsentLocation): boolean => !unsent.withdrawnAt && !unsent.city;

/** Of the place only the names that the server keeps. */
export function unsentCity({ source, manualCity, manualCountry, place }: CityBody): UnsentLocation {
  const names = place && { city: place.city, district: place.district, country: place.country, countryCode: place.countryCode };
  return { city: { at: Date.now(), body: { ...(source ? { source } : {}), manualCity, manualCountry, ...(names ? { place: names } : {}) } } };
}

/** `unsent` without what is also in `done`. A decision is the same only with the same time. */
export function without({ withdrawnAt, city, ...rest }: UnsentLocation, done: UnsentLocation): UnsentLocation {
  return { ...rest, ...(withdrawnAt !== done.withdrawnAt ? { withdrawnAt } : {}), ...(city?.at !== done.city?.at ? { city } : {}) };
}

/** What of `sent` is still kept `now`. Any withdrawal counts: no position from before it is sent any more (decisionsOf). */
export function stillKept(now: UnsentLocation, { withdrawnAt, city }: UnsentLocation): UnsentLocation {
  return { ...(withdrawnAt && now.withdrawnAt ? { withdrawnAt: now.withdrawnAt } : {}), ...(city && city.at === now.city?.at ? { city: now.city } : {}) };
}

// ── On the phone ─────────────────────────────────────────────────────────────

const turns = new Map<string, Promise<unknown>>();
function inOrder<T>(name: string, step: () => Promise<T>): Promise<T> {
  const result = (turns.get(name) ?? Promise.resolve()).then(step);
  turns.set(name, result.catch(() => {}));
  return result;
}

/** One request of an account after the other, whichever screen it comes from. */
export const inTurn = <T>(ownerId: string, send: () => Promise<T>): Promise<T> => inOrder(`send:${ownerId}`, send);

const keyOf = (ownerId: string) => `rumazi.location-unsent.v1:${ownerId}`;

type Change = (unsent: UnsentLocation) => UnsentLocation;
/** The changes that the storage has not taken yet. They count at once, and are stored with the next one that it takes. */
const waiting = new Map<string, Change[]>();
const withWaiting = (ownerId: string, from: UnsentLocation) => (waiting.get(ownerId) ?? []).reduce((unsent, change) => change(unsent), from);

function parsed(raw: string | null): UnsentLocation {
  try {
    const { withdrawnAt, positionAt, city } = JSON.parse(raw ?? '{}') as UnsentLocation;
    return {
      ...(Number.isFinite(positionAt) ? { positionAt } : {}),
      ...(Number.isFinite(withdrawnAt) ? { withdrawnAt } : {}),
      ...(city && Number.isFinite(city.at) && city.body && typeof city.body === 'object' ? { city } : {}),
    };
  } catch { return {}; }
}

/** Fails when the storage cannot be read, also at a second try: that is not the same as nothing kept. */
async function read(ownerId: string): Promise<UnsentLocation> {
  const key = keyOf(ownerId);
  return withWaiting(ownerId, parsed(await AsyncStorage.getItem(key).catch(() => AsyncStorage.getItem(key))));
}
async function write(ownerId: string, unsent: UnsentLocation): Promise<void> {
  await (nothingUnsent(unsent) && !unsent.positionAt ? AsyncStorage.removeItem(keyOf(ownerId)) : AsyncStorage.setItem(keyOf(ownerId), JSON.stringify(unsent)));
  waiting.delete(ownerId);
}

/** The last choice of each account that the server confirmed, while the app runs. */
const confirmed = new Map<string, CityNames>();

/** Answers everything that is unsent after it, as far as it is known. */
const apply = (ownerId: string, change: Change): Promise<UnsentLocation> => inOrder(keyOf(ownerId), async () => {
  let unsent: UnsentLocation | undefined;
  try {
    unsent = change(await read(ownerId));
    await write(ownerId, unsent);
  } catch { waiting.set(ownerId, [...(waiting.get(ownerId) ?? []), change]); }
  return unsent ?? withWaiting(ownerId, {});
});

export const readUnsent = (ownerId: string): Promise<UnsentLocation> => (
  inOrder(keyOf(ownerId), () => read(ownerId).catch(() => withWaiting(ownerId, {}))));

const decisions = new Map<string, number>();
/** How often the account withdrew its position or chose a city while the app runs. It counts at once, and also what is no longer kept. */
export const decisionsOf = (ownerId: string | null): number => decisions.get(ownerId ?? '') ?? 0;

/** Keeps `change` and answers everything that is unsent now. A storage that fails holds up no sending. */
export function keepUnsent(ownerId: string | null, change: UnsentLocation): Promise<UnsentLocation> {
  if (!ownerId) return Promise.resolve(change);
  if (change.withdrawnAt || change.city) decisions.set(ownerId, decisionsOf(ownerId) + 1);
  if (change.withdrawnAt) switchedOffAt.set(ownerId, Math.max(performance.now(), positionsUntil.get(ownerId) ?? 0));
  const before = confirmed.get(ownerId);
  return apply(ownerId, unsent => {
    const next = { ...unsent, ...change };
    const { withdrawnAt = 0, positionAt = 0 } = unsent;
    if (change.positionAt) next.positionAt = Math.max(change.positionAt, positionAt);
    // Never earlier than a position of this phone, whatever its clock says now, and never the same as an older withdrawal.
    if (change.withdrawnAt) next.withdrawnAt = Math.max(change.withdrawnAt, positionAt, withdrawnAt + 1);
    if (change.city) {
      const earlier = unsent.city ? [...unsent.city.earlier ?? [], namesOf(unsent.city.body)] : before && [before];
      next.city = { ...change.city, ...(earlier ? { earlier } : {}) };
    }
    return next;
  });
}

/** The server has `done`, or something newer. What was decided meanwhile stays. `body` is what it confirmed just now. */
export function settleUnsent(ownerId: string, done: UnsentLocation, body?: CityNames): Promise<unknown> {
  if (body?.manualCity !== undefined) confirmed.set(ownerId, namesOf(body));
  const savedAt = Date.now();
  return apply(ownerId, unsent => {
    const { city, ...rest } = without(unsent, done);
    return city ? { ...rest, city: body ? { ...city, savedAt } : city } : rest;
  });
}

/** The login has ended: only a withdrawal waits for its account. Answers whether the rest is gone. */
export function forgetUnsentCity(ownerId: string): Promise<boolean> {
  confirmed.delete(ownerId);
  return inOrder(keyOf(ownerId), async () => { await write(ownerId, { withdrawnAt: (await read(ownerId)).withdrawnAt }); return true; }).catch(() => false);
}

// ── Since when it is switched off ────────────────────────────────────────────
// The server compares a switch-off with the time that a position was asked for, and counts both back from their arrival.
// A position that was long on its way seems to be asked for later than it was, at most when it reached the server. A
// switch-off is therefore never said to be older than that for a position from before it: in doubt the position goes.
// By performance.now(), which only goes forward: a clock that is set forward would make the switch-off older than it is.

/** When each account last withdrew its position while the app runs, or until when one from before that can still arrive. */
const switchedOffAt = new Map<string, number>();
/** Until when the positions of each account that were sent so far can arrive. */
const positionsUntil = new Map<string, number>();

/** `send` answers whether the server has the position. */
export async function sendPosition(ownerId: string, send: () => Promise<boolean>): Promise<boolean> {
  const offBefore = switchedOffAt.get(ownerId);
  const heard = await send();
  const until = Math.max(performance.now() + (heard ? 0 : LATE_MS), positionsUntil.get(ownerId) ?? 0);
  positionsUntil.set(ownerId, until);
  const off = switchedOffAt.get(ownerId);
  if (off !== undefined && off !== offBefore) switchedOffAt.set(ownerId, Math.max(off, until)); // withdrawn meanwhile
  return heard;
}

/** For the request of a withdrawal that goes out now. Nothing when it is not known, as after a start: then the server takes the arrival. */
export function switchedOffAgo(ownerId: string): { switchedOffAgoMs?: number } {
  const ago = performance.now() - (switchedOffAt.get(ownerId) ?? Infinity);
  return ago >= 0 ? { switchedOffAgoMs: Math.floor(ago) } : {};
}

// ── Against the server ───────────────────────────────────────────────────────

/** As long as the phone waits for an answer. What is newer by less can be from this phone, from just before the decision. */
const DOUBT_MS = 10_000;
/** So long after that, a request that this phone gave up can still reach a server that has to start first. */
const LATE_MS = 120_000;

const nameOf = (name: string | null | undefined) => (name ?? '').trim().slice(0, 128); // as the server stores it
/** Whether the server holds this choice. No city on either side is the same choice too. */
export const holdsCity = (row: CityNames | null, city: CityNames): boolean => (
  nameOf(row?.manualCity) === nameOf(city.manualCity) && nameOf(row?.manualCountry) === nameOf(city.manualCountry));

/** What still counts beside the server's state. In doubt a withdrawal stands. A city may go. */
export function stillUnsent({ withdrawnAt, city }: UnsentLocation, { row, aheadMs }: ServerReading<ServerState>, permission: string): UnsentLocation {
  const newer = (time: string | null | undefined, at: number, aheadBy = aheadMs) => Date.parse(time ?? '') - aheadBy > at + DOUBT_MS;
  // A position carries the time of the phone that measured it, or that of the server: it has to be newer by both.
  const movedSince = (at: number) => newer(row?.lastKnownAt, at) && newer(row?.lastKnownAt, at, 0);

  const withdrawalStands = (at: number) => {
    // The server is precise only about a position of this phone.
    const ownPosition = row?.coordsPrecision === 'precise' && permission === 'denied';
    return !row?.coords || ownPosition || !movedSince(at);
  };
  const cityStands = ({ at, body, earlier, savedAt = at }: NonNullable<UnsentLocation['city']>) => {
    if (holdsCity(row, body)) return false; // only the answer was lost
    const ownBefore = !!earlier?.some(choice => holdsCity(row, choice));
    if (row?.manualCity) return ownBefore || !newer(row.manualSelectedAt, at);
    // No city there. An earlier choice, a position or the withdrawal of this phone leave that too when they arrive late,
    // but only for a while: after it, and after any later choice, the city was cleared elsewhere. What the server
    // confirmed to this phone since (`savedAt`) is no clearing either.
    const late = ownBefore || !!row?.source?.startsWith('gps') || (!!withdrawnAt && row?.source === 'none');
    return !movedSince(at) && !newer(row?.manualSelectedAt, at) && !newer(row?.updatedAt, Math.max(savedAt, late ? at + LATE_MS : at));
  };
  return { ...(withdrawnAt && withdrawalStands(withdrawnAt) ? { withdrawnAt } : {}), ...(city && cityStands(city) ? { city } : {}) };
}

/** The server's state as it will be once it has heard the rest. */
export function withUnsent<T extends ServerState>(row: T | null, { withdrawnAt, city }: UnsentLocation): T | null {
  if (!withdrawnAt && !city) return row;
  return {
    ...row,
    ...(withdrawnAt ? { coords: null } : {}),
    ...(city ? { manualCity: city.body.manualCity, manualCountry: city.body.manualCountry, manualSelectedAt: new Date(city.at).toISOString() } : {}),
  } as T;
}

/** One request for both, so that neither undoes the other. A withdrawal leaves a city that is chosen on the server alone. */
export function unsentBody({ withdrawnAt, city }: UnsentLocation, row: ServerState | null, permissionStatus: string): object {
  return {
    ...(withdrawnAt ? { permissionStatus, coords: null, ...(row?.manualCity ? {} : { source: 'none' }) } : {}),
    ...city?.body,
  };
}

/**
 * What the traveler decided about their location while the server did not hear it: that the position goes, and which
 * city they chose by hand (or that they chose none any more). It is kept for the account that decided, and
 * useActiveLocation sends it once the server answers again.
 *
 * Of a withdrawal only the time is kept, of a city its names: never a position. After a sign-out the city goes, like
 * the unsent messages (lib/endedLogins.ts). The withdrawal waits for its account, like an unfinished upload: without it
 * the server would go on showing the position.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Place } from '../lib/location/placeTypes.ts';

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
  city?: { at: number; body: CityBody };
}

/** What the comparison needs of the server's state. */
interface ServerState {
  coords?: unknown;
  manualCity?: string | null;
  manualCountry?: string | null;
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

// ── On the phone ─────────────────────────────────────────────────────────────

const keyOf = (ownerId: string) => `rumazi.location-unsent.v1:${ownerId}`;

// Every read and write in turn, so that two changes cannot undo each other.
let queue: Promise<unknown> = Promise.resolve();
function inOrder<T>(step: () => Promise<T>): Promise<T> {
  const result = queue.then(step);
  queue = result.catch(() => {});
  return result;
}

function parsed(raw: string | null): UnsentLocation {
  try {
    const { withdrawnAt, city } = JSON.parse(raw ?? '{}') as UnsentLocation;
    return {
      ...(Number.isFinite(withdrawnAt) ? { withdrawnAt } : {}),
      ...(city && Number.isFinite(city.at) && city.body && typeof city.body === 'object' ? { city } : {}),
    };
  } catch { return {}; }
}
const read = async (ownerId: string) => parsed(await AsyncStorage.getItem(keyOf(ownerId)));
const write = (ownerId: string, unsent: UnsentLocation) => (nothingUnsent(unsent)
  ? AsyncStorage.removeItem(keyOf(ownerId)) : AsyncStorage.setItem(keyOf(ownerId), JSON.stringify(unsent)));

export const readUnsent = (ownerId: string): Promise<UnsentLocation> => inOrder(() => read(ownerId)).catch(() => ({}));

/** Keeps `change` and answers everything that is unsent now. A storage that fails holds up no sending. */
export function keepUnsent(ownerId: string | null, change: UnsentLocation): Promise<UnsentLocation> {
  if (!ownerId) return Promise.resolve(change);
  return inOrder(async () => {
    const unsent = { ...await read(ownerId).catch(() => ({})), ...change };
    await write(ownerId, unsent).catch(() => {});
    return unsent;
  });
}

/** The server has `done`, or something newer. What was decided meanwhile stays. */
export function settleUnsent(ownerId: string, done: UnsentLocation): Promise<void> {
  return inOrder(async () => {
    const { withdrawnAt, city } = await read(ownerId);
    await write(ownerId, {
      ...(withdrawnAt !== done.withdrawnAt ? { withdrawnAt } : {}), ...(city?.at !== done.city?.at ? { city } : {}),
    });
  }).catch(() => {});
}

/** The login has ended. Answers whether its city is gone. */
export function forgetUnsentCity(ownerId: string): Promise<boolean> {
  return inOrder(async () => { await write(ownerId, { ...await read(ownerId), city: undefined }); return true; }).catch(() => false);
}

// ── Against the server ───────────────────────────────────────────────────────

/**
 * What still counts beside the server's state. A withdrawal ends with a newer position. A city ends with any newer
 * write: a city cleared elsewhere leaves no other trace there.
 */
export function stillUnsent(unsent: UnsentLocation, { row, aheadMs }: ServerReading<ServerState>): UnsentLocation {
  const newer = (at: number, ...times: (string | null | undefined)[]) => times.some(time => Date.parse(time ?? '') - aheadMs > at);
  const { withdrawnAt, city } = unsent;
  return {
    ...(withdrawnAt && !(row?.coords && newer(withdrawnAt, row.lastKnownAt)) ? { withdrawnAt } : {}),
    ...(city && !newer(city.at, row?.manualSelectedAt, row?.lastKnownAt, row?.updatedAt) ? { city } : {}),
  };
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

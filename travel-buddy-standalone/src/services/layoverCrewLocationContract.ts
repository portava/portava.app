/**
 * The crew-location wire contract — types and the fail-closed parse of
 * `GET /api/airport/sessions/:id/crew/location` (census-layover L132/L124/
 * L166/L277). Pure: no fetch, no React Native, so node:test can run it.
 * `services/layoverCrewLocation.ts` does the I/O and re-exports this.
 */
export type CrewSharePrecision = 'area' | 'venue' | 'exact';
export type CrewShareLimit = 'longest' | 'crew_ends' | 'boarding' | 'departure';
export type CrewProximity = 'together' | 'close' | 'same_area' | 'far';

export interface GeoPoint { lat: number; lng: number }
export interface CrewShareRing { center: GeoPoint; radiusMeters: number }

export interface CrewShareView {
  userId: string;
  label: string;
  precision: CrewSharePrecision;
  sharedAt: string;
  endsAt: string;
  /** What the server says is left, so that the phone's own clock does not matter. Missing from an older server. */
  secondsRemaining?: number;
  /** Only for an exact share. */
  position: GeoPoint | null;
  /** Only for a venue share: a cell centre and its radius, never the point sent. */
  ring: CrewShareRing | null;
  /** L277: a bucket, only when the viewer shares a point too. */
  proximity: CrewProximity | null;
}

export interface CrewmateShare extends CrewShareView {
  handle: string | null;
  name: string | null;
}

export type CrewLocationRead =
  | { ok: true; available: false }
  | { ok: true; available: true; inCrew: false }
  | {
      ok: true; available: true; inCrew: true;
      crewId: string;
      maxShareMinutes: number;
      shareEndsBy: string | null;
      /** What sets `shareEndsBy`. Missing from an older server, which may mean the boarding time or the departure. */
      shareEndsWith?: CrewShareLimit;
      /** The traveller can report being back at the airport here, and that ends a share. */
      endsOnAirportReturn?: true;
      /** L166: null when the server could not read it — exact is then not offered. */
      preciseControl: { enabled: boolean } | null;
      mine: CrewShareView | null;
      crewmates: CrewmateShare[];
      crewmatesWithheld: string | null;
      /** The server takes the length of a share (`minutes`) and counts it on its own clock. Missing from an older server. */
      acceptsMinutes?: true;
      /** After this many seconds a change that reached the server is not saved any more. Missing from an older server. */
      lateWriteSeconds?: number;
    }
  | { ok: false; reason: 'unavailable' | 'unreachable' | 'refused'; message: string };

/** How each proximity bucket reads. Never a number of metres. */
export const PROXIMITY_TEXT: Record<CrewProximity, string> = {
  together: tr('layover.proximityTogether'),
  close: tr('layover.proximityClose'),
  same_area: tr('layover.proximitySameArea'),
  far: tr('layover.proximityFar'),
};

export const PRECISION_TEXT: Record<CrewSharePrecision, string> = {
  area: tr('layover.approximateArea'),
  venue: tr('layover.precisionVenue'),
  exact: tr('layover.precisionExact'),
};

const PRECISIONS: readonly CrewSharePrecision[] = ['area', 'venue', 'exact'];
const LIMITS: readonly CrewShareLimit[] = ['longest', 'crew_ends', 'boarding', 'departure'];
const PROXIMITIES: readonly CrewProximity[] = ['together', 'close', 'same_area', 'far'];

export function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
export function str(r: Record<string, unknown>, k: string): string | null {
  const v = r[k];
  return typeof v === 'string' && v.length > 0 ? v : null;
}
function pointOf(v: unknown): GeoPoint | null {
  if (!isRecord(v)) return null;
  const { lat, lng } = v as { lat?: unknown; lng?: unknown };
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}
function ringOf(v: unknown): CrewShareRing | null {
  if (!isRecord(v)) return null;
  const center = pointOf(v.center);
  const r = v.radiusMeters;
  if (!center || typeof r !== 'number' || !Number.isFinite(r) || r <= 0) return null;
  return { center, radiusMeters: r };
}

/** One share, or null when it cannot be read. Geometry is held to its rung. */
function shareOf(v: unknown): CrewShareView | null {
  if (!isRecord(v)) return null;
  const userId = str(v, 'userId');
  const label = str(v, 'label');
  const endsAt = str(v, 'endsAt');
  const precision = v.precision as CrewSharePrecision;
  if (!userId || !label || !endsAt || !PRECISIONS.includes(precision)) return null;
  const left = v.secondsRemaining;
  const proximity = PROXIMITIES.includes(v.proximity as CrewProximity) ? (v.proximity as CrewProximity) : null;
  return {
    userId, label, precision, endsAt,
    ...(typeof left === 'number' && left >= 0 && Number.isFinite(left) ? { secondsRemaining: left } : {}),
    sharedAt: str(v, 'sharedAt') ?? endsAt,
    // A point is drawn only for an exact share and a ring only for a venue
    // share. An area share never puts anything on a map, whatever arrived.
    position: precision === 'exact' ? pointOf(v.position) : null,
    ring: precision === 'venue' ? ringOf(v.ring) : null,
    proximity,
  };
}

/** Exported for tests: the whole read, fail-closed. */
export function parseCrewLocation(status: number, json: unknown): CrewLocationRead {
  const r = isRecord(json) ? json : null;
  if (status === 404 && (!r || r.available === undefined)) return { ok: true, available: false };
  const message = (r && str(r, 'message')) ?? tr('layover.crewLocationsCouldNotLoaded');
  if (status >= 500 || status === 408 || status === 429) return { ok: false, reason: 'unavailable', message }; // no answer about this traveller, unlike a refusal
  if (status < 200 || status >= 300 || !r) return { ok: false, reason: 'refused', message };
  if (r.available === false) return { ok: true, available: false };
  if (r.available !== true) return { ok: false, reason: 'refused', message: tr('layover.crewLocationsCouldNotRead') };
  if (r.inCrew === false) return { ok: true, available: true, inCrew: false };
  if (r.inCrew !== true || !Array.isArray(r.crewmates) || typeof r.crewId !== 'string') {
    return { ok: false, reason: 'refused', message: tr('layover.crewLocationsCouldNotRead') };
  }
  const crewmates: CrewmateShare[] = [];
  for (const c of r.crewmates as unknown[]) {
    const s = shareOf(c);
    if (!s || !isRecord(c)) continue;
    crewmates.push({ ...s, handle: str(c, 'handle'), name: str(c, 'name') });
  }
  const pc = isRecord(r.preciseControl) && typeof r.preciseControl.enabled === 'boolean' ? { enabled: r.preciseControl.enabled } : null;
  return {
    ok: true, available: true, inCrew: true,
    crewId: r.crewId,
    maxShareMinutes: typeof r.maxShareMinutes === 'number' && r.maxShareMinutes > 0 ? r.maxShareMinutes : 240,
    shareEndsBy: str(r, 'shareEndsBy'),
    preciseControl: pc,
    mine: r.mine === null || r.mine === undefined ? null : shareOf(r.mine),
    crewmates,
    crewmatesWithheld: str(r, 'crewmatesWithheld'),
    ...(LIMITS.includes(r.shareEndsWith as CrewShareLimit) ? { shareEndsWith: r.shareEndsWith as CrewShareLimit } : {}),
    ...(r.endsOnAirportReturn === true ? { endsOnAirportReturn: true as const } : {}),
    ...(r.acceptsMinutes === true ? { acceptsMinutes: true as const } : {}),
    ...(typeof r.lateWriteSeconds === 'number' && r.lateWriteSeconds >= 0 && Number.isFinite(r.lateWriteSeconds) ? { lateWriteSeconds: r.lateWriteSeconds } : {}),
  };
}

/**
 * Whether a change that was not confirmed may have been saved all the same: the server says so (`write_unconfirmed`), the
 * answer broke off, or it is an error from something in between. The server's own two codes below mean that it was not.
 */
export function mayHaveBeenSaved(status: number, json: Record<string, unknown> | null): boolean {
  if (status < 300 || status === 408 || (json && str(json, 'reason') === 'write_unconfirmed')) return true;
  return status >= 500 && !['degraded_unavailable', 'server_not_configured'].includes((json && str(json, 'error')) ?? '');
}

/** The window a sheet choice asks for, never past the server's ceiling. By the phone's clock: only an older server uses it. */
export function shareExpiryFor(minutes: number, nowMs: number, maxShareMinutes: number): string {
  return new Date(nowMs + Math.min(minutes, maxShareMinutes) * 60_000).toISOString();
}

import { tr } from '../i18n/index.ts';

/**
 * Layover crew location — §14 L4 "temporary location — explicit, scoped,
 * auto-expiring" (census-layover L132, L158, L166, L203, L124, L277).
 *
 *   GET    /api/airport/sessions/:id/crew/location
 *   POST   /api/airport/sessions/:id/crew/location
 *   DELETE /api/airport/sessions/:id/crew/location
 *   PUT    /api/airport/sessions/:id/crew/location/precise-control
 *
 * Its own file rather than `services/layover.ts`, whose lines are cited by the
 * census. Every call RESOLVES: a failed read is `{ ok: false }`, never "nobody
 * is sharing" — the two would draw the same empty list.
 *
 * Nothing here reads the device's position. A coordinate reaches a share only
 * because the traveller picked a place that already has one (a plan stop); the
 * layover client imports no location API (census L164).
 */
import { freshToken } from './apiToken.ts';
import {
  isRecord, str, parseCrewLocation, mayHaveBeenSaved,
  type CrewSharePrecision, type GeoPoint, type CrewLocationRead,
} from './layoverCrewLocationContract.ts';
export * from './layoverCrewLocationContract.ts';
import { answerWithin } from '../lib/answerWithin.ts';
import { lackedToken, signedInAccount } from './missingToken.ts'; import { tr } from '../i18n/index.ts';

/** Well under the card's minute between reads. Without a limit of our own, a request on Android can stay open for hours. */
export const CREW_LOCATION_ANSWER_MS = 15_000;

const apiBase = () => process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

function crewLocationUrl(sessionId: string, suffix = ''): string {
  return `${apiBase()}/api/airport/sessions/${encodeURIComponent(sessionId)}/crew/location${suffix}`;
}

/** `noAnswer`: a 401 that says nothing about the signed-in account (services/missingToken.ts). */
async function authedFetch(url: string, opts: RequestInit): Promise<{ res: Response; noAnswer: boolean }> {
  const account = signedInAccount();
  const token = await freshToken();
  if (opts.signal?.aborted) throw new Error('Nobody waits for this answer any more.'); // never send a late stop or share. i18n-ignore: caught at once and never shown
  const headers = { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  const res = await fetch(url, { ...opts, headers });
  return { res, noAnswer: lackedToken(res.status, headers, account) };
}

const UNREAD: CrewLocationRead = { ok: false, reason: 'unreachable', message: tr('layover.couldNotReachPortavaLoadCrewLocations') };

export function getCrewLocation(sessionId: string): Promise<CrewLocationRead> {
  return answerWithin(CREW_LOCATION_ANSWER_MS, async (signal) => {
    let answer: Awaited<ReturnType<typeof authedFetch>>;
    try {
      answer = await authedFetch(crewLocationUrl(sessionId), { signal });
    } catch {
      return UNREAD;
    }
    if (answer.noAnswer) return { ...UNREAD, reason: 'unavailable' };
    let json: unknown = null;
    try { json = await answer.res.json(); } catch { json = null; }
    return parseCrewLocation(answer.res.status, json);
  }, UNREAD);
}

export type CrewLocationWrite = { ok: true } | { ok: false; reason: string; message: string };

/** The server turned it away without a sign-in to check, so it did nothing. Its own text is about a header. */
const NOT_SAVED: CrewLocationWrite = { ok: false, reason: 'unavailable', message: tr('layover.couldNotCheckSignSoNothingChanged') };

/** The request may have arrived: only a new read can tell. */
const UNCONFIRMED = { ok: false, reason: 'unreachable', message: tr('layover.portavaDidNotAnswerSoMayMay') } as const;

function write(url: string, init: RequestInit): Promise<CrewLocationWrite> {
  return answerWithin(CREW_LOCATION_ANSWER_MS, (signal) => sendWrite(url, { ...init, signal }), UNCONFIRMED);
}

async function sendWrite(url: string, init: RequestInit): Promise<CrewLocationWrite> {
  let res: Response, noAnswer: boolean;
  try {
    ({ res, noAnswer } = await authedFetch(url, init));
  } catch {
    return UNCONFIRMED; // the connection can break after the request has arrived
  }
  if (noAnswer) return NOT_SAVED;
  let json: Record<string, unknown> | null = null;
  try { const j = await res.json(); json = isRecord(j) ? j : null; } catch { json = null; }
  if (res.ok && json?.ok === true) return { ok: true };
  if (mayHaveBeenSaved(res.status, json)) return json?.reason === 'write_unconfirmed' ? { ...UNCONFIRMED, message: str(json, 'message') ?? UNCONFIRMED.message } : UNCONFIRMED;
  return {
    ok: false,
    reason: (json && (str(json, 'reason') ?? str(json, 'error'))) ?? 'refused',
    message: (json && str(json, 'message')) ?? tr('layover.thatDidNotSavePleaseTryAgain'),
  };
}

export interface CrewShareInput {
  label: string;
  precision: CrewSharePrecision;
  expiresAt: string;
  /** The length itself, which the server prefers to `expiresAt`. Only for a server that says it takes it: an older one refuses the whole share. */
  minutes?: number;
  /** Only from a picked place, and never sent at area precision. */
  point?: GeoPoint | null;
}

export function shareCrewLocation(sessionId: string, input: CrewShareInput): Promise<CrewLocationWrite> {
  const body: Record<string, unknown> = { label: input.label, precision: input.precision, expiresAt: input.expiresAt, ...(input.minutes === undefined ? {} : { minutes: input.minutes }) };
  if (input.precision !== 'area' && input.point) { body.lat = input.point.lat; body.lng = input.point.lng; }
  return write(crewLocationUrl(sessionId), { method: 'POST', body: JSON.stringify(body) });
}

export function stopCrewLocation(sessionId: string): Promise<CrewLocationWrite> {
  return write(crewLocationUrl(sessionId), { method: 'DELETE' });
}

export function setCrewPreciseControl(sessionId: string, enabled: boolean): Promise<CrewLocationWrite> {
  return write(crewLocationUrl(sessionId, '/precise-control'), { method: 'PUT', body: JSON.stringify({ enabled }) });
}

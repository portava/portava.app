/**
 * §17.3 rescue — the client for POST /trips/:tripId/rescue. census-trips
 * TR318 (the SAFETY_EVENT priority applied by a surface), TR320–TR328's
 * screen half.
 *
 * The problem vocabulary and the plan are the server's. The plan names the
 * steps, who does each (the traveller, Compass, the crew), where to escalate
 * and when, and what Compass may and must not do; the client renders it and
 * adds nothing. Whether a disruption was DECLARED is the server's word too
 * (`declared.ok`) — with the kernel off it says so, and the card says so.
 */
import { isConfigured, apiBase, bearerToken } from '../shared/auth.ts';

export const RESCUE_PROBLEMS = ['missed_transport', 'hotel_issue', 'lost_crew', 'no_ride', 'travel_document', 'stranded', 'emergency'] as const;
export type RescueProblem = (typeof RESCUE_PROBLEMS)[number];

export const PROBLEM_LABEL: Record<RescueProblem, string> = {
  missed_transport: 'Missed my transport', hotel_issue: 'Problem with where I am staying', lost_crew: 'Lost the crew',
  no_ride: 'No way to get there', travel_document: 'Travel document problem', stranded: 'Stranded', emergency: 'Emergency',
};

export interface RescueStep { order: number; action: string; who: 'traveller' | 'compass' | 'crew'; detail: string }
export interface RescueEscalation { to: string; why: string; when: 'now' | 'if_unresolved' | 'if_unsafe' }
export interface RescuePlan {
  problem: RescueProblem | string;
  severity: 'minor' | 'major' | 'critical' | string;
  declare: { kind: string; severity: string; note: string };
  steps: RescueStep[];
  escalation: RescueEscalation[];
  compass: { may: string[]; mustNot: string[] };
  safeReturn: 'attach' | 'offer' | 'not_applicable' | string;
  explanation: string[];
}
export interface RescueResponse {
  tripId: string;
  plan: RescuePlan;
  declared: { ok: boolean; disruptionId: string | null; duplicate: boolean; reason: string | null; skipped: string | null };
}

export type RescueResult =
  | { state: 'ok'; response: RescueResponse }
  | { state: 'off' }
  | { state: 'unavailable'; detail: string; reason?: string };

function looksLikeRescue(b: unknown): b is RescueResponse {
  const r = b as Partial<RescueResponse> | null;
  return !!r && typeof r === 'object' && typeof r.tripId === 'string' && !!r.plan && Array.isArray(r.plan.steps) && Array.isArray(r.plan.escalation)
    && !!r.declared && typeof r.declared.ok === 'boolean';
}

export async function requestRescue(tripId: string, problem: RescueProblem): Promise<RescueResult> {
  if (!isConfigured() || !apiBase()) return { state: 'off' };
  const token = await bearerToken();
  if (!token) return { state: 'off' };
  try {
    const res = await fetch(`${apiBase()}/api/trips/${tripId}/rescue`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ problem }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string; reason?: string; message?: string } | null;
      if (res.status === 404 && (body?.error === 'feature_disabled' || body?.reason === 'FEATURE_DISABLED')) return { state: 'off' };
      return { state: 'unavailable', detail: body?.message ?? `HTTP ${res.status}`, reason: body?.reason };
    }
    const body: unknown = await res.json().catch(() => null);
    if (!looksLikeRescue(body)) return { state: 'unavailable', detail: 'unreadable response' };
    return { state: 'ok', response: body };
  } catch (e: any) {
    return { state: 'unavailable', detail: String(e?.message ?? 'network error') };
  }
}

const ESCALATE_TO: Record<string, string> = {
  airline: 'the airline', airport: 'the airport', rail_or_transit_operator: 'the train or bus company', property: 'the place where you are staying',
  embassy_consulate: 'your embassy or consulate', local_emergency: 'the local emergency number', human_support: 'the support of the company you booked with', trip_crew: 'your crew', trusted_circle: 'people you trust',
};
const ESCALATE_WHEN: Record<string, string> = { now: 'Contact', if_unresolved: 'If that does not help, contact', if_unsafe: 'If somebody is in danger, contact' };

/** Whom to contact, when and why. A target this version does not know keeps its own name. */
export function escalationLine(e: RescueEscalation): string {
  return `${ESCALATE_WHEN[e.when] ?? 'Contact'} ${ESCALATE_TO[e.to] ?? e.to.replace(/_/g, ' ')}. ${e.why}`;
}

/** Whether the trip shows the problem to the crew. Only the server knows, so a refusal of any kind says that it does not. */
export function declaredLine(r: RescueResponse): string {
  return r.declared.ok ? 'This is noted on the trip, where your crew can see it.' : 'This could not be noted on the trip. Tell your crew yourself.';
}

/**
 * Admin console (testing-mode WP-21) — the calls behind the admin screens that
 * make the in-app test loops closable without an API client:
 *
 *   hidden-gem review      /api/admin/hidden-gems/*            (PLAT-F39)
 *   local-guide approval   /api/admin/hidden-gems/guide-applications,
 *                          /api/admin/local-guides/:userId/status  (PLAT-F38)
 *   live-scope promotion   /api/admin/intel/live-scopes/*      (SEN-F06)
 *   user stamps            /api/admin/stamps/*                 (PASS-F23)
 *   airport profiles       /api/admin/airport/*                (LAY-F16)
 *
 * Every route here is admin-only on the SERVER (requireAdmin / isAdmin); the
 * screens' useRequireAdmin only keeps a non-admin from landing on them.
 *
 * Every call returns AdminApiResult: a failed read is `{ ok: false }` and the
 * screens show it as an error with a retry — never as an empty queue.
 */
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from './messagingOwnerRequest.ts';
import { adminGet, adminPost, type AdminApiResult } from './adminApi.ts';

export type { AdminApiResult };

// ── Hidden gems ───────────────────────────────────────────────────────────────

export interface PendingGem {
  id: string;
  name: string;
  category: string | null;
  city: string | null;
  country: string | null;
  sensitivity_level: string | null;
  submitted_by: string | null;
  created_at: string;
}

export interface ReportedGem {
  id: string;
  name: string;
  category: string | null;
  city: string | null;
  country: string | null;
  report_count: number;
  status: string;
  updated_at: string;
}

export type GemVerifyResult = 'approved' | 'rejected';

export async function listPendingGems(): Promise<AdminApiResult<PendingGem[]>> {
  const r = await adminGet<{ queue?: PendingGem[] }>('/api/admin/hidden-gems/pending');
  if (!r.ok) return { ok: false, error: r.error, ...(r.denied && { denied: r.denied }) };
  if (!Array.isArray(r.data?.queue)) return { ok: false, error: 'The pending-gem queue came back in a shape this build does not understand.' };
  return { ok: true, data: r.data.queue };
}

export async function listReportedGems(): Promise<AdminApiResult<ReportedGem[]>> {
  const r = await adminGet<{ gems?: ReportedGem[] }>('/api/admin/hidden-gems/reported');
  if (!r.ok) return r;
  if (!Array.isArray(r.data?.gems)) return { ok: false, error: 'The reported-gem queue came back in a shape this build does not understand.' };
  return { ok: true, data: r.data.gems };
}

/** Approve (→ active) or reject (→ hidden) a pending gem. */
export function verifyGem(gemId: string, result: GemVerifyResult, notes?: string): Promise<AdminApiResult<{ ok: boolean }>> {
  const body: Record<string, unknown> = { result };
  if (notes && notes.trim()) body.notes = notes.trim().slice(0, 500);
  return adminPost(`/api/admin/hidden-gems/${encodeURIComponent(gemId)}/verify`, body);
}

/** Uphold (gem hidden, author charged) or dismiss (gem restored) the reports on a gem. */
export function resolveGemReports(gemId: string, outcome: 'upheld' | 'dismissed', note?: string): Promise<AdminApiResult<{ ok: boolean }>> {
  const body: Record<string, unknown> = { outcome };
  if (note && note.trim()) body.note = note.trim();
  return adminPost(`/api/admin/hidden-gems/${encodeURIComponent(gemId)}/resolve-report`, body);
}

// ── Local guides ──────────────────────────────────────────────────────────────

export interface GuideApplication {
  user_id: string;
  guide_level: number;
  city_expertise: string[] | null;
  contribution_count: number;
  status: string;
  created_at: string;
}

export type GuideStatus = 'active' | 'suspended' | 'demoted';

export async function listGuideApplications(): Promise<AdminApiResult<GuideApplication[]>> {
  const r = await adminGet<{ applications?: GuideApplication[] }>('/api/admin/hidden-gems/guide-applications');
  if (!r.ok) return r;
  if (!Array.isArray(r.data?.applications)) return { ok: false, error: 'The guide applications came back in a shape this build does not understand.' };
  return { ok: true, data: r.data.applications };
}

export function setGuideStatus(userId: string, status: GuideStatus): Promise<AdminApiResult<{ ok: boolean }>> {
  return adminPost(`/api/admin/local-guides/${encodeURIComponent(userId)}/status`, { status });
}

// ── Live scopes (SEN-F06) ─────────────────────────────────────────────────────

export interface LiveScope {
  scope_key: string;
  zone_id: string | null;
  claim_type: string;
  promoted_at: string;
  expires_at: string | null;
  withdrawn_at: string | null;
  withdrawn_reason: string | null;
  note: string | null;
  state: string;
}

export async function listLiveScopes(includeInactive: boolean): Promise<AdminApiResult<LiveScope[]>> {
  const r = await adminGet<{ scopes?: LiveScope[] }>(`/api/admin/intel/live-scopes${includeInactive ? '?all=1' : ''}`);
  if (!r.ok) return r;
  if (!Array.isArray(r.data?.scopes)) return { ok: false, error: 'The live-scope list came back in a shape this build does not understand.' };
  return { ok: true, data: r.data.scopes };
}

export interface PromoteScopeInput {
  /** Empty string means the zone-less scope; the server needs it SAID as null. */
  zoneId: string;
  claimType: string;
  /** Review horizon in whole days from now. */
  horizonDays: number;
  reasoning: string;
  /** The density-gate assessment the promoter looked at, as JSON text. */
  assessmentJson: string;
  note?: string;
}

export type PromoteBody = {
  zoneId: string | null;
  claimType: string;
  expiresAt: string;
  evidence: { assessment: Record<string, unknown>; reasoning: string };
  note?: string;
};

/**
 * Build the promote body, or say what is wrong with the form. Pure, so the
 * rules the server enforces (a future horizon, provenance) are checked before
 * a request is made and are testable without a network.
 */
export function buildPromoteBody(input: PromoteScopeInput, now: Date = new Date()): { ok: true; body: PromoteBody } | { ok: false; error: string } {
  const claimType = input.claimType.trim();
  if (!claimType) return { ok: false, error: 'Claim type is required.' };
  const reasoning = input.reasoning.trim();
  if (!reasoning) return { ok: false, error: 'Say why you are promoting this scope.' };
  if (!Number.isFinite(input.horizonDays) || input.horizonDays < 1 || input.horizonDays > 90) {
    return { ok: false, error: 'The review horizon must be 1 to 90 days.' };
  }
  let assessment: unknown;
  try { assessment = JSON.parse(input.assessmentJson.trim() || '{}'); } catch { return { ok: false, error: 'The assessment is not valid JSON.' }; }
  if (!assessment || typeof assessment !== 'object' || Array.isArray(assessment)) {
    return { ok: false, error: 'The assessment must be a JSON object.' };
  }
  const zone = input.zoneId.trim();
  const body: PromoteBody = {
    zoneId: zone === '' ? null : zone,
    claimType,
    expiresAt: new Date(now.getTime() + Math.round(input.horizonDays) * 86_400_000).toISOString(),
    evidence: { assessment: assessment as Record<string, unknown>, reasoning },
  };
  if (input.note && input.note.trim()) body.note = input.note.trim();
  return { ok: true, body };
}

export function promoteLiveScope(body: PromoteBody): Promise<AdminApiResult<{ scopeKey: string; action: string; expiresAt: string }>> {
  return adminPost('/api/admin/intel/live-scopes/promote', body);
}

export function withdrawLiveScope(zoneId: string | null, claimType: string, reason: string): Promise<AdminApiResult<{ scopeKey: string; action: string }>> {
  return adminPost('/api/admin/intel/live-scopes/withdraw', { zoneId, claimType, reason });
}

// ── User stamps (PASS-F23) ────────────────────────────────────────────────────

export interface AdminUserStamp {
  id: string;
  user_id: string;
  stamp_definition_id: string;
  earned_at: string;
  city: string | null;
  country: string | null;
  source_type: string | null;
  is_revoked: boolean;
  revoked_at: string | null;
  revoked_reason: string | null;
  stamp_definitions: { slug: string; name: string; stamp_type: string } | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(s: string): boolean { return UUID_RE.test(s.trim()); }

export async function listUserStamps(userId: string): Promise<AdminApiResult<{ stamps: AdminUserStamp[]; total: number }>> {
  const owner = captureMessagingOwnerRequest();
  if (!owner || !isUuid(userId)) return { ok: false, error: 'Reopen the stamp search.' };
  const r = await adminGet<{ stamps: AdminUserStamp[]; total: number }>(`/api/admin/stamps/users/${encodeURIComponent(userId)}/stamps`, { session: { owner } });
  if (!r.ok) return r;
  const rows = r.data?.stamps;
  const total = r.data?.total;
  const optionalText = (value: unknown) => value == null || typeof value === 'string';
  // This screen asks for the default first page (100), including revoked rows.
  if (!Array.isArray(rows) || !Number.isSafeInteger(total) || rows.length !== Math.min(total, 100)
    || rows.some(row => typeof row?.id !== 'string' || !isUuid(row.id) || typeof row.user_id !== 'string'
      || row.user_id.toLowerCase() !== userId.toLowerCase() || typeof row.is_revoked !== 'boolean'
      || typeof row.earned_at !== 'string' || !Number.isFinite(Date.parse(row.earned_at))
      || ![row.city, row.country, row.revoked_reason, row.stamp_definitions?.name,
        row.stamp_definitions?.slug, row.stamp_definitions?.stamp_type].every(optionalText))
    || new Set(rows.map(row => row.id.toLowerCase())).size !== rows.length) {
    return { ok: false, error: 'Could not verify the stamp list for this person.' };
  }
  return r;
}

export interface AwardResult { awarded: boolean; reason: string; userStampId?: string }

export async function awardStamp(userId: string, definitionSlug: string, reason: string, isCurrent: () => boolean): Promise<AdminApiResult<AwardResult>> {
  const owner = captureMessagingOwnerRequest();
  if (!owner || !isCurrent()) return { ok: false, error: 'Reopen the stamp search.' };
  return adminPost('/api/admin/stamps/award', { userId, definitionSlug: definitionSlug.trim(), reason: reason.trim() }, { session: { owner, isCurrent } });
}

export async function revokeUserStamp(userStampId: string, reason: string, isCurrent: () => boolean): Promise<AdminApiResult<{ revoked: boolean; reason: string }>> {
  const owner = captureMessagingOwnerRequest();
  if (!owner || !isCurrent()) return { ok: false, error: 'Reopen the stamp search.' };
  return adminPost(`/api/admin/stamps/${encodeURIComponent(userStampId)}/revoke`, { reason: reason.trim() }, { session: { owner, isCurrent } });
}

export async function restoreUserStamp(userStampId: string, reason: string, isCurrent: () => boolean): Promise<AdminApiResult<{ restored: boolean; reason: string }>> {
  const owner = captureMessagingOwnerRequest();
  if (!owner || !isCurrent()) return { ok: false, error: 'Reopen the stamp search.' };
  return adminPost(`/api/admin/stamps/${encodeURIComponent(userStampId)}/restore`, { reason: reason.trim() }, { session: { owner, isCurrent } });
}

// ── Airport profiles and caution zones (LAY-F16) ──────────────────────────────

export interface AirportProfile {
  id: string;
  iata_code: string;
  name: string;
  city: string | null;
  country: string | null;
  country_code: string | null;
  timezone: string | null;
  lat: number | null;
  lng: number | null;
  verified: boolean | null;
}

export interface CautionZone {
  id: string;
  name: string;
  zone_type: string;
  center_lat: number;
  center_lng: number;
  radius_meters: number;
  city: string | null;
  metadata: { iata_code?: string; note?: string | null } | null;
}

export async function listAirportProfiles(): Promise<AdminApiResult<AirportProfile[]>> {
  const r = await adminGet<{ profiles?: AirportProfile[] }>('/api/admin/airport/profiles');
  if (!r.ok) return r;
  if (!Array.isArray(r.data?.profiles)) return { ok: false, error: 'The airport list came back in a shape this build does not understand.' };
  return { ok: true, data: r.data.profiles };
}

export async function listCautionZones(iata: string): Promise<AdminApiResult<CautionZone[]>> {
  const r = await adminGet<{ zones?: CautionZone[] }>(`/api/admin/airport/caution-zones?iata=${encodeURIComponent(iata.trim().toUpperCase())}`);
  if (!r.ok) return r;
  if (!Array.isArray(r.data?.zones)) return { ok: false, error: 'The caution zones came back in a shape this build does not understand.' };
  return { ok: true, data: r.data.zones };
}

export interface AirportProfileForm {
  iataCode: string; name: string; city: string; country: string; countryCode: string;
  timezone: string; lat: string; lng: string; verified: boolean;
}

export type AirportProfileBody = {
  iataCode: string; name: string; city: string; country: string; countryCode: string;
  timezone?: string; lat: number; lng: number; verified: boolean;
};

function num(s: string): number | null {
  const t = s.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Validate the airport form against the server's schema (routes/airport.ts adminProfileSchema). Pure. */
export function buildAirportProfileBody(f: AirportProfileForm): { ok: true; body: AirportProfileBody } | { ok: false; error: string } {
  const iata = f.iataCode.trim().toUpperCase();
  if (!/^[A-Z0-9]{2,4}$/.test(iata)) return { ok: false, error: 'IATA code must be 2 to 4 letters or digits.' };
  if (!f.name.trim() || !f.city.trim() || !f.country.trim()) return { ok: false, error: 'Name, city and country are required.' };
  const cc = f.countryCode.trim().toUpperCase();
  if (!cc || cc.length > 3) return { ok: false, error: 'Country code is required (2 or 3 letters).' };
  const lat = num(f.lat); const lng = num(f.lng);
  if (lat === null || lat < -90 || lat > 90) return { ok: false, error: 'Latitude must be a number from -90 to 90.' };
  if (lng === null || lng < -180 || lng > 180) return { ok: false, error: 'Longitude must be a number from -180 to 180.' };
  const body: AirportProfileBody = { iataCode: iata, name: f.name.trim(), city: f.city.trim(), country: f.country.trim(), countryCode: cc, lat, lng, verified: f.verified };
  if (f.timezone.trim()) body.timezone = f.timezone.trim();
  return { ok: true, body };
}

export function upsertAirportProfile(body: AirportProfileBody): Promise<AdminApiResult<{ ok: boolean; id: string }>> {
  return adminPost('/api/admin/airport/profiles', body);
}

export interface CautionZoneForm {
  iataCode: string; name: string; zoneType: 'safety_zone' | 'no_go_zone' | 'caution_zone';
  centerLat: string; centerLng: string; radiusMeters: string; note: string;
}

export type CautionZoneBody = {
  iataCode: string; name: string; zoneType: CautionZoneForm['zoneType'];
  centerLat: number; centerLng: number; radiusMeters: number; note?: string;
};

/** Validate the caution-zone form against routes/airport.ts cautionZoneSchema. Pure. */
export function buildCautionZoneBody(f: CautionZoneForm): { ok: true; body: CautionZoneBody } | { ok: false; error: string } {
  const iata = f.iataCode.trim().toUpperCase();
  if (iata.length < 3 || iata.length > 4) return { ok: false, error: 'Pick an airport first.' };
  if (!f.name.trim()) return { ok: false, error: 'Zone name is required.' };
  const lat = num(f.centerLat); const lng = num(f.centerLng);
  if (lat === null || lat < -90 || lat > 90) return { ok: false, error: 'Latitude must be a number from -90 to 90.' };
  if (lng === null || lng < -180 || lng > 180) return { ok: false, error: 'Longitude must be a number from -180 to 180.' };
  const radius = f.radiusMeters.trim() === '' ? 1000 : num(f.radiusMeters);
  if (radius === null || !Number.isInteger(radius) || radius < 50 || radius > 50000) return { ok: false, error: 'Radius must be a whole number of metres from 50 to 50000.' };
  const body: CautionZoneBody = { iataCode: iata, name: f.name.trim(), zoneType: f.zoneType, centerLat: lat, centerLng: lng, radiusMeters: radius };
  if (f.note.trim()) body.note = f.note.trim();
  return { ok: true, body };
}

export function createCautionZone(body: CautionZoneBody): Promise<AdminApiResult<{ ok: boolean; id: string }>> {
  return adminPost('/api/admin/airport/caution-zones', body);
}

// The active operator reviews one recovery generation. The server owns all actions.
type DeletionSession = { owner: MessagingOwnerRequest; isCurrent: () => boolean; reviewedRequestId?: string };

export interface DeletionRequest {
  /** Stable receipt identity; the profile FK may become null during erasure. */
  id: string;
  user_id: string | null;
  deletion_request_id?: string;
  can_reconcile?: boolean;
  /** An attempt that never got to the sign-in identity can be given back. An older server does not say. */
  can_release?: boolean;
  requested_at: string | null;
  scheduled_at: string | null;
  status: string;
  recovery_generation: string;
  recovery_verified: boolean;
  execution_started_at: string | null;
}

export interface DeletionStep {
  step: string;
  ok: boolean;
  count?: number;
  error?: string;
}

export interface DeletionOutcome {
  ok: boolean;
  userId: string;
  generation: string;
  deletionRequestId: string;
  stepCount: number;
  executedAt: string;
  steps: DeletionStep[];
  warnings: string[];
  /** What the finished receipt could not vouch for. Null or missing: not known. */
  marks?: string[] | null;
  /** Finished, and nothing was left open. */
  clean?: boolean;
}
/** Only an empty list says that nothing was left open. */
const nothingLeftOpen = (marks: unknown): boolean => Array.isArray(marks) && marks.length === 0;
const UNRECORDED = 'outcomes-not-recorded';
/** What to say about a finished deletion that left something open, or may have. */
export function leftOpenText(marks: unknown): string {
  if (!Array.isArray(marks)) return 'The account is permanently deleted. Whether everything was confirmed could not be read. Look under “Finished, still to check”.';
  // No list can name what an older version never wrote down.
  if (marks.length > 0 && marks.every(mark => mark === UNRECORDED)) return 'The account is permanently deleted. An older version did part of it and did not record what it left open, so no list can show it.';
  return 'The account is permanently deleted, but not everything was confirmed. Look under “Finished, still to check”.';
}

const validTime = (value: unknown): value is string =>
  typeof value === 'string' && Number.isFinite(Date.parse(value));

function validDeletionRow(row: DeletionRequest): boolean {
  return typeof row?.id === 'string' && UUID_RE.test(row.id) && row.id === row.deletion_request_id
    && typeof row.recovery_generation === 'string' && UUID_RE.test(row.recovery_generation)
    && typeof row.recovery_verified === 'boolean' && typeof row.can_reconcile === 'boolean'
    && ['pending', 'failed', 'executing'].includes(row.status)
    && (!row.can_reconcile || row.status === 'executing')
    && [undefined, false, true].includes(row.can_release) && (!row.can_release || (row.status === 'executing' && !row.can_reconcile))
    && (row.user_id === null ? row.can_reconcile : typeof row.user_id === 'string' && UUID_RE.test(row.user_id))
    && validTime(row.requested_at) && (row.scheduled_at === null || validTime(row.scheduled_at))
    && (row.execution_started_at === null || validTime(row.execution_started_at));
}

/** `switchedOff`: the server says that it deletes nobody. A server that does not say so may delete. */
export async function listDeletionRequests(session: DeletionSession): Promise<AdminApiResult<DeletionRequest[]> & { switchedOff?: boolean }> {
  const r = await adminGet<{ requests?: DeletionRequest[]; total?: number; deletion_enabled?: boolean }>('/api/admin/deletion-requests', { session });
  if (!r.ok) return r;
  const rows = r.data?.requests;
  const ids = new Set<string>(), generations = new Set<string>(), users = new Set<string>();
  if (!Array.isArray(rows) || (r.data.total !== undefined && r.data.total !== rows.length) || !rows.every(row => {
    if (!validDeletionRow(row) || ids.has(row.id) || generations.has(row.recovery_generation)
        || (row.user_id !== null && users.has(row.user_id))) return false;
    ids.add(row.id);
    generations.add(row.recovery_generation);
    if (row.user_id !== null) users.add(row.user_id);
    return true;
  })) {
    return { ok: false, error: 'The queue could not be verified. Refresh before reviewing a deletion.' };
  }
  return { ok: true, data: rows, ...(r.data.deletion_enabled === false && { switchedOff: true }) };
}

// Content cleanup also has optional, best-effort steps. Only the mandatory
// checkpoints have a fixed order. Auth may lose its acknowledgement after
// erasure, in which case the final database confirmation is authoritative.
const deletionCheckpoints = [
  'erase_account_media_events', 'erase_canonical_account_media', 'erase_account_composer_uploads',
  'erase_derived_memory', 'pseudonymise_layover_events', 'delete_layover_crew_memberships',
  'anonymise_layover_objective_sources', 'delete_layover_sessions', 'erase_sensing_credentials_and_devices',
  'erase_private_map_controls', 'confirm_account_media_empty', 'anonymise_profile',
  'confirm_account_media_before_auth', 'mark_account_state', 'prepare_auth_deletion',
  'auth_delete_user', 'mark_request_completed',
];

function verifiedSteps(receipt: DeletionOutcome): boolean {
  if (!Array.isArray(receipt.steps) || receipt.steps.length !== receipt.stepCount) return false;
  let next = 0;
  for (const s of receipt.steps) {
    if (typeof s?.step !== 'string' || !s.step.trim() || typeof s.ok !== 'boolean'
        || (s.count !== undefined && (!Number.isSafeInteger(s.count) || s.count < 0))
        || (s.error !== undefined && (typeof s.error !== 'string' || s.ok))) return false;
    if (!deletionCheckpoints.includes(s.step)) continue;
    if (s.step !== deletionCheckpoints[next] || (!s.ok && s.step !== 'auth_delete_user')) return false;
    next++;
  }
  return next === deletionCheckpoints.length && receipt.steps[receipt.steps.length - 1]?.step === 'mark_request_completed';
}

const unconfirmedReceipt = () => ({
  ok: false as const, uncertain: true, error: 'The receipt did not match this review. Check the current request before taking further action.',
});

/** Never substitute the requested identity for a missing acknowledgement. */
/** An attempt works for minutes on a full account, and waits half a minute for one that was
 * still open. Whoever started it has to hear how it ended. */
const DELETION_ANSWER_MS = 5 * 60_000;
export async function executeDeletionRequest(userId: string, generation: string, reason: string, session: DeletionSession): Promise<AdminApiResult<DeletionOutcome>> {
  const requestId = session.reviewedRequestId;
  if (!requestId || !UUID_RE.test(requestId) || !UUID_RE.test(userId) || !UUID_RE.test(generation) || !session.isCurrent()) {
    return { ok: false, error: 'Refresh the queue and review again.' };
  }
  const r = await adminPost<DeletionOutcome>(`/api/admin/deletion-requests/${encodeURIComponent(userId)}/execute`, { generation, reason }, { session, limitMs: DELETION_ANSWER_MS });
  if (!r.ok) return r;
  const receipt = r.data;
  if (receipt?.ok !== true || receipt.userId !== userId || receipt.generation !== generation
      || receipt.deletionRequestId !== requestId || !validTime(receipt.executedAt)
      || !Array.isArray(receipt.warnings) || !receipt.warnings.every(w => typeof w === 'string')
      || !verifiedSteps(receipt)) return unconfirmedReceipt();
  return { ok: true, data: { ...receipt, clean: nothingLeftOpen(receipt.marks) } };
}

/** Verify an existing dispatch result without sending another erase. An attempt that never
 * got that far is released instead: it erases nothing, and the request waits again. */
export async function reconcileDeletionRequest(requestId: string, generation: string, reason: string, session: DeletionSession): Promise<AdminApiResult<{ completed: true; clean: boolean; marks?: string[] | null } | { released: true; alreadyReleased: boolean }>> {
  const result = await adminPost<{ ok: boolean; completed: boolean; alreadyCompleted?: boolean; released?: boolean; alreadyReleased?: boolean; deletionRequestId: string; generation: string; marks?: string[] | null }>(
    `/api/admin/deletion-requests/${encodeURIComponent(requestId)}/reconcile`, { generation, reason }, { session });
  if (!result.ok) return result;
  const receipt = result.data;
  if (receipt?.ok !== true || receipt.deletionRequestId !== requestId || receipt.generation !== generation) return unconfirmedReceipt();
  if (receipt.completed === false && receipt.released === true && typeof receipt.alreadyReleased === 'boolean') return { ok: true, data: { released: true, alreadyReleased: receipt.alreadyReleased } };
  if (receipt.completed !== true || receipt.released !== undefined || typeof receipt.alreadyCompleted !== 'boolean') return unconfirmedReceipt();
  return { ok: true, data: { completed: true, clean: nothingLeftOpen(receipt.marks), marks: receipt.marks } };
}

/** Restore the selected deletion generation; malformed success is not recovery. */
export async function recoverDeletionRequest(userId: string, generation: string, reason: string, session: DeletionSession): Promise<AdminApiResult<{ recovered: true; accountStatus: string }>> {
  const r = await adminPost<{ ok: boolean; recovered: boolean; userId: string; generation: string; accountStatus: string }>(
    `/api/admin/deletion-requests/${encodeURIComponent(userId)}/recover`, { generation, reason }, { session });
  if (!r.ok) return r;
  const receipt = r.data;
  if (receipt?.ok !== true || receipt.recovered !== true || receipt.userId !== userId || receipt.generation !== generation
      || !['active', 'deactivated'].includes(receipt.accountStatus)) return unconfirmedReceipt();
  return { ok: true, data: { recovered: true, accountStatus: receipt.accountStatus } };
}

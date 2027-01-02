/**
 * Admin Users — API service layer.
 *
 * Thin typed wrappers over the user-lookup and moderation-action endpoints in
 * artifacts/api-server/src/routes/admin.ts. Every action call requires the
 * caller to have already gathered a reason (or explicitly chosen to send
 * none) — this module does not prompt; screens own the confirmation UX.
 */
import { adminGet, adminPost, type AdminApiResult } from './adminApi.ts';
import { captureMessagingOwnerRequest } from './messagingOwnerRequest.ts';
import type { ModerationReport } from './reportsAdmin.ts';

export type { AdminApiResult };

// ── Types ────────────────────────────────────────────────────────────────────

export interface AdminProfile {
  id: string;
  handle: string | null;
  username: string | null;
  name: string | null;
  display_name: string | null;
  bio: string | null;
  avatar_url: string | null;
  cover_photo_url?: string | null;
  home_city?: string | null;
  home_country?: string | null;
  role: string | null;
  verified: boolean | null;
  verification_status?: string | null;
  account_status: string | null;
  created_at: string;
  spoken_languages?: string[] | null;
  interests?: string[] | null;
}

export interface AccountStateRow {
  id?: string;
  state: string;
  reason: string | null;
  expires_at: string | null;
  set_by?: string | null;
  created_at: string;
}

export interface ModerationActionRow {
  id: string;
  action_type: string;
  reason: string | null;
  performed_by: string | null;
  created_at: string;
}

export interface UserReportRow {
  id: string;
  target_type: string;
  target_id?: string;
  reason_code: string;
  severity: string;
  status: string;
  created_at: string;
}

export interface TrustRestrictionRow {
  id: string;
  restriction_type: string;
  reason: string | null;
  lifted_at: string | null;
  created_at: string;
}

export interface UserLookupResult {
  profile: AdminProfile;
  accountStates: AccountStateRow[];
  openReports: number | null; // null: the account is your own, see `ownAccount`
  onboardingStatus: { completed: boolean; completedAt: string | null } | null;
}

export interface UserSummary {
  accessSnapshot?: {
    checkedAt: string;
    restriction: { kind: 'none' } | { kind: 'banned' | 'suspended'; until: string | null };
    interactionsRestricted: boolean;
  };
  profile: AdminProfile;
  accountStates: AccountStateRow[];
  moderationActions: ModerationActionRow[];
  reportsReceived: UserReportRow[]; ownAccount?: true; // the administrator reads their own account: reports about them are left out
  reportsFiled: UserReportRow[];
  trustRestrictions: TrustRestrictionRow[];
  blockCount: number;
  muteCount: number;
  restrictCount: number;
}

/** GET /admin/users?email=... or ?handle=... */
export function lookupUser(query: { email?: string; handle?: string }): Promise<AdminApiResult<UserLookupResult>> {
  const params = new URLSearchParams();
  if (query.email) params.set('email', query.email.trim());
  if (query.handle) params.set('handle', query.handle.trim());
  const owner = captureMessagingOwnerRequest();
  if (!owner) return Promise.resolve({ ok: false, error: 'Reopen the user search.' });
  return adminGet<UserLookupResult>(`/api/admin/users?${params}`, { session: { owner } });
}

/** GET /admin/users/:userId/summary */
export async function fetchUserSummary(userId: string): Promise<AdminApiResult<UserSummary>> {
  const owner = captureMessagingOwnerRequest();
  if (!owner || !handoffUuid(userId)) return Promise.resolve({ ok: false, error: 'Reopen the user summary.' });
  const result = await adminGet<UserSummary>(`/api/admin/users/${userId}/summary`, { session: { owner } });
  if (result.ok && !usableSummary(result.data, userId)) {
    return { ok: false, error: 'The summary is incomplete or belongs to another user. Nothing can be changed.' };
  }
  return result;
}

// ── Moderation actions ───────────────────────────────────────────────────────
//
// Every action mirrors its route's response shape 1:1 so callers don't need
// to guess the ack field name. `reason` is optional server-side for warn and
// restore, required in practice everywhere else (the screen enforces this).

const receipts = {
  'restrict': 'restricted', 'suspend': 'suspended', 'ban': 'banned', 'restore': 'restored',
  'restrict-bio': 'bioRestricted', 'restrict-messaging': 'messagingRestricted',
  'restrict-visibility': 'visibilityRestricted', 'hide-posts': 'postsHidden', 'lift-profile-restrictions': 'profileRestrictionsLifted',
} as const;
type Action = keyof typeof receipts | 'warn' | 'reactivate-profile';
type Current = () => boolean;

async function action<T extends Record<string, unknown>>(
  userId: string,
  slug: Action,
  reason: string | null,
  extra: Record<string, unknown> | undefined,
  isCurrent?: Current,
): Promise<AdminApiResult<T>> {
  const owner = captureMessagingOwnerRequest();
  if (!owner || !handoffUuid(userId) || isCurrent?.() === false) return { ok: false, error: 'Reopen the user summary.' };
  const result = await adminPost<T>(`/api/admin/users/${userId}/${slug}`, { reason, ...extra }, { session: { owner, isCurrent } });
  if (!result.ok) return result;
  const data = result.data;
  const warning = data?.action as Partial<ModerationActionRow> & { target_user_id?: string } | undefined;
  const confirmed = slug === 'warn'
    ? handoffUuid(warning?.target_user_id) === userId.toLowerCase() && warning?.action_type === 'warn'
      && warning.performed_by === owner.ownerId && warning.reason === reason && Number.isFinite(Date.parse(warning.created_at ?? ''))
    // Profile recovery has its own receipt: no `ok` flag, and a boolean replay marker.
    : slug === 'reactivate-profile'
      ? data?.reactivated === true && typeof data.alreadyReactivated === 'boolean'
      : data?.ok === true && data[receipts[slug]] === true;
  if (!confirmed || (slug === 'restore' && data?.sessionLock !== 'unlocked') || !owner.isCurrent() || isCurrent?.() === false) {
    return { ok: false, uncertain: true, error: 'Check account history before trying again.' };
  }
  return result;
}

export const warnUser = (userId: string, reason: string | null, reportId?: string, current?: Current) =>
  action<{ action: Omit<ModerationActionRow, 'id'> & { target_user_id: string } }>(userId, 'warn', reason, reportLinkFields(reportId), current);

export const restrictUser = (userId: string, reason: string, reportId?: string, current?: Current) =>
  action<{ ok: true; restricted: true }>(userId, 'restrict', reason, reportLinkFields(reportId), current);

export const suspendUser = (userId: string, reason: string, expiresAt?: string | null, reportId?: string, current?: Current) =>
  action<{ ok: true; suspended: true; sessionLock?: string }>(userId, 'suspend', reason, { ...(expiresAt ? { expires_at: expiresAt } : {}), ...reportLinkFields(reportId) }, current);

export const banUser = (userId: string, reason: string, reportId?: string, current?: Current, offence?: string) =>
  action<{ ok: true; banned: true; sessionLock?: string }>(userId, 'ban', reason, { ...reportLinkFields(reportId), ...(offence ? { offence } : {}) }, current); // what the ban is for (adminReturningAccounts.ts): it decides how somebody begins who comes back

/** The admin may restore a personally or administratively deactivated profile.
 * Bound to the initiating admin like every other action; `action` confirms the receipt. */
export async function reactivateUserProfile(userId: string, reason: string, deactivationId: string | null, current?: Current): Promise<AdminApiResult<{ reactivated: true; alreadyReactivated: boolean }>> {
  const result = await action<{ reactivated: boolean; alreadyReactivated: boolean }>(userId, 'reactivate-profile', reason, { deactivationId }, current);
  if (!result.ok) return result;
  return { ok: true, data: { reactivated: true, alreadyReactivated: result.data.alreadyReactivated } };
}

export const restoreUser = (userId: string, reason: string | null, current?: Current) =>
  action<{ ok: true; restored: true; sessionLock?: string }>(userId, 'restore', reason, undefined, current);

export const restrictBio = (userId: string, reason: string, current?: Current) =>
  action<{ ok: true; bioRestricted: true }>(userId, 'restrict-bio', reason, undefined, current);

export const restrictMessaging = (userId: string, reason: string, current?: Current) =>
  action<{ ok: true; messagingRestricted: true }>(userId, 'restrict-messaging', reason, undefined, current);

export const restrictVisibility = (userId: string, reason: string, current?: Current) =>
  action<{ ok: true; visibilityRestricted: true }>(userId, 'restrict-visibility', reason, undefined, current);

export const hidePosts = (userId: string, reason: string, current?: Current) =>
  action<{ ok: true; postsHidden: true }>(userId, 'hide-posts', reason, undefined, current);

export interface ModerationReportHandoff { userId: string; reportId: string }

function reportLinkFields(reportId: string | undefined) {
  return reportId === undefined ? undefined : { report_id: reportId };
}

function handoffUuid(value: unknown): string | null {
  return typeof value === 'string' && value.length === 36 && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase() : null;
}

export function readModerationReportHandoff(userId: unknown, reportId: unknown): ModerationReportHandoff | null {
  const user = handoffUuid(userId);
  const report = handoffUuid(reportId);
  return user && report ? { userId: user, reportId: report } : null;
}

export function reportModerationHandoff(report: ModerationReport): ModerationReportHandoff | null {
  if (report.status !== 'open' && report.status !== 'reviewing') return null;
  const recordedUser = handoffUuid(report.subject_user_id);
  if (report.subject_user_id != null && !recordedUser) return null;
  if (report.subject_type === 'user') {
    const directUser = handoffUuid(report.subject_id);
    if (!directUser || (recordedUser && recordedUser !== directUser)) return null;
    return readModerationReportHandoff(directUser, report.id);
  }
  if (!['post', 'comment', 'message', 'event', 'review', 'buddy_listing', 'media', 'story', 'highlight', 'memory', 'shared_moment'].includes(report.subject_type)) return null;
  return readModerationReportHandoff(recordedUser, report.id);
}

// Validate the fields used to render and act on a dossier. Older servers omit
// the access snapshot entirely. A partial snapshot cannot establish access.
function usableSummary(summary: UserSummary, userId: string): boolean {
  const profile = summary?.profile;
  if (handoffUuid(profile?.id) !== userId.toLowerCase()) return false;
  const text = (value: unknown) => typeof value === 'string' && value.length > 0;
  const optionalText = (value: unknown) => value == null || typeof value === 'string';
  if (![profile.name, profile.display_name, profile.username, profile.handle, profile.role, profile.account_status].every(optionalText)
    || !text(profile.created_at)) return false;
  const { accessSnapshot: access, accountStates, moderationActions, reportsReceived, reportsFiled, trustRestrictions } = summary;
  if (access !== undefined) {
    if (typeof access?.interactionsRestricted !== 'boolean' || !text(access.checkedAt)
      || !Number.isFinite(Date.parse(access.checkedAt))) return false;
    const restriction = access.restriction;
    if (restriction?.kind !== 'none' && !((restriction?.kind === 'banned' || restriction?.kind === 'suspended')
      && (restriction.until === null || text(restriction.until)))) return false;
  }
  return [summary.blockCount, summary.muteCount, summary.restrictCount].every(n => Number.isSafeInteger(n) && n >= 0)
    && Array.isArray(accountStates) && accountStates.every(row => text(row?.state) && optionalText(row.reason)
      && text(row.created_at) && optionalText(row.expires_at))
    && Array.isArray(moderationActions) && moderationActions.every(row => text(row?.id) && text(row.action_type)
      && optionalText(row.reason) && text(row.created_at))
    && [reportsReceived, reportsFiled].every(rows => Array.isArray(rows) && rows.every(row => text(row?.id)
      && text(row.reason_code) && text(row.status) && text(row.created_at)))
    && Array.isArray(trustRestrictions) && trustRestrictions.every(row => text(row?.id) && text(row.restriction_type)
      && optionalText(row.reason));
}

/** Lifts restrictBio, restrictMessaging, restrictVisibility and hidePosts together. All stays as it is until the person changes it. */
export const liftProfileRestrictions = (userId: string, reason: string | null, current?: Current) =>
  action<{ ok: true; profileRestrictionsLifted: true }>(userId, 'lift-profile-restrictions', reason, undefined, current);

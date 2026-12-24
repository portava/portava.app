/**
 * Moderation service — V-3
 *
 * Wraps POST /api/moderation/report and GET /api/moderation/reports/mine.
 * The old /api/reports endpoint (reports.ts) is left untouched.
 */
import { isSupabaseConfigured } from '../lib/supabase.ts';
import { freshToken as freshApiToken } from './apiToken.ts';
import { captureMessagingOwnerRequest, messagingOwnerToken } from './messagingOwnerRequest.ts';

function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

async function freshToken(): Promise<string | null> {
  return freshApiToken();
}

// ── Enum types ────────────────────────────────────────────────────────────────

export type ModerationSubjectType =
  | 'user'
  | 'post'
  | 'comment'
  | 'message'
  | 'event'
  | 'review'
  | 'buddy_listing'
  | 'place';

export type ModerationCategory =
  | 'impersonation'
  | 'harassment'
  | 'scam_fraud'
  | 'inappropriate_content'
  | 'safety_concern'
  | 'underage'
  | 'spam'
  | 'other';

export const MODERATION_CATEGORY_LABELS: Record<ModerationCategory, string> = {
  impersonation:         tr('ui.impersonation'),
  harassment:            tr('ui.harassmentOrBullying'),
  scam_fraud:            tr('ui.scamOrFraud'),
  inappropriate_content: tr('ui.inappropriateContent'),
  safety_concern:        tr('ui.safetyConcern'),
  underage:              tr('ui.underagePerson'),
  spam:                  tr('ui.spam'),
  other:                 tr('ui.somethingElse'),
};

export const MODERATION_SUBJECT_LABELS: Record<ModerationSubjectType, string> = {
  user:          tr('ui.user'),
  post:          tr('ui.post'),
  comment:       tr('common.comment'),
  message:       tr('ui.message'),
  event:         tr('ui.event'),
  review:        tr('ui.review'),
  buddy_listing: tr('ui.buddyListing'),
  place:         tr('ui.place'),
};

// ── Place report categories ───────────────────────────────────────────────────

import type { PlaceReportCategory } from '../types/canonicalPlace.ts'; import { tr } from '../i18n/index.ts'; import { errorCopy } from '../lib/errorCopy.ts';

/**
 * Human-readable labels for each PlaceReportCategory.
 * Used by PlaceReportSheet to render the category picker.
 *
 * Server endpoint: POST /api/moderation/report with subjectType:'place'
 * stores the report in moderation_reports (migration 2029 widens the
 * subject_type and category CHECK constraints to include place values).
 */
export const PLACE_REPORT_CATEGORY_LABELS: Record<PlaceReportCategory, string> = {
  wrong_place:        tr('ui.wrongPlace'),
  wrong_photo:        tr('ui.wrongOrMisleadingPhoto'),
  duplicate:          tr('ui.duplicateListing'),
  closed:             tr('ui.placeIsPermanentlyClosed'),
  incorrect_address:  tr('ui.incorrectAddress'),
  incorrect_category: tr('ui.incorrectCategory'),
  outdated_image:     tr('ui.outdatedImage'),
};

export type { PlaceReportCategory };

// ── Payload / result types ────────────────────────────────────────────────────

export interface SubmitModerationReportPayload {
  subjectType: ModerationSubjectType;
  subjectId:   string;
  /** For place reports use PlaceReportCategory values; for all other subject types use ModerationCategory. */
  category:    ModerationCategory | PlaceReportCategory;
  details?:    string;
  threadId?:   string;
  /** Optional photo evidence URL — used by safety_concern reports. */
  imageUrl?:   string;
}

export interface ModerationReportResult {
  ok:        boolean;
  reportId?: string;
  message?:  string;
  error?:    string;
}

export interface ModerationReport {
  id:           string;
  subject_type: ModerationSubjectType;
  category:     ModerationCategory;
  status:       'open' | 'reviewing' | 'actioned' | 'dismissed';
  created_at:   string;
}

export interface GetMyReportsResult {
  ok:       boolean;
  reports:  ModerationReport[];
  error?:   string;
}

// ── Service functions ─────────────────────────────────────────────────────────

export async function submitModerationReport(
  payload: SubmitModerationReportPayload,
  canSend: () => boolean,
): Promise<ModerationReportResult> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: tr('ui.notConfigured') };
  // Refresh can outlast the sheet. Only the original report and account
  // may initiate a POST. Once sent, wait for its own receipt.
  const owner = captureMessagingOwnerRequest();
  if (!owner || !canSend()) return { ok: false, error: tr('ui.couldNotSubmitReport') };
  const token = await messagingOwnerToken(owner);
  if (!token || !owner.isCurrent() || !canSend()) return { ok: false, error: tr('ui.couldNotSubmitReport') };

  try {
    const res = await fetch(`${apiBase()}/api/moderation/report`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: errorCopy((json as any).message, tr('ui.couldNotSubmitReport')) };
    }
    // Both a new filing (201) and an existing open report (200) carry an ID.
    if ((res.status !== 200 && res.status !== 201) ||
      typeof json?.reportId !== 'string' || !json.reportId.trim()) {
      return { ok: false, error: tr('ui.couldNotConfirmReport') };
    }
    return { ok: true, reportId: json.reportId, message: json.message };
  } catch (e: any) {
    return { ok: false, error: errorCopy(e?.message, tr('common.networkError')) };
  }
}

export async function getMyModerationReports(
  limit = 50,
): Promise<GetMyReportsResult> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, reports: [], error: tr('ui.notConfigured') };
  const token = await freshToken();
  if (!token) return { ok: false, reports: [], error: tr('ui.notAuthenticated') };

  try {
    const res = await fetch(`${apiBase()}/api/moderation/reports/mine?limit=${limit}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, reports: [], error: errorCopy((json as any).message) };
    return { ok: true, reports: (json as any).reports ?? [] };
  } catch (e: any) {
    return { ok: false, reports: [], error: errorCopy(e?.message, tr('common.networkError')) };
  }
}

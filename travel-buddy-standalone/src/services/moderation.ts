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
  | 'place' | 'media' | 'story' | 'highlight' | 'memory' | 'shared_moment';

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
  impersonation:         'Impersonation',
  harassment:            'Harassment or bullying',
  scam_fraud:            'Scam or fraud',
  inappropriate_content: 'Inappropriate content',
  safety_concern:        'Safety concern',
  underage:              'Underage person',
  spam:                  'Spam',
  other:                 'Something else',
};

export const MODERATION_SUBJECT_LABELS: Record<ModerationSubjectType, string> = {
  user:          'User',
  post:          'Post',
  comment:       'Comment',
  message:       'Message',
  event:         'Event',
  review:        'Review',
  buddy_listing: 'Buddy listing',
  place:         'Place', media: 'Photo or video', story: 'Story', highlight: 'Highlight', memory: 'Memory', shared_moment: 'Shared Moment',
};

// ── Place report categories ───────────────────────────────────────────────────

import type { PlaceReportCategory } from '../types/canonicalPlace.ts';

/**
 * Human-readable labels for each PlaceReportCategory.
 * Used by PlaceReportSheet to render the category picker.
 *
 * Server endpoint: POST /api/moderation/report with subjectType:'place'
 * stores the report in moderation_reports (migration 2029 widens the
 * subject_type and category CHECK constraints to include place values).
 */
export const PLACE_REPORT_CATEGORY_LABELS: Record<PlaceReportCategory, string> = {
  wrong_place:        'Wrong place',
  wrong_photo:        'Wrong or misleading photo',
  duplicate:          'Duplicate listing',
  closed:             'Place is permanently closed',
  incorrect_address:  'Incorrect address',
  incorrect_category: 'Incorrect category',
  outdated_image:     'Outdated image',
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
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'Not configured' };
  // Refresh can outlast the sheet. Only the original report and account
  // may initiate a POST. Once sent, wait for its own receipt.
  const owner = captureMessagingOwnerRequest();
  if (!owner || !canSend()) return { ok: false, error: 'Could not submit report' };
  const token = await messagingOwnerToken(owner);
  if (!token || !owner.isCurrent() || !canSend()) return { ok: false, error: 'Could not submit report' };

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
      return { ok: false, error: (json as any).message ?? `HTTP ${res.status}` };
    }
    // Both a new filing (201) and an existing open report (200) carry an ID.
    if ((res.status !== 200 && res.status !== 201) ||
      typeof json?.reportId !== 'string' || !json.reportId.trim()) {
      return { ok: false, error: 'Could not confirm report' };
    }
    return { ok: true, reportId: json.reportId, message: json.message };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'Network error' };
  }
}

export async function getMyModerationReports(
  limit = 50,
): Promise<GetMyReportsResult> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, reports: [], error: 'Not configured' };
  const token = await freshToken();
  if (!token) return { ok: false, reports: [], error: 'Not authenticated' };

  try {
    const res = await fetch(`${apiBase()}/api/moderation/reports/mine?limit=${limit}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, reports: [], error: (json as any).message ?? `HTTP ${res.status}` };
    return { ok: true, reports: (json as any).reports ?? [] };
  } catch (e: any) {
    return { ok: false, reports: [], error: e?.message ?? 'Network error' };
  }
}

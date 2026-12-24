import { supabase, isSupabaseConfigured } from '../lib/supabase.ts';
import { freshToken as freshApiToken } from './apiToken.ts';
import { fetchOwnedApi } from './ownedApiRequest.ts';
import type { MessagingOwnerRequest } from './messagingOwnerRequest.ts';
import { serviceFailure, thrownFailure } from './serviceFailure.ts'; import { tr } from '../i18n/index.ts';

function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

async function freshToken(): Promise<string | null> {
  return freshApiToken();
}

export type ReportReason =
  | 'harassment'
  | 'spam'
  | 'hate_speech'
  | 'violence'
  | 'impersonation'
  | 'nudity'
  | 'misinformation'
  | 'inappropriate_content'
  | 'fake_account'
  | 'other';

export const REPORT_REASON_LABELS: Record<ReportReason, string> = {
  harassment: tr('posts.harassmentOrBullying'),
  spam: tr('posts.spam'),
  hate_speech: tr('posts.hateSpeech'),
  violence: tr('posts.violence'),
  impersonation: tr('posts.impersonation'),
  nudity: tr('posts.nudity'),
  misinformation: tr('posts.misinformation'),
  inappropriate_content: tr('posts.inappropriateContent'),
  fake_account: tr('posts.fakeOrScamAccount'),
  other: tr('posts.somethingElse'),
};

export interface SubmitReportPayload {
  targetUserId: string;
  reason: ReportReason;
  details?: string;
}

interface SubmitReportBody {
  target_type: 'user';
  target_id: string;
  reason_code: string;
  reason_detail?: string;
}

export interface ReportResult {
  ok: boolean;
  /** Refused only because this account has sent too many reports for now. */
  limited?: boolean;
  data?: { reportId: string };
  error?: string;
}

/** Alias: generic "reason code" for content-level reports */
export type ReasonCode = ReportReason;

export interface ReportContentPayload {
  target_type: string;
  target_id:   string;
  reason_code: ReasonCode;
  reason_detail?: string;
}

/** Report a piece of content (message, post, etc.) to the moderation team */
export async function reportContent(payload: ReportContentPayload, session?: MessagingOwnerRequest): Promise<ReportResult> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: tr('posts.notConfigured') };
  const token = session ? null : await freshToken();
  if (!session && !token) return { ok: false, error: tr('posts.notAuthenticated') };
  try {
    const res = session ? await fetchOwnedApi('/api/reports', { owner: session, method: 'POST', body: payload })
      : await fetch(`${apiBase()}/api/reports`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, limited: res.status === 429, error: (body as any).message ?? tr('posts.failedToSubmitReport') };
    }
    const body = await res.json();
    return { ok: true, data: { reportId: body.reportId } };
  } catch (e: any) {
    return { ok: false, error: thrownFailure('reports', e) };
  }
}

export async function submitReport(payload: SubmitReportPayload): Promise<ReportResult> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: tr('posts.notConfigured') };
  const token = await freshToken();
  if (!token) return { ok: false, error: tr('posts.notAuthenticated') };

  const REASON_MAP: Record<ReportReason, string> = {
    harassment:           'harassment',
    spam:                 'spam',
    hate_speech:          'hate_speech',
    violence:             'violence',
    impersonation:        'impersonation',
    nudity:               'nudity',
    misinformation:       'misinformation',
    inappropriate_content: 'other',
    fake_account:         'other',
    other:                'other',
  };

  const body: SubmitReportBody = {
    target_type:   'user',
    target_id:     payload.targetUserId,
    reason_code:   REASON_MAP[payload.reason] ?? 'other',
    reason_detail: payload.details,
  };

  try {
    const res = await fetch(`${apiBase()}/api/reports`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      return { ok: false, error: (errBody as any).message ?? tr('posts.failedToSubmitReport') };
    }
    const respBody = await res.json();
    return { ok: true, data: { reportId: respBody.reportId } };
  } catch (e: any) {
    return { ok: false, error: thrownFailure('reports', e) };
  }
}

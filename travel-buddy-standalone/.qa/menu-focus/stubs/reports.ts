// Replaces the whole service, so the bundle holds no route that could send a real report.
import { stubResult } from './writes';
export const REPORT_REASON_LABELS = {
  harassment: 'Harassment or bullying',
  spam: 'Spam',
  hate_speech: 'Hate speech',
  violence: 'Violence',
  impersonation: 'Impersonation',
  nudity: 'Nudity',
  misinformation: 'Misinformation',
  inappropriate_content: 'Inappropriate content',
  fake_account: 'Fake or scam account',
  other: 'Something else',
};
export const submitReport = (p: any) => stubResult(p.targetUserId);
export const reportContent = async () => ({ ok: false, error: 'Not available in the fixture' });

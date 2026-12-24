import { useState } from 'react';
import { submitReport, type SubmitReportPayload } from '../services/reports.ts'; import { errorCopy } from '../lib/errorCopy.ts'; import { tr } from '../i18n/index.ts';

export function useReportUser() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function doReport(payload: SubmitReportPayload): Promise<boolean> {
    setLoading(true); setError(null);
    const res = await submitReport(payload);
    setLoading(false);
    if (res.ok) return true;
    setError(errorCopy(res.error, tr('posts.failedToSubmitReport')));
    return false;
  }

  return { doReport, loading, error };
}

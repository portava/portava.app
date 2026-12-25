/** The photos of a report, for a moderator (PrivatePhotos.tsx). */
import React from 'react';
import { PrivatePhotos } from './PrivatePhotos.tsx';
import { fetchReportPhotos } from '../../services/reportsAdmin.ts';

export function ReportPhotos({ reportId, count }: { reportId: string; count: number }) {
  return <PrivatePhotos of="report" id={reportId} count={count} load={fetchReportPhotos} />;
}

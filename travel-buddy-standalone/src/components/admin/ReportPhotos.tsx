/** The photos that a reporter sent, and those of the review they reported, for a moderator (PrivatePhotos.tsx). */
import React from 'react';
import { PrivatePhotos } from './PrivatePhotos.tsx';
import { fetchReportedReviewPhotos, fetchReportPhotos } from '../../services/reportsAdmin.ts';

export function ReportPhotos({ reportId, count }: { reportId: string; count: number }) {
  return <PrivatePhotos of="report" id={reportId} count={count} load={fetchReportPhotos} />;
}

export function ReportedReviewPhotos({ reportId, count }: { reportId: string; count: number }) {
  return <PrivatePhotos of="review" id={reportId} count={count} load={fetchReportedReviewPhotos} />;
}

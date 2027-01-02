/** The photos that a reporter sent, and those of what they reported, for a moderator (PrivatePhotos.tsx). */
import React from 'react';
import { PrivatePhotos } from './PrivatePhotos.tsx';
import { fetchReportedContentMedia, fetchReportedReviewPhotos, fetchReportPhotos } from '../../services/reportsAdmin.ts';

export function ReportPhotos({ reportId, count }: { reportId: string; count: number }) {
  return <PrivatePhotos of="report" id={reportId} count={count} load={fetchReportPhotos} />;
}

export function ReportedReviewPhotos({ reportId, count }: { reportId: string; count: number }) {
  return <PrivatePhotos of="review" id={reportId} count={count} load={fetchReportedReviewPhotos} />;
}

/** For what has a page of its own: a story, a highlight, a memory, a shared moment. */
export function ReportedContentMedia({ reportId, noun }: { reportId: string; noun: string }) {
  return <PrivatePhotos of="content" noun={noun} id={reportId} count={null} load={fetchReportedContentMedia} />;
}

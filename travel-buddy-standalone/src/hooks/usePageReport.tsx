/**
 * The report sheet of a page that empties itself. A memory goes from the screen as soon as the app is not in front, which
 * is also so while Android's photo library is open, and a Shared Moment while it is read again. The sheet therefore lies
 * outside of what goes, and the words and the photo of the report stay, also when a login cannot be renewed for a moment.
 * It ends with the account and with the page.
 */
import React, { useEffect, useState } from 'react';
import { ReportSheet, type ReportSheetProps } from '../components/ReportSheet.tsx';
import { useKeepsViewerBelow } from './useUnderShareSheet.ts';

type About = Pick<ReportSheetProps, 'subjectId' | 'subjectUserId' | 'subjectName'>;

/** `page`: changes with the account and with what the page shows. */
export function usePageReport(subjectType: ReportSheetProps['subjectType'], page: string) {
  const [open, setOpen] = useState<{ page: string; about: About } | null>(null);
  useEffect(() => () => setOpen(null), [page]);
  const about = open?.page === page ? open.about : null;
  useKeepsViewerBelow(about !== null);
  return {
    report: (next: About) => setOpen({ page, about: next }),
    sheet: about ? <ReportSheet visible onClose={() => setOpen(null)} subjectType={subjectType} {...about} /> : null,
  };
}

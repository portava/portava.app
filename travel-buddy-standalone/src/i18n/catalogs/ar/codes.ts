import type { codes as en } from '../en/codes.ts';
import type { Translation } from '../../core.ts';

export const codes: Translation<typeof en> = {
  in_progress: 'قيد التنفيذ',
  in_review: 'قيد المراجعة',
};

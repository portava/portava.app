import { foldForMatch } from '../platform/input-assistance/services/queryNormalization.ts';

const plain = (text: string): string => foldForMatch(text).replace(/[\u0640\u064b-\u065f\u0670]/g, '');

/**
 * Does one of these names hold what somebody typed into the search field of a list that the phone has already? Capitals and
 * accents do not count: people type "jose" for José, "nguyen" for Nguyễn, たろう for タロウ. Nothing typed finds everything.
 */
export function foundIn(typed: string, ...names: readonly (string | null | undefined)[]): boolean {
  const wanted = plain(typed);
  return !wanted || names.some((name) => !!name && plain(name).includes(wanted));
}

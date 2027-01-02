import { publicOwnerLink } from './publicOwnerLink.ts';
/** A public, owner-operated helpdesk. Never attach tokens, reporter data or a user ID. */
export function accountAppealContact(raw = process.env.EXPO_PUBLIC_ACCOUNT_APPEAL_URL): string | null {
  return publicOwnerLink(raw);
}

/** What to send with a request for a review, and what never to send: on every page that offers one. */
export const ACCOUNT_REVIEW_GUIDANCE = 'Include your account email or handle and any decision reference you received. Do not include your password, identity documents, or another person’s private details.';
/** Where to write while no helpdesk is configured. */
export const ACCOUNT_SUPPORT_EMAIL = 'support@portava.app';

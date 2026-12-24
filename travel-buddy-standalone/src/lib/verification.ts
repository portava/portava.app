export type VerificationStatus = 'unverified' | 'pending' | 'verified' | 'rejected' | 'expired';

export function isTravelBuddyVerified(profile?: {
  verified?: boolean;
  verificationStatus?: string | null;
} | null): boolean {
  if (!profile) return false;
  if (profile.verificationStatus === 'verified') return true;
  if (profile.verificationStatus == null && profile.verified === true) return true;
  return false;
}

export function getVerificationLabel(status?: string | null): string {
  switch (status) {
    case 'verified': return tr('auth.portavaVerified');
    case 'pending':  return tr('auth.verificationPending');
    case 'rejected': return tr('auth.verificationNeedsAttention');
    case 'expired':  return tr('auth.verificationExpired');
    default:         return tr('auth.notVerified');
  }
}

export function getVerificationOwnerPrompt(status?: string | null): string | null {
  switch (status) {
    case 'verified':  return null;
    case 'pending':   return tr('auth.verificationPending');
    case 'rejected':  return tr('auth.verificationNeedsAttention');
    case 'expired':   return tr('auth.verificationExpired');
    default:          return tr('auth.verifyYourPassport');
  }
}

import { tr } from '../i18n/index.ts';

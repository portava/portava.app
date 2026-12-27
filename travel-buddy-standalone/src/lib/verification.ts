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

/**
 * What an identity check covered: the ID, or the ID and a selfie. A finished
 * check writes `verificationLevel` (`id_verified`, `id_selfie_verified`). The other
 * levels are given by hand and say nothing about it, but the two dates do. Without
 * a level there is nothing: a verification that was taken away can leave its dates.
 */
export function checkedIdentity(profile?: {
  verificationLevel?: string | null;
  idVerifiedAt?: string | null;
  selfieVerifiedAt?: string | null;
} | null): 'id' | 'id_selfie' | null {
  const level = profile?.verificationLevel ?? 'none';
  if (level === 'id_selfie_verified') return 'id_selfie';
  if (level === 'id_verified') return 'id';
  if (level === 'none' || !profile?.idVerifiedAt) return null;
  return profile.selfieVerifiedAt ? 'id_selfie' : 'id';
}

/** The line under "Basic Verified": never more than what was checked. */
export function basicVerifiedSubtitle(checked: 'id' | 'id_selfie' | null | undefined): string {
  if (checked === 'id_selfie') return 'ID & selfie verified';
  return checked === 'id' ? 'ID verified' : 'The first verification level';
}

export function getVerificationLabel(status?: string | null): string {
  switch (status) {
    case 'verified': return 'Rumazi Verified';
    case 'pending':  return 'Verification pending';
    case 'rejected': return 'Verification needs attention';
    case 'expired':  return 'Verification expired';
    default:         return 'Not verified';
  }
}

export function getVerificationOwnerPrompt(status?: string | null): string | null {
  switch (status) {
    case 'verified':  return null;
    case 'pending':   return 'Verification pending';
    case 'rejected':  return 'Verification needs attention';
    case 'expired':   return 'Verification expired';
    default:          return 'Verify your Passport';
  }
}

import { publicStoreLink } from './publicOwnerLink.ts';

// Expo inlines these references in the app bundle. Add only reviewed, public destinations.
function privacyPolicy() {
  return publicStoreLink(process.env.EXPO_PUBLIC_PRIVACY_POLICY_URL);
}

export function privacyDestinations() {
  return {
    policy: privacyPolicy(),
    providerPolicy: publicStoreLink(process.env.EXPO_PUBLIC_IDENTITY_PROVIDER_PRIVACY_URL),
    privacyContact: publicStoreLink(process.env.EXPO_PUBLIC_PRIVACY_CONTACT_URL),
    support: publicStoreLink(process.env.EXPO_PUBLIC_SUPPORT_URL),
    accountDeletion: publicStoreLink(process.env.EXPO_PUBLIC_ACCOUNT_DELETION_URL),
  };
}

export function privacyEntryDetails() {
  return privacyPolicy()
    ? { subtitle: 'Privacy policy and identity checks', accessibilityHint: 'Learn about identity checks and open the privacy policy.' }
    : { subtitle: 'How identity checks work', accessibilityHint: 'Learn what Rumazi keeps after an identity check.' };
}

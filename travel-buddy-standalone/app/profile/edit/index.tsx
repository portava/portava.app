/**
 * Edit Profile & Settings hub — single entry point for all profile editing
 * and settings, grouped into eleven sections. Passport ivory/green aesthetic.
 */
import React from 'react';
import { router } from 'expo-router';
import {
  User, Camera, LayoutGrid, Heart, Compass, Eye, Shield,
  Bell, MapPin, Link2, KeyRound, Phone, BookMarked, Map, Globe, Radio,
} from 'lucide-react-native';
import {
  SettingsScreen, SettingsSection, SettingsRow, SettingsDivider,
} from '../../../src/components/settings/SettingsUI';
import { PP } from '../../../src/theme/passportTokens'; import { AppLanguageRow } from '../../../src/components/settings/AppLanguageLinks'; import { tr } from '../../../src/i18n/index.ts';

const ICON = 18;

export default function EditSettingsHub() {
  const go = (path: string) => () => router.push(path as any);

  return (
    <SettingsScreen title={tr('profile.editSettings')} subtitle={tr('profile.yourProfilePrivacyAccount')}>
      <SettingsSection title={tr('profile.profile')}>
        <SettingsRow
          icon={<User size={ICON} color={PP.ink} />}
          title={tr('profile.identity')}
          subtitle={tr('profile.nameUsernameBioHomeCityLanguages')}
          onPress={go('/profile/edit/identity')}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<Camera size={ICON} color={PP.ink} />}
          title={tr('profile.photosAppearance')}
          subtitle={tr('profile.profilePhotoCoverBackdrop')}
          onPress={go('/profile/edit/photos')}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<LayoutGrid size={ICON} color={PP.ink} />}
          title={tr('profile.passportLayout')}
          subtitle={tr('profile.arrangeYourPassportSections')}
          onPress={go('/profile/edit/passport-layout')}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<Heart size={ICON} color={PP.ink} />}
          title={tr('profile.aboutMe')}
          subtitle={tr('profile.interestsAndTravelStyle')}
          onPress={go('/profile/edit/about')}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<Compass size={ICON} color={PP.ink} />}
          title={tr('profile.travelProfile')}
          subtitle={tr('profile.paceBudgetPlanningStyleMeetups')}
          onPress={go('/profile/edit/travel-profile')}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<BookMarked size={ICON} color={PP.ink} />}
          title={tr('profile.passports')}
          subtitle={tr('profile.savedTripEntryVisaChecks')}
          onPress={go('/profile/edit/passports')}
        />
      </SettingsSection>

      <SettingsSection title={tr('profile.privacySafety')}>
        <SettingsRow
          icon={<Eye size={ICON} color={PP.ink} />}
          title={tr('profile.privacyVisibility')}
          subtitle={tr('profile.whoCanSeeProfileActivity')}
          onPress={go('/profile/edit/privacy')}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<Shield size={ICON} color={PP.ink} />}
          title={tr('profile.safetyVerification')}
          subtitle={tr('profile.verificationBlockedUsersEmergencyContacts')}
          onPress={go('/profile/edit/safety')}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<MapPin size={ICON} color={PP.ink} />}
          title={tr('profile.locationAvailability')}
          subtitle={tr('profile.locationSharingFindCircle')}
          onPress={go('/profile/edit/location')}
        />
        <SettingsDivider />
        {/* D4: the persistent, separate Intelligence Contributions control must be
            reachable — this is its home in the real settings hub. (The legacy
            /settings hub screen is orphaned; nothing navigates to it.) */}
        <SettingsRow
          icon={<Radio size={ICON} color={PP.ink} />}
          title={tr('profile.liveIntelContributions')}
          subtitle={tr('profile.intelligenceContributionsConsentCapture')}
          onPress={go('/settings/intel-prompts')}
        />
      </SettingsSection>

      <SettingsSection title={tr('profile.helpNavigation')}>
        <SettingsRow
          icon={<Map size={ICON} color={PP.ink} />}
          title={tr('profile.explorePortava')}
          subtitle={tr('profile.browseAllFeaturesScreensOnePlace')}
          onPress={go('/explore-portava')}
        />
      </SettingsSection>

      <SettingsSection title={tr('profile.app')}><AppLanguageRow /><SettingsDivider />
        <SettingsRow
          icon={<Globe size={ICON} color={PP.ink} />}
          title={tr('profile.contentLanguage')}
          subtitle={tr('profile.languageFeedPostTranslations')}
          onPress={go('/profile/edit/content-language')}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<Bell size={ICON} color={PP.ink} />}
          title={tr('profile.notifications')}
          subtitle={tr('profile.whatGetNotifiedAbout')}
          onPress={go('/profile/edit/notifications')}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<Phone size={ICON} color={PP.ink} />}
          title={tr('profile.calling')}
          subtitle={tr('profile.whoCanCallVideoCalls')}
          onPress={go('/profile/edit/calling')}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<Link2 size={ICON} color={PP.ink} />}
          title={tr('profile.connectedFeatures')}
          subtitle={tr('profile.telegraphRentBuddyTagsTranslation')}
          onPress={go('/profile/edit/connected')}
        />
        <SettingsDivider />
        <SettingsRow
          icon={<KeyRound size={ICON} color={PP.ink} />}
          title={tr('profile.account')}
          subtitle={tr('profile.emailDeactivateDeleteLogOut')}
          onPress={go('/profile/edit/account')}
        />
      </SettingsSection>
    </SettingsScreen>
  );
}

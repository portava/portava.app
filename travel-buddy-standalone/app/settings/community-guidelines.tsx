import React from 'react';
import { Text, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { Flag, ShieldCheck, UserX } from 'lucide-react-native';
import { SettingsScreen, SettingsSection, SettingsRow, SettingsDivider } from '../../src/components/settings/SettingsUI';
import { PP } from '../../src/theme/passportTokens';
import { space, type as t } from '../../src/theme/tokens'; import { tr } from '../../src/i18n/index.ts';

// Product guidance reflects the existing report categories and Buddy rules.
// This screen does not assert a new legal policy, retention term or service guarantee.
export default function CommunityGuidelinesScreen() {
  return (
    <SettingsScreen title={tr('legal.communityGuidelines')} subtitle={tr('legal.helpKeepTravelConnectionsRespectful')}>
      <SettingsSection title={tr('legal.respectPeopleTheirBoundaries')}>
        <Text selectable style={styles.body}>
          {tr('legal.respectSomeonesDecisionDeclineConversation')

}
        </Text>
      </SettingsSection>
      <SettingsSection title={tr('legal.shareHonestly')}>
        <Text selectable style={styles.body}>
          {tr('legal.useAccurateProfilePlaceEventService')

}
        </Text>
      </SettingsSection>
      <SettingsSection title={tr('legal.makeInformedConnections')}>
        <Text selectable style={styles.body}>
          {tr('legal.agreeMeetingPlaceRespectEveryonesConsent')

}
        </Text>
      </SettingsSection>
      <SettingsSection title={tr('legal.buddyServices')}>
        <Text selectable style={styles.body}>
          {tr('legal.buddyServicesSocialTravelCompanionship')

}
        </Text>
      </SettingsSection>
      <SettingsSection title={tr('legal.reportConcernsControlContact')}>
        <Text selectable style={styles.body}>
          {tr('legal.openMenuProfilePostMessageEventListing')


}
        </Text>
        <SettingsRow icon={<Flag size={18} color={PP.ink} />} title={tr('legal.yourReports')}
          onPress={() => router.push('/profile/edit/reports')} />
        <SettingsDivider />
        <SettingsRow icon={<UserX size={18} color={PP.ink} />} title={tr('legal.blockedUsers')}
          onPress={() => router.push('/blocked-users')} />
        <SettingsDivider />
        <SettingsRow icon={<ShieldCheck size={18} color={PP.ink} />} title={tr('legal.restrictionsAppeals')}
          onPress={() => router.push('/appeals')} />
      </SettingsSection>
    </SettingsScreen>
  );
}

const styles = StyleSheet.create({ body: { ...t.body, color: PP.ink, padding: space.lg } });

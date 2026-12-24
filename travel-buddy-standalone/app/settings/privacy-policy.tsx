import React, { useState } from 'react';
import { View, Text, ScrollView, Pressable, StyleSheet, Linking } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppHeader } from '../../src/components/ui/AppHeader';
import { VERIFICATION_KEPT, VERIFICATION_NEVER_STORED } from '../../src/lib/verificationDisclosure';
import { color, space, type as t, radius, layout } from '../../src/theme/tokens';
import { publicOwnerLink } from '../../src/lib/publicOwnerLink'; import { tr } from '../../src/i18n/index.ts';

function Paragraph({ children }: { children: React.ReactNode }) {
  return <Text selectable style={styles.body}>{children}</Text>;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" selectable style={styles.heading}>{title}</Text>
      {children}
    </View>
  );
}

export default function PrivacyInformationScreen() {
  const insets = useSafeAreaInsets();
  const [linkError, setLinkError] = useState<string | null>(null);
  // Configure only after the owner approves the published policy and operating contacts.
  const policy = publicOwnerLink(process.env.EXPO_PUBLIC_PRIVACY_POLICY_URL);
  const providerPolicy = publicOwnerLink(process.env.EXPO_PUBLIC_IDENTITY_PROVIDER_PRIVACY_URL);
  const privacyContact = publicOwnerLink(process.env.EXPO_PUBLIC_PRIVACY_CONTACT_URL);
  async function openLink(url: string) {
    setLinkError(null);
    try { await Linking.openURL(url); }
    catch { setLinkError(tr('legal.couldNotOpenLinkPleaseTryAgain')); }
  }
  function externalLink(label: string, url: string) {
    return <Pressable accessibilityRole="link" accessibilityLabel={label} style={styles.link}
      onPress={() => { void openLink(url); }}><Text style={styles.linkText}>{label}</Text></Pressable>;
  }

  function goBack() {
    if (router.canGoBack()) router.back();
    else router.replace('/settings');
  }

  return (
    <View style={styles.root}>
      <AppHeader variant="detail" title={tr('legal.privacyInformation')} onBack={goBack} />
      <ScrollView
        testID="privacy-information-content"
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + space.xxxl }]}
      >
        <View style={styles.notice}>
          <Section title={policy ? tr('legal.publishedPrivacyPolicy') : tr('legal.notApprovedPrivacyPolicy')}>
            {policy ? <>
              <Paragraph>{tr('legal.readPublishedPrivacyPolicyBelowScreen')}</Paragraph>
              {externalLink(tr('legal.readPrivacyPolicy'), policy)}
            </> : <Paragraph>
              {tr('legal.theAvailablePolicyTextDraftAwaiting')
}
            </Paragraph>}
          </Section>
        </View>
        {linkError ? <Text accessibilityRole="alert" style={styles.body}>{linkError}</Text> : null}
        {providerPolicy ? <Section title={tr('legal.verificationServicePrivacy')}>{externalLink(tr('legal.verificationServicePrivacyPolicy'), providerPolicy)}</Section> : null}
        <Section title={tr('legal.privacyContact')}>
          {privacyContact ? externalLink(tr('legal.contactAboutPrivacy'), privacyContact)
            : <Paragraph>{tr('legal.aPrivacyContactHasNotBeenSupplied')}</Paragraph>}
        </Section>

        <Section title={tr('legal.howIdentityCheckWorks')}>
          <Paragraph>
            {tr('legal.whenChooseIdentityCheckPortavaCreates')

}
          </Paragraph>
          <Paragraph>
            {tr('legal.portavaUsesCheckResultDerivedDetails')

}
          </Paragraph>
        </Section>

        <Section title={tr('legal.whatIdentityCheckNeverStores')}>
          <Paragraph>{tr('legal.portavasIdentityCheckRecordsDoNotStore')}</Paragraph>
          {VERIFICATION_NEVER_STORED.map((item) => <Paragraph key={item.label}>• {item.label}</Paragraph>)}
          <Paragraph>
            {tr('legal.thisDescribesIdentityCheckOnlyBirth')
}
          </Paragraph>
        </Section>

        <Section title={tr('legal.whatIdentityCheckKeeps')}>
          {VERIFICATION_KEPT.map((item) => <Paragraph key={item.label}>• {item.label}</Paragraph>)}
          <Paragraph>
            {tr('legal.theRecordAlsoLinksCheckAccountStores')

}
          </Paragraph>
        </Section>

        <Section title={tr('legal.deletionAndRetentionBoundaries')}>
          <Paragraph>
            {tr('legal.accountDeletionIncludesAskingVerification')

}
          </Paragraph>
          <Paragraph>
            {tr('legal.theDocumentedCleanupTargetsFailedExpired')

}
          </Paragraph>
          <Paragraph>
            {tr('legal.moderationHistorySeparateDeletingVerification')
}
          </Paragraph>
        </Section>

        {!policy ? <Section title={tr('legal.whatStillAwaitingApproval')}>
          <Paragraph>
            {tr('legal.aFullPolicyNeedsReviewedTextPublished')

}
          </Paragraph>
          <Paragraph>
            {tr('legal.noApprovedPolicySuppliedHereReading')
}
          </Paragraph>
        </Section> : null}
        {!providerPolicy ? <Paragraph>{tr('legal.theVerificationServicesPrivacyPolicy')}</Paragraph> : null}

        <Section title={tr('legal.relatedSettings')}>
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={tr('legal.privacySettings')}
            accessibilityHint={tr('legal.opensProfilePrivacyControls')}
            onPress={() => router.push('/profile/edit/privacy')}
            style={({ pressed }) => [styles.link, pressed && { opacity: layout.pressedOpacity }]}
          >
            <Text style={styles.linkText}>{tr('legal.privacySettings')}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={tr('legal.identityVerification')}
            accessibilityHint={tr('legal.opensVerificationScreenWithoutStarting')}
            onPress={() => router.push('/profile/verification')}
            style={({ pressed }) => [styles.link, pressed && { opacity: layout.pressedOpacity }]}
          >
            <Text style={styles.linkText}>{tr('legal.identityVerification')}</Text>
          </Pressable>
        </Section>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  content: { padding: space.lg, gap: space.xl, width: '100%', maxWidth: 720, alignSelf: 'center' },
  section: { gap: space.md },
  notice: {
    padding: space.lg, backgroundColor: color.paperRaised,
    borderWidth: 1, borderColor: color.deep, borderRadius: radius.md,
  },
  heading: { ...t.heading, color: color.ink },
  body: { ...t.body, color: color.ink },
  link: {
    minHeight: 48, padding: space.lg, justifyContent: 'center',
    backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md,
  },
  linkText: { ...t.bodyStrong, color: color.deep },
});

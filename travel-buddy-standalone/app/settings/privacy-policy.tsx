import React, { useState } from 'react';
import { View, Text, ScrollView, Pressable, StyleSheet, Linking } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronRight, ExternalLink } from 'lucide-react-native';
import { SettingsHeader } from '../../src/components/settings/SettingsUI.tsx';
import { VERIFICATION_KEPT, VERIFICATION_NEVER_STORED } from '../../src/lib/verificationDisclosure';
import { brand, corner, voice } from '../../src/theme/brand.ts';
import { space, radius, layout } from '../../src/theme/tokens';
import { privacyDestinations } from '../../src/lib/privacyInformation';
import { useSession } from '../../src/context/SessionContext';
function Paragraph({ children }: { children: React.ReactNode }) {
  return <Text selectable style={styles.body}>{children}</Text>;
}

function Section({ title, large, children }: { title: string; large?: boolean; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" selectable style={large ? styles.headline : styles.heading}>{title}</Text>
      {children}
    </View>
  );
}

export default function PrivacyInformationScreen() {
  const insets = useSafeAreaInsets();
  const [linkError, setLinkError] = useState<string | null>(null);
  const { isAuthed } = useSession();
  const { policy, providerPolicy, privacyContact, support, accountDeletion } = privacyDestinations();
  const showHelp = !!(support || accountDeletion);

  async function openLink(url: string) {
    setLinkError(null);
    try { await Linking.openURL(url); }
    catch { setLinkError('Could not open this link. Please try again.'); }
  }
  function externalLink(label: string, url: string) {
    return <Pressable accessibilityRole="link" accessibilityLabel={label} style={styles.link}
      onPress={() => { void openLink(url); }}><Text style={styles.linkText}>{label}</Text><ExternalLink size={19} color={brand.secondary} strokeWidth={2.2} /></Pressable>;
  }

  function goBack() {
    if (router.canGoBack()) router.back();
    else router.replace(isAuthed ? '/profile/edit' : '/(auth)/sign-in');
  }

  return (
    <View style={styles.root}>
      <SettingsHeader title="Privacy information" onBack={goBack} backLabel="Back" />
      <ScrollView
        testID="privacy-information-content"
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + space.xxxl }]}
      >
        <View style={styles.notice}>
          <Section large title={policy ? 'Privacy policy' : 'About identity checks'}>
            {policy ? <>
              <Paragraph>Read Rumazi’s privacy policy or learn how identity checks work below.</Paragraph>
              {externalLink('Read privacy policy', policy)}
            </> : <Paragraph>
              You can read how identity checks work. A full privacy policy is not available here yet.
            </Paragraph>}
          </Section>
        </View>
        {linkError ? <Text accessibilityRole="alert" style={styles.body}>{linkError}</Text> : null}
        {providerPolicy ? <Section title="Verification service privacy">{externalLink('Verification service privacy policy', providerPolicy)}</Section> : null}
        {privacyContact ? <Section title="Privacy contact">{externalLink('Contact about privacy', privacyContact)}</Section> : null}
        {showHelp ? <AccountHelp support={support} accountDeletion={accountDeletion} externalLink={externalLink} /> : null}
        <Section title="How an identity check works">
          <Paragraph>
            When you choose an identity check, Rumazi creates a session associated with your account
            and opens the verification service’s hosted flow. Document capture and any selfie check
            take place with that service.
          </Paragraph>
          <Paragraph>
            Rumazi uses the check result and the derived details below to record verification status
            and determine access to features that require a verified adult. The service’s own handling
            of your documents is separate from what Rumazi’s identity-check records keep.
          </Paragraph>
        </Section>

        <Section title="What the identity check never stores">
          <Paragraph>Rumazi leaves the following details out of your identity-check record.</Paragraph>
          {VERIFICATION_NEVER_STORED.map((item) => <Paragraph key={item.label}>• {item.label}</Paragraph>)}
          <Paragraph>
            This describes the identity check only. A birth date you enter separately in your profile
            has its own field in that profile.
          </Paragraph>
        </Section>

        <Section title="What the identity check keeps">
          {VERIFICATION_KEPT.map((item) => <Paragraph key={item.label}>• {item.label}</Paragraph>)}
          <Paragraph>
            The record also links the check to your account and stores the provider name, session
            reference, and creation, update, verification and expiry times when available. Your profile
            can also hold a verification level and verification time.
          </Paragraph>
        </Section>

        <Section title="Deletion and retention boundaries">
          <Paragraph>
            Account deletion includes asking the verification service to delete its copy before
            deleting Rumazi’s verification records. A provider request can fail. Sending a request does not confirm
            completed erasure. Request deletion in Edit &amp; Settings → Account → Delete account.
          </Paragraph>
          <Paragraph>
            The documented cleanup targets failed or expired checks older than 90 days, measured from
            their last status update. It does not target successful checks. This page does not confirm
            that cleanup has run or guarantee when a provider deletes its copy.
          </Paragraph>
          <Paragraph>
            Moderation history is separate. Deleting verification records leaves reports and moderation
            actions in place.
          </Paragraph>
        </Section>

        <Paragraph>
          Reading this information does not give consent to a new use of your data or start an identity check.
        </Paragraph>

        {isAuthed ? <Section title="Related settings">
          <Pressable
            accessibilityRole="link"
            accessibilityLabel="Privacy settings"
            accessibilityHint="Opens your profile privacy controls."
            onPress={() => router.push('/profile/edit/privacy')}
            style={({ pressed }) => [styles.link, pressed && { opacity: layout.pressedOpacity }]}
          >
            <Text style={styles.linkText}>Privacy settings</Text><ChevronRight size={20} color={brand.secondary} strokeWidth={2.2} />
          </Pressable>
          <Pressable
            accessibilityRole="link"
            accessibilityLabel="Identity verification"
            accessibilityHint="Opens the verification screen without starting a check."
            onPress={() => router.push('/profile/verification')}
            style={({ pressed }) => [styles.link, pressed && { opacity: layout.pressedOpacity }]}
          >
            <Text style={styles.linkText}>Identity verification</Text><ChevronRight size={20} color={brand.secondary} strokeWidth={2.2} />
          </Pressable>
          <Pressable
            accessibilityRole="link"
            accessibilityLabel="Account settings"
            accessibilityHint="Download your data or request account deletion."
            onPress={() => router.push('/profile/edit/account')}
            style={({ pressed }) => [styles.link, pressed && { opacity: layout.pressedOpacity }]}
          >
            <Text style={styles.linkText}>Account settings</Text><ChevronRight size={20} color={brand.secondary} strokeWidth={2.2} />
          </Pressable>
        </Section> : null}
      </ScrollView>
    </View>
  );
}

function AccountHelp({ support, accountDeletion, externalLink }: {
  support: string | null;
  accountDeletion: string | null;
  externalLink: (label: string, url: string) => React.ReactNode;
}) {
  return (
    <Section title="Account help">
      {support ? externalLink('Contact support', support) : null}
      {accountDeletion ? externalLink('Request account deletion online', accountDeletion) : null}
    </Section>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  content: { paddingHorizontal: space.xl, paddingTop: space.lg, gap: space.xxl, width: '100%', maxWidth: 720, alignSelf: 'center' },
  section: { gap: space.md },
  notice: { padding: space.xl, backgroundColor: brand.soft, borderRadius: corner.card },
  headline: { ...voice.section, color: brand.ink },
  heading: { ...voice.card, color: brand.ink },
  body: { fontSize: 16, lineHeight: 24, letterSpacing: -0.15, color: brand.ink },
  link: {
    flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56, paddingHorizontal: space.xl, paddingVertical: space.md,
    backgroundColor: brand.soft, borderRadius: radius.pill,
  },
  linkText: { ...voice.button, flex: 1, color: brand.ink },
});

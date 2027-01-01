/**
 * IntelConsentGate — the first-use Intelligence Contributions disclosure + consent
 * surface (D4).
 *
 * Shown on the Quick Signal screen when capture is enabled but the traveler has
 * not granted consent. Consent is an EXPLICIT affirmative action ("Allow & Share")
 * — never pre-checked, never implied by opening the screen or continuing. The
 * button records consent server-side (which stamps the version + timestamp); only
 * on success does the composer proceed. "Not Now" leaves without capturing.
 */
import React, { useState, useCallback } from 'react';
import { View, Text, Pressable, ActivityIndicator, StyleSheet } from 'react-native';
import * as Haptics from 'expo-haptics';
import { space, radius } from '../../theme/tokens.ts';
import { brand, voice } from '../../theme/brand.ts';
import { setIntelConsent, type IntelConsentState } from '../../services/intelConsent.ts';
import { disclosureFor } from '../../lib/sensing/consentDisclosure.ts';

export interface IntelConsentGateProps {
  onAllow: (state: IntelConsentState) => void;
  onNotNow: () => void;
  /**
   * The disclosure version the SERVER will stamp (IntelConsentState.
   * currentDisclosureVersion). The gate renders that version's exact words and
   * sends the version back with the grant; with none, or one this build has no
   * text for, it offers no Allow at all — it never shows older words.
   */
  disclosureVersion: string | null;
}

export function IntelConsentGate({ onAllow, onNotNow, disclosureVersion }: IntelConsentGateProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const disclosure = disclosureFor(disclosureVersion);

  const allow = useCallback(async () => {
    if (!disclosure) return;
    setBusy(true);
    setError(null);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    const state = await setIntelConsent(true, disclosure.version);
    setBusy(false);
    if (state && state.enabled && !state.withdrawnAt) {
      onAllow(state);
    } else {
      setError('Could not save that just now. Please try again.');
    }
  }, [onAllow, disclosure]);

  return (
    <View style={styles.card} testID="intel-consent-gate">
      {disclosure ? (
        <>
          <Text accessibilityRole="header" style={styles.title}>{disclosure.title}</Text>
          {disclosure.paragraphs.map((p) => (
            <Text key={p} style={styles.body}>{p}</Text>
          ))}
          <Text style={styles.muted}>{disclosure.footnote}</Text>
        </>
      ) : (
        <Text style={styles.body} testID="intel-consent-unknown-version">
          The terms for contributing couldn&apos;t be shown on this version of the app. Please update the app to review them.
        </Text>
      )}

      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}

      <Pressable
        testID="intel-consent-allow"
        accessibilityRole="button"
        accessibilityLabel="Allow and share"
        accessibilityState={{ disabled: busy || !disclosure, busy }}
        disabled={busy || !disclosure}
        onPress={allow}
        style={({ pressed }) => [styles.primary, pressed && !busy && styles.pressed, !disclosure && styles.primaryOff]}
      >
        {busy ? <ActivityIndicator size="small" color={brand.ink} /> : null}
        <Text style={[styles.primaryText, !disclosure && styles.primaryOffText]}>Allow &amp; Share</Text>
      </Pressable>

      <Pressable
        testID="intel-consent-notnow"
        accessibilityRole="button"
        accessibilityLabel="Not now"
        disabled={busy}
        onPress={() => { if (!busy) onNotNow(); }}
        style={({ pressed }) => [styles.ghost, pressed && !busy && styles.pressed]}
      >
        <Text style={styles.ghostText}>Not Now</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  // Terms: calm, whole, and as easy to read as a letter. Both answers are buttons of one size.
  card: { gap: space.lg },
  title: { fontSize: 32, lineHeight: 37, fontWeight: '800', letterSpacing: -1.1, color: brand.ink },
  body: { fontSize: 18, lineHeight: 27, letterSpacing: -0.2, color: brand.ink },
  muted: { fontSize: 16, lineHeight: 23, letterSpacing: -0.15, color: brand.secondary },
  error: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2, color: brand.ink, backgroundColor: brand.tint, borderRadius: 18, overflow: 'hidden', padding: space.lg },
  primary: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm, marginTop: space.sm, minHeight: 56, paddingHorizontal: space.xl, paddingVertical: space.md, borderRadius: radius.pill, backgroundColor: brand.orange },
  primaryOff: { backgroundColor: brand.line },
  primaryOffText: { color: brand.secondary },
  primaryText: { ...voice.button, fontSize: 17, color: brand.ink },
  ghost: { alignItems: 'center', justifyContent: 'center', minHeight: 56, paddingHorizontal: space.xl, paddingVertical: space.md, borderRadius: radius.pill, backgroundColor: brand.soft },
  ghostText: { ...voice.button, fontSize: 17, color: brand.ink },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
});

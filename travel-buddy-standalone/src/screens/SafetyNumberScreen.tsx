/**
 * E-2: Safety Number Screen.
 *
 * Displays the 60-digit safety number for a 1:1 E2EE thread, derived from
 * both users' Ed25519 identity public keys.
 *
 * The safety number is shown in six groups of 10 digits. If it matches on
 * both devices (compare out-of-band), the conversation is authenticated.
 *
 * Route: pushed as a modal from the E2EE thread header lock badge.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator, Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { X } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { brand, corner } from '../theme/brand.ts';
import { circle, EDGE } from '../components/circle/circleLook.ts';
import { getIdentityPublicKey } from '../lib/cryptoIdentity.ts';
import { deriveSafetyNumberForThread } from '../lib/mlsSession.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface Props {
  /** The peer's display name (shown in the header). */
  peerName: string;
  /**
   * Thread whose live MLS group the number is derived from.
   *
   * Was the peer's identity public key fetched from the server — but the MLS
   * session never used that key, so the number it produced verified nothing.
   */
  threadId: string;
  onDismiss: () => void; /** An iPhone sheet begins below the clock; everywhere else the header leaves room for it. */ belowClock?: boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Format a 60-digit string as six rows of 10 digits for readability. */
function formatSafetyNumber(raw: string): string[] {
  const cleaned = raw.replace(/\D/g, '');
  const chunks: string[] = [];
  for (let i = 0; i < cleaned.length; i += 10) {
    chunks.push(cleaned.slice(i, i + 10));
  }
  return chunks;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function SafetyNumberScreen({ peerName, threadId, onDismiss, belowClock = false }: Props) {
  const insets = useSafeAreaInsets();
  const [safetyNumber, setSafetyNumber] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Derived from the live MLS group, not from identity keys fetched from
        // the server — see deriveSafetyNumberForThread.
        const num = await deriveSafetyNumberForThread(threadId);
        if (!num) {
          setError('This conversation is not encrypted yet, so there is nothing to verify.');
          return;
        }
        if (!cancelled) setSafetyNumber(num);
      } catch (err) {
        if (!cancelled) setError('Could not compute safety number. Please try again.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [threadId]);

  const handleShare = useCallback(async () => {
    if (!safetyNumber) return;
    await Share.share({
      message: `Safety number with ${peerName} (Rumazi):\n${formatSafetyNumber(safetyNumber).join('\n')}`,
    });
  }, [safetyNumber, peerName]);

  const rows = safetyNumber ? formatSafetyNumber(safetyNumber) : [];

  return (
    <View style={[styles.container, { paddingBottom: insets.bottom + 16 }]}>
      {/* Header */}
      <View style={[styles.header, !belowClock && { paddingTop: insets.top + 16 }]}>
        <Text style={styles.title} accessibilityRole="header">Safety Number</Text>
        <Pressable accessibilityRole="button" onPress={onDismiss} accessibilityLabel="Close safety number screen" hitSlop={8}
          style={({ pressed }) => [circle.round, pressed && circle.pressed]}>
          <X size={21} strokeWidth={2.3} color={brand.ink} />
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        {/* Only with a number: without one nobody knows that the chat is encrypted, and there is nothing to compare. */}
        {rows.length > 0 ? (<>
          <Text style={styles.subtitle}>
            Your chat with <Text style={styles.peerName}>{peerName}</Text> is end-to-end encrypted.
          </Text>

          <Text style={styles.instructions}>
            Compare this number with {peerName} in person or via a trusted channel. If it matches on both devices, your conversation is private and has not been tampered with.
          </Text>
        </>) : null}

        {loading && (
          <ActivityIndicator style={styles.spinner} size="large" color={brand.ink} />
        )}

        {error && (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        {!loading && !error && rows.length > 0 && (
          <View style={styles.numberGrid} accessibilityLabel={`Safety number: ${rows.join(' ')}`}>
            {rows.map((chunk, idx) => (
              <Text key={idx} style={styles.numberRow} selectable>
                {chunk.match(/.{1,5}/g)?.join(' ') ?? chunk}
              </Text>
            ))}
          </View>
        )}

        {!loading && !error && safetyNumber && (
          <Pressable accessibilityRole="button"
            style={({ pressed }) => [circle.main, styles.shareBtn, pressed && circle.pressed]}
            onPress={handleShare}
            accessibilityLabel="Share safety number"
          >
            <Text style={circle.mainText}>Share Safety Number</Text>
          </Pressable>
        )}

        <Text style={styles.disclaimerText}>
          This number changes if either party reinstalls the app or sets up a new device. Previous messages are not affected.
        </Text>
      </ScrollView>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: brand.paper },
  header: { width: '100%', maxWidth: 560, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: EDGE, paddingTop: 16, paddingBottom: 10 },
  title: { ...circle.section, flex: 1 },
  content: { width: '100%', maxWidth: 560, alignSelf: 'center', paddingHorizontal: EDGE, paddingTop: 10, paddingBottom: 30 },
  subtitle: { fontSize: 18, lineHeight: 25, letterSpacing: -0.35, color: brand.ink, marginBottom: 10 },
  peerName: { fontWeight: '800' },
  instructions: { ...circle.words, lineHeight: 23, marginBottom: 22 },
  spinner: { marginVertical: 40 },
  errorBox: { backgroundColor: brand.soft, borderRadius: 24, padding: 20, marginBottom: 18 },
  errorText: { fontSize: 17, lineHeight: 24, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  numberGrid: { backgroundColor: brand.soft, borderRadius: corner.card, paddingVertical: 22, paddingHorizontal: 12, marginBottom: 18 },
  numberRow: {
    fontSize: 23,
    lineHeight: 34,
    fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
    letterSpacing: 2.5,
    color: brand.ink,
    textAlign: 'center',
    fontWeight: '700',
  },
  shareBtn: { marginBottom: 18 },
  disclaimerText: { ...circle.small },
});

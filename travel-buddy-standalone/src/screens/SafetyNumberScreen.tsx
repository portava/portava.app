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
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getIdentityPublicKey } from '../lib/cryptoIdentity.ts'; import { isolate, tr, withoutMarks } from '../i18n/index.ts'; import { trx } from '../i18n/rich.ts';
import { deriveSafetyNumberForThread } from '../lib/mlsSession.ts'; import { ltrText } from '../i18n/index.ts';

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
          setError(tr('safety.thisConversationNotEncryptedYetSoThere'));
          return;
        }
        if (!cancelled) setSafetyNumber(num);
      } catch (err) {
        if (!cancelled) setError(tr('safety.couldNotComputeSafetyNumberPleaseTry'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [threadId]);

  const handleShare = useCallback(async () => {
    if (!safetyNumber) return;
    await Share.share({
      message: withoutMarks([tr('system.shareSafetyNumber', { name: peerName }), ...formatSafetyNumber(safetyNumber)].join('\n')), // no invisible marks: the number is copied and compared, and digits keep their order without them
    });
  }, [safetyNumber, peerName]);

  const rows = safetyNumber ? formatSafetyNumber(safetyNumber) : [];

  return (
    <View style={[styles.container, { paddingBottom: insets.bottom + 16 }]}>
      {/* Header */}
      <View style={[styles.header, !belowClock && { paddingTop: insets.top + 16 }]}>
        <TouchableOpacity onPress={onDismiss} accessibilityLabel={tr('safety.closeSafetyNumberScreen')}>
          <Text style={styles.closeBtn}>✕</Text>
        </TouchableOpacity>
        <Text style={styles.title}>{tr('safety.safetyNumber')}</Text>
        <View style={styles.headerSpacer} />
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        {/* Only with a number: without one nobody knows that the chat is encrypted, and there is nothing to compare. */}
        {rows.length > 0 ? (<>
          <Text style={styles.subtitle}>
            {trx('safety.yourChatEndEndEncrypted', { peerName: <Text style={styles.peerName}>{isolate(peerName)}</Text> })}
          </Text>

          <Text style={styles.instructions}>
            {tr('safety.compareNumberPersonViaTrustedChannel', { peerName })}
          </Text>
        </>) : null}

        {loading && (
          <ActivityIndicator style={styles.spinner} size="large" color="#4A90E2" />
        )}

        {error && (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        {!loading && !error && rows.length > 0 && (
          <View style={styles.numberGrid} accessibilityLabel={tr('safety.safetyNumber2', { rows: rows.join(' ') })}>
            {rows.map((chunk, idx) => (
              <Text key={idx} style={styles.numberRow} selectable>
                {ltrText(chunk.match(/.{1,5}/g)?.join(' ') ?? chunk)}
              </Text>
            ))}
          </View>
        )}

        {!loading && !error && safetyNumber && (
          <TouchableOpacity
            style={styles.shareBtn}
            onPress={handleShare}
            accessibilityLabel={tr('safety.shareSafetyNumber')}
          >
            <Text style={styles.shareBtnText}>{tr('safety.shareSafetyNumber2')}</Text>
          </TouchableOpacity>
        )}

        <View style={styles.disclaimer}>
          <Text style={styles.disclaimerText}>
            {tr('safety.thisNumberChangesIfEitherPartyReinstalls')}
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E0E0E0',
  },
  closeBtn: {
    fontSize: 18,
    color: '#666',
    padding: 4,
  },
  title: {
    flex: 1,
    textAlign: 'center',
    fontSize: 17,
    fontWeight: '600',
    color: '#1A1A1A',
  },
  headerSpacer: {
    width: 26,
  },
  content: {
    padding: 24,
    alignItems: 'center',
  },
  subtitle: {
    fontSize: 16,
    color: '#333',
    textAlign: 'center',
    marginBottom: 16,
    lineHeight: 22,
  },
  peerName: {
    fontWeight: '600',
  },
  instructions: {
    fontSize: 14,
    color: '#666',
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 32,
  },
  spinner: {
    marginVertical: 32,
  },
  errorBox: {
    backgroundColor: '#FFF3F3',
    borderRadius: 8,
    padding: 16,
    marginVertical: 16,
    width: '100%',
  },
  errorText: {
    color: '#CC0000',
    fontSize: 14,
    textAlign: 'center',
  },
  numberGrid: {
    backgroundColor: '#F7F7F7',
    borderRadius: 12,
    padding: 24,
    width: '100%',
    marginBottom: 24,
  },
  numberRow: {
    fontSize: 22,
    fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
    letterSpacing: 3,
    color: '#1A1A1A',
    textAlign: 'center',
    marginVertical: 4,
    fontWeight: '500',
  },
  shareBtn: {
    backgroundColor: '#4A90E2',
    borderRadius: 10,
    paddingVertical: 14,
    paddingHorizontal: 32,
    marginBottom: 24,
  },
  shareBtnText: {
    color: '#FFF',
    fontSize: 16,
    fontWeight: '600',
  },
  disclaimer: {
    marginTop: 8,
    paddingHorizontal: 8,
  },
  disclaimerText: {
    fontSize: 12,
    color: '#999',
    textAlign: 'center',
    lineHeight: 17,
  },
});

/**
 * Owner ruling 2026-10-17 — "Allow users to unarchive conversations."
 *
 * The Unarchive action under an archived conversation in the inbox's Archived
 * section (components/TelegraphInboxScreen.tsx). The server is the authority:
 * nothing moves until POST /threads/:id/unarchive answers ok.
 *
 *   idle    → "Unarchive"
 *   pending → "Unarchiving…", busy and disabled, so it cannot be sent twice
 *   ok      → onUnarchived(threadId): the inbox draws the conversation back in
 *             its main list
 *   failed  → says it did not happen (the server's sentence when it sent one)
 *             and the action stays, for a retry
 */
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { ArchiveRestore } from 'lucide-react-native';
import { voice } from '../../../theme/brand.ts';
import { avatar, space, radius } from '../../../theme/tokens.ts';
import { useTelegraphTheme, type TelegraphPalette } from '../theme/telegraphTheme.ts';
import { errorCopy } from '../../../lib/errorCopy.ts';
import { unarchiveThread, type UnarchiveResult } from './archiveApi.ts';

const FAILED_FALLBACK = 'Could not unarchive this conversation. Please try again.';

export interface UnarchiveActionProps {
  threadId: string;
  /** Who or what the conversation is, for the accessibility label. */
  conversationName: string;
  onUnarchived: (threadId: string) => void;
  /** Test seam; the route call by default. */
  unarchive?: (threadId: string) => Promise<UnarchiveResult>;
}

export function UnarchiveAction({ threadId, conversationName, onUnarchived, unarchive = unarchiveThread }: UnarchiveActionProps) {
  const { palette, styles: s } = useTelegraphTheme(makeStyles);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function press() {
    if (pending) return;
    setPending(true);
    setFailure(null);
    const result = await unarchive(threadId).catch((): UnarchiveResult => ({ ok: false, message: null }));
    setPending(false);
    if (result.ok) { onUnarchived(threadId); return; }
    setFailure(errorCopy(result.message ?? undefined, FAILED_FALLBACK));
  }

  return (
    <View style={s.wrap}>
      <Pressable
        testID={`telegraph-unarchive-${threadId}`}
        accessibilityRole="button"
        accessibilityLabel={`Unarchive ${conversationName}`}
        accessibilityState={{ busy: pending, disabled: pending }}
        disabled={pending}
        onPress={() => { void press(); }}
        style={({ pressed }) => [s.button, pending && s.buttonPending, pressed && s.buttonPressed]}
      >
        {pending
          ? <ActivityIndicator size="small" color={palette.main} />
          : <ArchiveRestore size={18} color={palette.main} strokeWidth={2.2} />}
        <Text style={s.label}>{pending ? 'Unarchiving…' : 'Unarchive'}</Text>
      </Pressable>
      {failure ? (
        <Text
          testID={`telegraph-unarchive-failed-${threadId}`}
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={s.failure}
        >
          {failure}
        </Text>
      ) : null}
    </View>
  );
}

// The scheme's colours: Unarchive is an ordinary control, ink on a soft ground (`main` on `soft`). The failure line is
// `danger`: it did not work, and nobody's safety is concerned.
const makeStyles = (p: TelegraphPalette) => StyleSheet.create({
  // Under the row's text: TelegraphRow's padding, the avatar of an inbox row and the gap after it.
  wrap: { paddingLeft: space.xl + avatar.s56 + space.md, paddingRight: space.xl, paddingBottom: space.md, gap: space.sm },
  button: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
    backgroundColor: p.soft,
    minHeight: 44,
  },
  buttonPending: { opacity: 0.7 },
  buttonPressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  label: { ...voice.button, color: p.main, fontSize: 15, flexShrink: 1 },
  failure: { color: p.danger, fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.15 },
});

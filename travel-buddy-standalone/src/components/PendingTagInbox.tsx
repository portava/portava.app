/**
 * PendingTagInbox — the "Ask me first" inbox (census-discovery §95, lane
 * W11-X3; §81.4 routed hunk R3; DV-76; register D-W11X3-4).
 *
 * Lists the tags of you that wait for your approval (GET /api/me/tags/pending)
 * and answers each one: Approve → POST /api/tags/:id/approve; Decline → the
 * existing DELETE /api/tags/:id, which the server keeps as a suppression so the
 * same tag cannot be re-applied. A tag leaves the list only when the server
 * accepted the answer; a refused answer keeps it and says why.
 *
 * Rendered by the settings screen only when the server offers "Ask me first"
 * (tag_permission_approval_required_enabled, 3468, seeded FALSE). It decides no
 * consent: it only carries the person's own answer to the server.
 */
import React, { useState } from 'react'; import { errorCopy } from '../lib/errorCopy.ts';
import { View, Text, StyleSheet, Alert, ActivityIndicator } from 'react-native';
import { brand, voice } from '../theme/brand.ts';
import { space } from '../theme/tokens.ts';
import { PanelMessage, SettingsButton, SettingsDivider } from './settings/SettingsUI.tsx';
import {
  approvePendingTag, declinePendingTag, pendingTagLine, type PendingTag,
} from '../services/tagging.ts';

interface Props {
  tags: readonly PendingTag[];
  /** Called once the server accepted an answer, with the tag that left the inbox. */
  onAnswered: (tagId: string) => void;
}

export function PendingTagInbox({ tags, onAnswered }: Props) {
  const [busy, setBusy] = useState<string | null>(null);

  const answer = async (tag: PendingTag, approve: boolean) => {
    if (busy) return;
    setBusy(tag.id);
    const res = approve ? await approvePendingTag(tag.id) : await declinePendingTag(tag.id);
    setBusy(null);
    if (res.ok) onAnswered(tag.id);
    else Alert.alert(approve ? 'Could not approve' : 'Could not decline', errorCopy(res.error, 'Please try again.'));
  };

  // It lies on the panel of "Tag Permissions", under the choices, so each part of it begins with their divider.
  if (tags.length === 0) {
    return (
      <View testID="pending-tag-inbox-empty">
        <SettingsDivider />
        <PanelMessage>No tags are waiting for your approval.</PanelMessage>
      </View>
    );
  }

  return (
    <View testID="pending-tag-inbox">
      <SettingsDivider />
      <Text accessibilityRole="header" style={styles.heading}>Waiting for your approval</Text>
      {tags.map((t, i) => (
        <View key={t.id} testID={`pending-tag-${t.id}`}>
          {i > 0 ? <SettingsDivider /> : null}
          <View style={styles.tag}>
            <Text style={styles.line}>{pendingTagLine(t)}</Text>
            {busy === t.id ? (
              <View style={styles.sending}><ActivityIndicator accessible accessibilityLabel="Sending your answer" size="small" color={brand.ink} /></View>
            ) : (
              <View style={styles.actions}>
                <SettingsButton
                  small
                  tone="ink"
                  label="Approve"
                  onPress={() => { void answer(t, true); }}
                  disabled={busy !== null}
                  accessibilityLabel={`Approve: ${pendingTagLine(t)}`}
                  testID={`pending-tag-approve-${t.id}`}
                  style={styles.answer}
                />
                <SettingsButton
                  small
                  tone="paper"
                  label="Decline"
                  onPress={() => { void answer(t, false); }}
                  disabled={busy !== null}
                  accessibilityLabel={`Decline: ${pendingTagLine(t)}`}
                  testID={`pending-tag-decline-${t.id}`}
                  style={styles.answer}
                />
              </View>
            )}
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  heading: { ...voice.button, fontSize: 18, lineHeight: 23, fontWeight: '800', color: brand.ink, paddingHorizontal: space.lg, paddingTop: 18 },
  tag: { paddingHorizontal: space.lg, paddingVertical: 14, gap: space.md },
  line: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  answer: { flexGrow: 1, minWidth: 116 },
  /** As high as the two answers, so that the list does not move while one is sent. */
  sending: { minHeight: 44, alignItems: 'flex-start', justifyContent: 'center' },
});

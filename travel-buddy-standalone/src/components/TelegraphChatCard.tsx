/**
 * TelegraphChatCard — compact suggestion card shown in the chat tray.
 * Shows title, reason, category chip, optional location/time context,
 * and action buttons. Fails silently if any press handler throws.
 */
import React, { useState } from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { Zap, MapPin, Clock, X } from 'lucide-react-native';
import { icon } from '../theme/tokens.ts';
import { useTelegraphTheme, type TelegraphPalette } from '../features/telegraph/theme/telegraphTheme.ts';
import { pressedLook, say } from '../features/telegraph/ui/look.ts';
import { RoundButton } from '../features/telegraph/ui/RoundButton.tsx';
import type { TelegraphSuggestion } from '../services/telegraphChat.ts';

const ACTION_LABELS: Record<string, string> = {
  add_to_plan: 'Add to Plan',
  create_meetup: 'Create Meetup',
  start_time_poll: 'Start Poll',
  view_place: 'View Ideas',
};

export interface TelegraphChatCardProps {
  suggestion: TelegraphSuggestion;
  onDismiss: (id: string) => void;
  onAction: (suggestion: TelegraphSuggestion) => Promise<void>;
}

export function TelegraphChatCard({
  suggestion,
  onDismiss,
  onAction,
}: TelegraphChatCardProps) {
  const { palette, styles } = useTelegraphTheme(makeStyles);
  const [acting, setActing] = useState(false);

  const actionLabel = ACTION_LABELS[suggestion.action_type] ?? 'View';

  async function handleAction() {
    if (acting) return;
    setActing(true);
    try {
      await onAction(suggestion);
    } catch {
      // silently degrade
    } finally {
      setActing(false);
    }
  }

  return (
    <View style={styles.card}>
      {/* Header row */}
      <View style={styles.headerRow}>
        <Zap size={icon.s16} strokeWidth={2.2} color={palette.recvText} fill={palette.recvText} />
        <Text style={styles.brandLabel} numberOfLines={1}>
          <Text>Telegraph suggestion</Text>
          {suggestion.category ? <Text style={styles.kind}>{` · ${suggestion.category.charAt(0).toUpperCase()}${suggestion.category.slice(1)}`}</Text> : null}
        </Text>
        <RoundButton
          accessibilityLabel={'Dismiss ' + suggestion.title}
          disabled={acting}
          tone="plain"
          onPress={() => onDismiss(suggestion.id)}
        >
          <X size={icon.s20} strokeWidth={2.2} color={palette.mute} />
        </RoundButton>
      </View>

      {/* Title */}
      <Text style={styles.title} numberOfLines={2}>
        {suggestion.title}
      </Text>

      {/* Reason */}
      <Text style={styles.reason} numberOfLines={2}>
        {suggestion.reason}
      </Text>

      {/* Context row */}
      {(suggestion.location_context || suggestion.time_context) && (
        <View style={styles.contextRow}>
          {suggestion.location_context && (
            <View style={styles.contextItem}>
              <MapPin size={icon.s14} strokeWidth={2.2} color={palette.mute} />
              <Text style={styles.contextText} numberOfLines={1}>
                {suggestion.location_context}
              </Text>
            </View>
          )}
          {suggestion.time_context && (
            <View style={styles.contextItem}>
              <Clock size={icon.s14} strokeWidth={2.2} color={palette.mute} />
              <Text style={styles.contextText}>{suggestion.time_context}</Text>
            </View>
          )}
        </View>
      )}

      {/* Action button */}
      <Pressable
        style={({ pressed }) => [styles.actionBtn, acting && { opacity: 0.6 }, pressed && pressedLook]}
        accessibilityRole="button"
        accessibilityLabel={actionLabel}
        accessibilityState={{busy:acting, disabled:acting}}
        onPress={() => void handleAction()}
        disabled={acting}
      >
        {acting ? (
          <ActivityIndicator size="small" color={palette.mainOn} />
        ) : (
          <Text style={styles.actionLabel}>{actionLabel}</Text>
        )}
      </Pressable>
    </View>
  );
}

// census T123/T124: the scheme's palette; the Telegraph mark and the action are ordinary emphasis (ink).
const makeStyles = (p: TelegraphPalette) => StyleSheet.create({
  card: { backgroundColor: p.soft, borderRadius: 22, paddingHorizontal: 16, paddingTop: 6, paddingBottom: 14 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginRight: -10 },
  brandLabel: { ...say.small, fontWeight: '700', color: p.recvText, flex: 1 },
  kind: { fontWeight: '500', color: p.mute },
  title: { ...say.name, color: p.recvText },
  reason: { ...say.body, color: p.mute, marginTop: 3 },
  contextRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginTop: 8 },
  contextItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  contextText: { ...say.small, color: p.recvText, fontVariant: ['tabular-nums'] },
  actionBtn: { marginTop: 12, minHeight: 46, borderRadius: 23, paddingHorizontal: 20, backgroundColor: p.main, alignItems: 'center', justifyContent: 'center' },
  actionLabel: { ...say.button, color: p.mainOn },
});

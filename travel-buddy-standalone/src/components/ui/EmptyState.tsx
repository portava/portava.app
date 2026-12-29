/**
 * EmptyState — shared empty-state component used across all feeds and lists.
 * Renders a centered icon, title, description, and an optional primary action.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { color, space, radius, typography, layout, avatar } from '../../theme/tokens.ts';

interface EmptyStateProps {
  /** Lucide icon component (outline style preferred). */
  icon: LucideIcon;
  title: string;
  description?: string;
  primaryAction?: {
    label: string;
    onPress: () => void; /** Optional button fill (census-media §31.13), e.g. a darker shade where onInk on `signal` is below 4.5:1. Absent: renders exactly as before. */ fill?: string;
  };
}

export function EmptyState({ icon: Icon, title, description, primaryAction }: EmptyStateProps) {
  return (
    <View style={styles.container} accessibilityRole="none" accessibilityLabel={`${title}${description ? `. ${description}` : ''}`}>
      <View style={styles.iconWrap}>
        <Icon size={36} color={color.mute} strokeWidth={1.5} />
      </View>
      <Text style={styles.title}>{title}</Text>
      {description ? <Text style={styles.description}>{description}</Text> : null}
      {primaryAction ? (
        <Pressable
          style={({ pressed }) => (primaryAction.fill === undefined ? [styles.btn, pressed && { opacity: layout.pressedOpacity }] : [styles.btn, { backgroundColor: primaryAction.fill }, pressed && { opacity: layout.pressedOpacity }])}
          onPress={primaryAction.onPress}
          accessibilityRole="button"
          accessibilityLabel={primaryAction.label}
        >
          <Text style={styles.btnText}>{primaryAction.label}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.xl,
    paddingVertical: space.xxl,
    gap: space.sm,
  },
  iconWrap: {
    width: avatar.s72,
    height: avatar.s72,
    borderRadius: avatar.s72 / 2,
    backgroundColor: color.paper,
    borderWidth: 1,
    borderColor: color.haze,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space.sm,
  },
  title: {
    ...typography.sectionTitle,
    color: color.ink,
    letterSpacing: -0.6,
    textAlign: 'center',
  },
  description: {
    ...typography.body,
    color: color.mute,
    textAlign: 'center',
    maxWidth: 280,
  },
  btn: {
    marginTop: space.sm,
    backgroundColor: color.ink,
    minHeight: 48,
    justifyContent: 'center',
    borderRadius: radius.pill,
    paddingHorizontal: space.xl,
    paddingVertical: space.sm + 2,
  },
  btnText: {
    ...typography.button,
    color: color.onInk,
  },
});

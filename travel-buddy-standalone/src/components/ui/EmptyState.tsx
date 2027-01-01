/**
 * EmptyState — shared empty-state component used across all feeds and lists.
 * An icon on the ticket of the logo, a large title, a description, and an optional primary action. The words start at
 * the left like every headline of the app. In a wide page the block itself stands in the middle.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { brand, voice } from '../../theme/brand.ts';
import { color, typography, layout } from '../../theme/tokens.ts';
import { BlockTitle } from './BlockTitle.tsx';
import { TicketShape } from './Ticket.tsx';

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
      <View style={styles.mark}>
        <View style={StyleSheet.absoluteFill}><TicketShape width={78} height={56} tilted /></View>
        {/* In a box of its own: on web a bare drawing lies under the ticket, whatever the order here. */}
        <View><Icon size={30} color={color.ink} strokeWidth={2.1} /></View>
      </View>
      <BlockTitle>{title}</BlockTitle>
      {description ? <Text style={styles.description}>{description}</Text> : null}
      {primaryAction ? (
        <Pressable
          style={({ pressed }) => (primaryAction.fill === undefined ? [styles.btn, pressed && { opacity: layout.pressedOpacity }] : [styles.btn, { backgroundColor: primaryAction.fill }, pressed && { opacity: layout.pressedOpacity }])}
          onPress={primaryAction.onPress}
          accessibilityRole="button"
          accessibilityLabel={primaryAction.label}
        >
          <Text style={[styles.btnText, primaryAction.fill === undefined && styles.btnTextOnOrange]}>{primaryAction.label}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
    alignItems: 'flex-start',
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 36,
    gap: 10,
  },
  mark: { width: 78, height: 56, alignItems: 'center', justifyContent: 'center', marginBottom: 16 },
  description: {
    ...typography.body,
    color: color.mute,
    fontSize: 17,
    lineHeight: 25,
    letterSpacing: -0.25,
  },
  btn: {
    marginTop: 14,
    backgroundColor: brand.orange,
    minHeight: 54,
    justifyContent: 'center',
    borderRadius: 27,
    paddingHorizontal: 26,
    paddingVertical: 14,
  },
  btnText: {
    ...typography.button,
    color: color.onInk,
    ...voice.button,
  },
  // White words are too faint on the orange of the brand. A darker fill keeps them.
  btnTextOnOrange: { color: brand.ink },
});

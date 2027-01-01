/**
 * ErrorState — shared error-state component used across all feeds and lists.
 * Never surfaces raw server error text; always shows a friendly message.
 * The same block as EmptyState, in ink: something went wrong is no invitation.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { AlertTriangle } from 'lucide-react-native';
import { brand, voice } from '../../theme/brand.ts';
import { BlockTitle } from './BlockTitle.tsx';
import { TicketShape } from './Ticket.tsx';

interface ErrorStateProps {
  message: string;
  onRetry?: () => void;
  /** Read out as soon as it appears. */
  alert?: boolean;
}

export function ErrorState({ message, onRetry, alert }: ErrorStateProps) {
  return (
    <View style={styles.container} accessibilityRole="none" accessibilityLabel={`Error: ${message}`}>
      <View style={styles.mark}>
        <View style={StyleSheet.absoluteFill}><TicketShape width={78} height={56} fill={brand.ink} tilted /></View>
        <View><AlertTriangle size={28} color={brand.accent} strokeWidth={2.1} /></View>
      </View>
      <BlockTitle>Something went wrong</BlockTitle>
      <Text accessibilityRole={alert ? 'alert' : undefined} style={styles.message}>{message}</Text>
      {onRetry ? (
        <Pressable
          style={({ pressed }) => [styles.btn, pressed && styles.pressed]}
          onPress={onRetry}
          accessibilityRole="button"
          accessibilityLabel="Try again"
        >
          <Text style={styles.btnText}>Try again</Text>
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
  message: { fontSize: 17, lineHeight: 25, letterSpacing: -0.25, color: brand.secondary },
  btn: { marginTop: 14, minHeight: 54, justifyContent: 'center', borderRadius: 27, paddingHorizontal: 28, paddingVertical: 14, backgroundColor: brand.ink },
  btnText: { ...voice.button, color: brand.paper },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
});

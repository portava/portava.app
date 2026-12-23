import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { color, radius, space, type as t } from '../../theme/tokens.ts';
import type { SafeReturnSession } from '../../services/safeReturn.ts';
import { layoverRule, SAFE } from './timerLayover.ts';

const WORDS = {
  live: 'This timer belongs to your layover. It ends at your return time to the airport, so it cannot be extended.',
  over: `This timer belongs to a layover that is over, so it cannot be extended. Press "${SAFE}" to close it.`,
  unknown: 'This timer cannot be extended here until we have checked whether it belongs to a layover.',
};

/** Why a timer offers no extension, and the way to its layover. Nothing for an ordinary timer. */
export function LayoverNote({ session, disabled, onOpenLayover }: {
  session: SafeReturnSession; disabled?: boolean; onOpenLayover: (path: string) => void;
}) {
  const rule = layoverRule(session);
  if (rule === 'none') return null;
  return (
    <>
      <Text style={styles.line} accessibilityLiveRegion="polite">{WORDS[rule]}</Text>
      {rule === 'live' ? (
        <Pressable accessibilityRole="button" disabled={disabled} style={styles.button} onPress={() => onOpenLayover(`/layover/${encodeURIComponent(session.layover!.id)}`)}>
          <Text style={styles.buttonText}>Open your layover</Text>
        </Pressable>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  line: { ...t.small, color: color.mute, fontSize: 12, lineHeight: 18 },
  button: { borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.sm, alignItems: 'center' },
  buttonText: { ...t.bodyStrong, color: color.ink, fontSize: 13 },
});

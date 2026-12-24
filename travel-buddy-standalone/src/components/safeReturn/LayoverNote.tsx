import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { color, radius, space, type as t } from '../../theme/tokens.ts';
import type { SafeReturnSession } from '../../services/safeReturn.ts';
import { layoverRule, SAFE } from './timerLayover.ts'; import { tr } from '../../i18n/index.ts';

const WORDS = {
  live: tr('layover.thisTimerBelongsLayoverEndsReturnTime'),
  over: tr('layover.thisTimerBelongsLayoverOverSoCannot', { safe: SAFE }),
  unknown: tr('layover.thisTimerCannotExtendedHereUntilWe'),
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
          <Text style={styles.buttonText}>{tr('layover.openYourLayover')}</Text>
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

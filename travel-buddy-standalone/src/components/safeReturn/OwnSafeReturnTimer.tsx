/**
 * The person's own open timer, with its buttons, on a page that is not about a trip or a layover.
 *
 * It says what is known and no more: a timer that could not be read is never "no timer", and one read before is
 * kept and called that. The rules of a layover's timer are the card's (timerLayover.ts).
 */
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { color, radius, space, type as t } from '../../theme/tokens.ts';
import type { SafeReturnSession } from '../../services/safeReturn.ts';
import { useDeadlineClock } from '../../hooks/useDeadlineClock.ts';
import { ActiveSafeReturnCard, statusAt } from './ActiveSafeReturnCard.tsx';
import { layoverRule } from './timerLayover.ts';

interface Timer {
  session: SafeReturnSession | null;
  /** The last read gave no answer. */
  failed: boolean;
  /** Nothing has been answered yet. */
  reading: boolean;
  /** Whether it belongs to a layover could not be found out. */
  layoverFailed: boolean;
  refresh: () => Promise<void>;
  /** Reads the timer again and asks for its layover again. */
  recheck: () => Promise<void>;
  update: (session: SafeReturnSession | null, endedId?: string) => void;
}

export function OwnSafeReturnTimer({ timer }: { timer: Timer }) {
  const { session, failed, reading, layoverFailed, refresh, recheck, update } = timer;
  const now = useDeadlineClock([session?.timerEndAt]); // draws the heading again at the end time, as the card does itself
  const [checking, setChecking] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const checkAgain = async () => {
    setChecking(true);
    await recheck();
    if (mounted.current) setChecking(false);
  };
  const answered = (next: SafeReturnSession | null, endedId?: string) => {
    update(next, endedId);
    void refresh();
  };

  if (!session && !failed && !reading) return null;
  const running = !!session && session.status !== 'pending';
  const unsure = running && layoverFailed && layoverRule(session) === 'unknown';
  return (
    <ScrollView style={styles.area} contentContainerStyle={styles.content} testID="own-safe-return-timer">
      {session ? (
        <>
          <Text style={styles.title} accessibilityRole="header">Your own Safe Return timer</Text>
          {running && session.timerEndAt ? (
            <Text style={styles.title}>{statusAt(session, now) === 'missed' ? 'Check-in was due' : 'Check in by'} {when(session.timerEndAt)}</Text>
          ) : null}
          <ActiveSafeReturnCard key={session.id} session={session} onSessionEnded={(id) => answered(null, id)} onSessionUpdated={(next) => answered(next)} />
          {failed ? <Text style={styles.line} accessibilityLiveRegion="polite">We couldn't check this timer just now. This is what we last knew.</Text> : null}
          {failed || unsure ? <CheckAgain busy={checking} onPress={checkAgain} /> : null}
        </>
      ) : reading ? <Text style={styles.line}>Checking your current timer…</Text>
        : (
          <View style={styles.box}>
            <Text style={styles.title} accessibilityRole="alert">We couldn't check your current timer</Text>
            <Text style={styles.line}>If you started one, it may still be running and may still alert your contacts.</Text>
            <CheckAgain busy={checking} onPress={checkAgain} />
          </View>
        )}
    </ScrollView>
  );
}

function CheckAgain({ busy, onPress }: { busy: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Check timer again" accessibilityState={{ busy, disabled: busy }} disabled={busy} style={styles.button} onPress={onPress}>
      {busy ? <ActivityIndicator size="small" color={color.ink} /> : <Text style={styles.buttonText}>Check timer again</Text>}
    </Pressable>
  );
}

const when = (iso: string) => new Date(iso).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });

const styles = StyleSheet.create({
  // Leaves the page below its room when the timer needs much of it.
  area: { flexGrow: 0, maxHeight: '60%' },
  content: { paddingHorizontal: space.lg, paddingVertical: space.sm, gap: space.xs },
  box: { backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.md, gap: space.sm },
  title: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  line: { ...t.small, color: color.mute, fontSize: 12, lineHeight: 18 },
  button: { minHeight: 44, justifyContent: 'center', borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.sm, alignItems: 'center' },
  buttonText: { ...t.bodyStrong, color: color.ink, fontSize: 13 },
});

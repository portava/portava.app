/**
 * The person's own open timer, with its buttons, on a page that is not about a trip or a layover.
 *
 * It says what is known and no more: a timer that could not be read is never "no timer", and one read before is
 * kept and called that. The rules of a layover's timer are the card's (timerLayover.ts).
 */
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { brand } from '../../theme/brand.ts';
import type { SafeReturnSession } from '../../services/safeReturn.ts';
import { useDeadlineClock } from '../../hooks/useDeadlineClock.ts';
import { ActiveSafeReturnCard, statusAt } from './ActiveSafeReturnCard.tsx';
import { layoverRule } from './timerLayover.ts';
import { SafetyNotice, safety } from './safetyKit.tsx';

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
          <Text style={safety.chapter} accessibilityRole="header">Your own Safe Return timer</Text>
          {running && session.timerEndAt ? (
            <Text style={safety.strong}>{statusAt(session, now) === 'missed' ? 'Check-in was due' : 'Check in by'} {when(session.timerEndAt)}</Text>
          ) : null}
          <ActiveSafeReturnCard key={session.id} session={session} onSessionEnded={(id) => answered(null, id)} onSessionUpdated={(next) => answered(next)} />
          {failed ? <SafetyNotice polite>We couldn't check this timer just now. This is what we last knew.</SafetyNotice> : null}
          {failed || unsure ? <CheckAgain busy={checking} onPress={checkAgain} /> : null}
        </>
      ) : reading ? <View style={safety.wait}><ActivityIndicator size="small" color={brand.ink} /><Text style={safety.strong}>Checking your current timer…</Text></View>
        : (
          <View style={styles.box}>
            <Text style={safety.chapter} accessibilityRole="alert">We couldn't check your current timer</Text>
            <Text style={safety.body}>If you started one, it may still be running and may still alert your contacts.</Text>
            <CheckAgain busy={checking} onPress={checkAgain} />
          </View>
        )}
    </ScrollView>
  );
}

function CheckAgain({ busy, onPress }: { busy: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Check timer again" accessibilityState={{ busy, disabled: busy }} disabled={busy} style={({ pressed }) => [styles.button, pressed && safety.pressed]} onPress={onPress}>
      {busy ? <ActivityIndicator size="small" color={brand.paper} /> : <Text style={styles.buttonText}>Check timer again</Text>}
    </Pressable>
  );
}

const when = (iso: string) => new Date(iso).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });

const styles = StyleSheet.create({
  // Leaves the page below its room when the timer needs much of it. The rule says where the page below begins.
  area: { flexGrow: 0, maxHeight: '60%', borderBottomWidth: 2, borderBottomColor: brand.line },
  content: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 20, paddingVertical: 12, gap: 8 },
  box: { backgroundColor: brand.tint, borderRadius: 28, padding: 20, gap: 12 },
  // Its height does not change while a spinner stands in for the words.
  button: { minHeight: 44, justifyContent: 'center', borderRadius: 27, backgroundColor: brand.ink, paddingHorizontal: 22, paddingVertical: 16, alignItems: 'center' },
  buttonText: { ...StyleSheet.flatten(safety.buttonText), color: brand.paper },
});

/**
 * The person's own open timer, with its buttons, on a page that is not about a trip or a layover.
 *
 * It says what is known and no more: a timer that could not be read is never "no timer", and one read before is
 * kept and called that. The server does not say here whether a timer belongs to a layover, whose rules differ:
 * its end is the return time to the airport and cannot be moved, and it closes with the arrival there. So the
 * layover is asked, and until that is known no extension is offered.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { color, radius, space, type as t } from '../../theme/tokens.ts';
import type { SafeReturnSession } from '../../services/safeReturn.ts';
import { getActiveLayoverSession, getLayoverSafeReturnProduct, reportLayoverCheckpoint } from '../../services/layover.ts';
import { ActiveSafeReturnCard } from './ActiveSafeReturnCard.tsx';

/** A layover id, null for a timer of no layover, undefined when that is not known. */
type LayoverOf = string | null | undefined;
const LAYOVER_LIMIT_MS = 10_000;

async function readLayoverOf(timerId: string): Promise<LayoverOf> {
  const live = await getActiveLayoverSession();
  if (!live) return undefined;
  if (live.session === null) return null;
  if (!live.session?.id) return undefined;
  const product = await getLayoverSafeReturnProduct(live.session.id);
  if (product.session?.id === timerId) return live.session.id;
  return product.available || product.reason === 'layover_safe_return_disabled' ? null : undefined;
}

function useLayoverOf(session: SafeReturnSession): { layover: LayoverOf; failed: boolean; check: () => void } {
  // The layover setup names no trip and no plan item, so a timer with one is an ordinary timer.
  const ordinary = !!session.tripId || !!session.planItemId;
  const [layover, setLayover] = useState<LayoverOf>(undefined);
  const [failed, setFailed] = useState(false);
  const settled = useRef(false);
  const attempt = useRef(0);
  const check = useCallback(() => {
    if (settled.current || ordinary) return;
    const ticket = ++attempt.current;
    let limit: ReturnType<typeof setTimeout> | undefined;
    const tooLong = new Promise<undefined>(resolve => { limit = setTimeout(() => resolve(undefined), LAYOVER_LIMIT_MS); });
    void Promise.race([readLayoverOf(session.id).catch(() => undefined), tooLong]).then(answer => {
      clearTimeout(limit);
      if (ticket !== attempt.current) return;
      // A timer is tied to its layover when it is set up, so a clear answer stays true.
      settled.current = answer !== undefined;
      setFailed(answer === undefined);
      setLayover(answer);
    });
  }, [session.id, ordinary]);
  // Every new read of the timer asks once more while the answer is open.
  useEffect(() => { check(); }, [check, session]);
  useEffect(() => () => { ++attempt.current; }, []);
  return { layover: ordinary ? null : layover, failed, check };
}

interface Timer {
  session: SafeReturnSession | null;
  /** The last read gave no answer. */
  failed: boolean;
  /** Nothing has been answered yet. */
  reading: boolean;
  refresh: () => Promise<void>;
  update: (session: SafeReturnSession | null) => void;
}

export function OwnSafeReturnTimer({ timer, onAnswered }: { timer: Timer; onAnswered: () => void }) {
  const { session, failed, reading, refresh, update } = timer;
  const [checking, setChecking] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const checkAgain = async () => {
    setChecking(true);
    await refresh();
    if (mounted.current) setChecking(false);
  };
  const answered = (next: SafeReturnSession | null) => {
    update(next);
    void refresh();
    onAnswered();
  };

  if (!session && !failed && !reading) return null;
  return (
    <ScrollView style={styles.area} contentContainerStyle={styles.content} testID="own-safe-return-timer">
      {session ? <OpenTimer key={session.id} session={session} onAnswered={answered} stale={failed} checking={checking} onCheckAgain={checkAgain} />
        : reading ? <Text style={styles.line}>Checking your current timer…</Text>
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

function OpenTimer({ session, onAnswered, stale, checking, onCheckAgain }: {
  session: SafeReturnSession; onAnswered: (session: SafeReturnSession | null) => void;
  stale: boolean; checking: boolean; onCheckAgain: () => void;
}) {
  const { layover, failed, check } = useLayoverOf(session);
  const running = session.status !== 'pending';
  // One name for the arrival, so that a repeated press is not a second arrival.
  const arrival = useRef<string | null>(null);
  const arrive = async () => {
    if (!layover) return { ok: false };
    arrival.current ??= `safe-return-arrival-${Date.now()}`;
    const result = await reportLayoverCheckpoint(layover, 'AIRPORT_REENTRY', arrival.current);
    const closed = result.ok && result.safeReturn?.ok === true && result.safeReturn.closed === true;
    // A running card reports its own end. The review of a timer that was never started leaves an arrival to its page.
    if (closed && !running) onAnswered(null);
    return { ok: closed };
  };
  const unsure = running && layover === undefined && failed;
  return (
    <>
      {running && session.timerEndAt ? (
        <Text style={styles.title}>{session.status === 'missed' ? 'Check-in was due' : 'Check in by'} {when(session.timerEndAt)}</Text>
      ) : null}
      <ActiveSafeReturnCard
        session={session}
        deadlineLocked={layover !== null}
        onConfirmArrival={layover ? arrive : undefined}
        onSessionEnded={() => onAnswered(null)}
        onSessionUpdated={onAnswered}
      />
      {layover ? (
        <>
          <Text style={styles.line}>This timer belongs to your layover. It ends at your return time to the airport, so it cannot be extended.</Text>
          <Pressable accessibilityRole="button" style={styles.button} onPress={() => router.push(`/layover/${layover}` as never)}>
            <Text style={styles.buttonText}>Open your layover</Text>
          </Pressable>
        </>
      ) : null}
      {stale ? <Text style={styles.line} accessibilityLiveRegion="polite">We couldn't check this timer just now. This is what we last knew.</Text> : null}
      {unsure ? <Text style={styles.line} accessibilityLiveRegion="polite">We couldn't check whether this timer belongs to a layover, so extending it is not offered yet.</Text> : null}
      {stale || unsure ? <CheckAgain busy={checking} onPress={() => { check(); onCheckAgain(); }} /> : null}
    </>
  );
}

function CheckAgain({ busy, onPress }: { busy: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ busy, disabled: busy }} disabled={busy} style={styles.button} onPress={onPress}>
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
  button: { borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.sm, alignItems: 'center' },
  buttonText: { ...t.bodyStrong, color: color.ink, fontSize: 13 },
});

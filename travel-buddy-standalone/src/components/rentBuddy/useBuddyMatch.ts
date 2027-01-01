import { useCallback, useEffect, useRef, useState } from 'react';
import { runMatch, saveMatchPreferences, type BuddyProfile } from '../../services/rentABuddy.ts';
import { bookingErrorCopy } from '../../services/rentABuddyBookingErrors.ts';
import { describeGateRefusal, isGateRefusal, type GateRefusal } from '../../services/rentABuddyGates.ts';
import { preferencesFromQuiz, QUIZ_STEPS } from './buddyQuiz.ts';

export type BuddyMatch = BuddyProfile & { compatibilityScore: number };

/**
 * Match Me: the answers so far, and the ranked Buddies for them. A completed quiz always ends in a real outcome (ranked
 * matches, a failure that can be tried again, or an explicit "no matches" with what was captured).
 */
export function useBuddyMatch(city: string) {
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<string[]>([]);
  const [matching, setMatching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<GateRefusal | null>(null);
  const [matches, setMatches] = useState<BuddyMatch[] | null>(null);
  // An answer that comes after the city or the answers changed belongs to nobody.
  const generation = useRef(0);
  useEffect(() => () => { generation.current += 1; }, []);

  const run = useCallback(async (given: string[]) => {
    const mine = ++generation.current;
    setMatching(true); setError(null); setRefusal(null); setMatches(null);
    const prefs = preferencesFromQuiz(given);
    // Persist so these preferences inform future matching and can be
    // reviewed/edited by retaking the quiz — never just discarded on completion.
    saveMatchPreferences(prefs).catch(() => {});
    const res = await runMatch(city, prefs, 10).catch(() => ({ ok: false as const, error: 'network_error' }));
    if (mine !== generation.current) return;
    setMatching(false);
    if (!res.ok) {
      const gate = (res as { gate?: string }).gate;
      if (isGateRefusal(res.error, gate)) setRefusal(describeGateRefusal(res.error, gate));
      setError(bookingErrorCopy(res.error, 'Search failed. Please try again.'));
      return;
    }
    setMatches(res.data.results);
  }, [city]);

  return {
    step, answers, matching, error, refusal, matches,
    question: QUIZ_STEPS[step]!,
    run,
    restart: () => { generation.current += 1; setStep(0); setAnswers([]); setMatches(null); setError(null); setRefusal(null); setMatching(false); },
    /** True when that was the last question. */
    answer: (value: string): string[] | null => {
      const next = [...answers.slice(0, step), value];
      setAnswers(next);
      if (step < QUIZ_STEPS.length - 1) { setStep(step + 1); return null; }
      return next;
    },
    /** False when it was already the first question. */
    stepBack: (): boolean => { if (step === 0) return false; setStep(step - 1); return true; },
    relaxBudget: () => {
      const relaxed = answers.slice();
      relaxed[1] = 'Flexible';
      setAnswers(relaxed);
      void run(relaxed);
    },
  };
}
export type BuddyMatchState = ReturnType<typeof useBuddyMatch>;

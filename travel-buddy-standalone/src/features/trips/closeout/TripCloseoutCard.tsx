/**
 * TripCloseoutCard — §20.3 on screen. census-trips TR390: "the smallest
 * useful post-trip question set", asked, at last, by a screen.
 *
 * The questions and their two answers are the server's; the card asks them
 * in the spec's own words and records an answer through
 * POST /closeout/answers, which is RECORD_OUTCOME through the kernel. When
 * the server refuses by name — TRIP_KERNEL_UNAVAILABLE on a deployment with
 * the kernel off — the card says the answer was NOT recorded and why. When no
 * answer came, it may be recorded: the card says that it does not know and
 * asks again. It never marks a question answered on its own authority.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, ActivityIndicator, StyleSheet, Pressable } from 'react-native';
import { CheckCircle2, CloudOff, HelpCircle } from 'lucide-react-native';

import { color, space, radius, type as t, shadow } from '../../../theme/tokens.ts'; import { errorCopy } from '../../../lib/errorCopy.ts';
import {
  fetchTripCloseout, answerCloseoutQuestion, closeoutSummary, ANSWER_LABEL,
  type CloseoutRead, type CloseoutAnswer, type AnswerResult,
} from './tripCloseout.ts'; import { useFeatureFlags } from '../../../context/FeatureFlagsContext.tsx'; import { intentKey } from '../shared/tripApi.ts';

interface Props {
  tripId: string;
  /** Test seams — the real fetcher and recorder by default. */
  load?: typeof fetchTripCloseout;
  record?: typeof answerCloseoutQuestion;
}

type Outcome = { answer: CloseoutAnswer; result: AnswerResult };

export function TripCloseoutCard({ tripId, load = fetchTripCloseout, record = answerCloseoutQuestion }: Props) {
  // An answer is RECORD_OUTCOME through the kernel, and POST /closeout/answers
  // refuses every one with 503 while `trip_kernel_enabled` is off (it is off in
  // production, 2026-10-22): a completed trip showed "Yes, made it / No, skipped
  // it" and every tap printed the raw reason code and the flag's name. The card
  // is asked only while the kernel can record what the traveller answers.
  const kernelOn = useFeatureFlags().isEnabled('trip_kernel_enabled');
  const [read, setRead] = useState<CloseoutRead | undefined>(undefined);
  const [outcomes, setOutcomes] = useState<Record<string, Outcome | 'pending'>>({});

  const run = useCallback(async () => {
    setRead(undefined);
    try { setRead(await load(tripId)); }
    catch (e: any) { setRead({ state: 'unavailable', detail: String(e?.message ?? 'unexpected error') }); }
  }, [tripId, load]);
  useEffect(() => { if (kernelOn) void run(); }, [run, kernelOn]);

  const tap = useRef<Record<string, { answer: CloseoutAnswer; key: string } | undefined>>({}); // the same answer sent again after a lost reply is one answer
  const answer = useCallback(async (planId: string, a: CloseoutAnswer) => { const last = tap.current[planId]; const key = last?.answer === a ? last.key : intentKey('closeout'); tap.current[planId] = { answer: a, key };
    setOutcomes((o) => ({ ...o, [planId]: 'pending' }));
    const result = await record(tripId, planId, a, { idempotencyKey: key }); if (result.state !== 'unavailable') tap.current[planId] = undefined;
    setOutcomes((o) => ({ ...o, [planId]: { answer: a, result } }));
  }, [tripId, record]);

  if (!kernelOn) return null;
  if (read === undefined) {
    return <View style={s.wrap} testID="trip-closeout-loading"><ActivityIndicator size="small" color={color.signal} style={{ margin: space.lg }} /></View>;
  }
  if (read.state === 'off') return null;
  if (read.state === 'unavailable') {
    return (
      <View style={s.wrap} testID="trip-closeout-unavailable">
        <View style={s.row}>
          <CloudOff size={16} color={color.mute} />
          <View style={{ flex: 1 }}>
            <Text style={s.title}>Closeout unavailable</Text>
            <Text style={s.detail}>Nothing was asked and nothing is answered. {errorCopy(read.detail, '')}</Text>
          </View>
        </View>
      </View>
    );
  }

  const c = read.closeout;
  return (
    <View style={s.wrap} testID="trip-closeout-card">
      <View style={s.row}>
        <HelpCircle size={16} color={color.deep} />
        <View style={{ flex: 1 }}>
          <Text style={s.title}>{c.questions.length === 0 ? 'Nothing left to confirm' : c.questions.length === 1 ? 'One thing to confirm' : `${c.questions.length} things to confirm`}</Text>
          {closeoutSummary(c) ? <Text style={s.detail}>{closeoutSummary(c)}</Text> : null}
        </View>
      </View>
      {c.questions.map((q) => {
        const o = outcomes[q.planId];
        const noReply = o !== undefined && o !== 'pending' && o.result.state === 'unavailable'; const newer = o !== undefined && o !== 'pending' && o.result.state === 'recorded' && o.result.answer !== o.answer ? o.result.answer : null;
        return (
          <View key={q.planId} style={s.question} testID={`trip-closeout-question-${q.planId}`}>
            <Text style={s.questionText}>{q.question}</Text>
            {o === undefined || noReply || newer ? (
              <View style={s.buttons}>
                {q.answers.map((a) => (
                  <Pressable key={a} onPress={() => void answer(q.planId, a)} style={s.button} testID={`trip-closeout-answer-${q.planId}-${a}`} accessibilityRole="button">
                    <Text style={s.buttonText}>{ANSWER_LABEL[a] ?? a}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            {o === undefined ? null : o === 'pending' ? (
              <ActivityIndicator size="small" color={color.signal} />
            ) : o.result.state === 'unavailable' && o.result.sent !== false ? (
              <Text accessibilityRole="alert" style={s.detail} testID={`trip-closeout-unconfirmed-${q.planId}`}>
                We could not confirm that your answer was recorded. You can answer again.
              </Text>
            ) : newer ? (
              <Text accessibilityRole="alert" style={s.detail} testID={`trip-closeout-newer-${q.planId}`}>
                You have since answered “{ANSWER_LABEL[newer]}”, so we kept that. You can still change it.
              </Text>
            ) : o.result.state === 'recorded' ? (
              <View style={s.recorded} testID={`trip-closeout-recorded-${q.planId}`}>
                <CheckCircle2 size={14} color={color.success} />
                <Text style={[s.detail, { color: color.success }]}>{ANSWER_LABEL[o.answer]} — recorded{o.result.duplicate ? ' (already was)' : ''}</Text>
              </View>
            ) : (
              <Text style={[s.detail, { color: color.signalStrong }]} testID={`trip-closeout-not-recorded-${q.planId}`}>
                Not recorded — {notRecordedCopy(o.result)}
              </Text>
            )}
          </View>
        );
      })}
    </View>
  );
}

/**
 * Why an answer was not recorded, in the traveller's words. The server's
 * reason code and detail (which names the flag) are for the log, never the
 * screen.
 */
function notRecordedCopy(result: Exclude<AnswerResult, { state: 'recorded' }>): string {
  if (result.state === 'refused' && result.reason === 'TRIP_KERNEL_UNAVAILABLE') return "answers can't be saved yet.";
  if (result.state === 'refused' && result.reason === 'TRIP_AUTH_NOT_CREW') return "only the trip's crew can answer this.";
  return "your answer couldn't be saved right now.";
}

const s = StyleSheet.create({
  wrap: { marginHorizontal: space.lg, marginTop: space.md, backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, ...shadow.card, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md },
  title: { ...t.small, fontWeight: '600', color: color.ink },
  detail: { ...t.stamp, color: color.mute, marginTop: 2 },
  question: { paddingHorizontal: space.lg, paddingBottom: space.md, gap: space.xs },
  questionText: { ...t.small, color: color.ink },
  buttons: { flexDirection: 'row', gap: space.sm, marginTop: space.xs },
  button: { paddingHorizontal: space.md, paddingVertical: space.xs, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze },
  buttonText: { ...t.small, color: color.ink },
  recorded: { flexDirection: 'row', alignItems: 'center', gap: space.xs, marginTop: space.xs },
});

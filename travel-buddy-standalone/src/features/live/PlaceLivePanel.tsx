/**
 * PlaceLivePanel — TM-live (WP-11) on the place screen: "should I go now?",
 * what is true here now, what it is usually like, the neighbourhood pulse,
 * and the opportunity → experience session → outcome bridge.
 *
 *   COMP-F15  Compass decision (GO NOW · GO SOON · WAIT · STAY · SWITCH · SKIP · RETURN)
 *   SEN-F08   live state, typical patterns, neighbourhood pulse (§19 read models)
 *   SEN-F07   opportunity here → "I'm going" (session) → "how was it?" (outcome)
 *
 * Each block loads on its own and renders one of: loading, the answer, a
 * named failure with Try again, or nothing when its feature is off in this
 * build. A failed read is never drawn as a quiet place or an empty answer, and
 * the decision is never shown without the server's own sentence and grounding.
 * When the viewer has an open session somewhere, it is sent as the CURRENT
 * experience, so Compass can say STAY or SWITCH instead of judging this place
 * in a vacuum.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';

import { brand, corner, displayText, TILT_DEG, voice } from '../../theme/brand.ts';
import { failureLine } from './liveApi.ts'; import { errorCopy } from '../../lib/errorCopy.ts';
import {
  fetchCompassDecision, fetchLiveState, fetchTypicalPatterns, fetchNeighborhoodPulse, fetchPlaceOpportunity,
  fetchOpenSession, startSessionFromOpportunity, closeSession, decisionCaveat, typicalLines, claimLine, truthWords,
  DECISION_WORDS, DECISION_REASON_WORDS, OPPORTUNITY_WORDS, OPPORTUNITY_REFUSAL_WORDS, SESSION_OUTCOMES, SESSION_REFUSAL_WORDS,
  type Read, type CompassDecisionView, type LiveStateView, type TypicalPattern, type PulseView, type OpportunityAnswer, type SessionView,
} from './placeLive.ts';

interface Props {
  placeId: string;
  neighborhood?: string | null;
  /** The viewer's position, when the screen has one; sent once for a walking ETA and stored nowhere. */
  pos?: { lat: number; lng: number } | null;
}

function hhmm(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return null;
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function Failed({ read, what, onRetry, testID, onInk }: { read: Extract<Read<unknown>, { state: 'failed' }>; what: string; onRetry: () => void; testID: string; onInk?: boolean }) {
  return (
    <View testID={testID} style={s.gap}>
      <Text style={[s.sub, onInk && s.onInk]}>{failureLine(read.call, what)}</Text>
      <Quiet label="Try again" onPress={onRetry} testID={`${testID}-retry`} onInk={onInk} />
    </View>
  );
}

function Quiet({ label, onPress, testID, onInk }: { label: string; onPress: () => void; testID: string; onInk?: boolean }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} testID={testID} style={({ pressed }) => [s.quiet, onInk && s.quietOnInk, pressed && s.pressed]}>
      <Text style={[s.quietText, onInk && s.onInk]}>{label}</Text>
    </Pressable>
  );
}

/** The room the answer will take, while it is being asked for. */
function Waiting({ onInk, testID }: { onInk?: boolean; testID?: string }) {
  const tone = { backgroundColor: onInk ? brand.inkLine : brand.line };
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel="Loading" testID={testID} style={s.gap}>
      <View style={[s.bone, tone, { width: '52%', height: onInk ? 44 : 22 }]} /><View style={[s.bone, tone, { width: '84%' }]} />
    </View>
  );
}

function Block({ title, testID, children }: { title: string; testID: string; children: React.ReactNode }) {
  return <View style={s.block} testID={testID}><Text accessibilityRole="header" style={s.label}>{title}</Text>{children}</View>;
}

const LIVE_STATE_WORDS: Record<string, string> = { live: 'Live now', emerging: 'Emerging', typical: 'Typical for now (not live)', unknown: 'No current reading' };

export function PlaceLivePanel({ placeId, neighborhood, pos }: Props) {
  'use no memo'; const [session, setSession] = useState<Read<SessionView | null> | undefined>(undefined);
  const [decision, setDecision] = useState<Read<CompassDecisionView> | undefined>(undefined);
  const [live, setLive] = useState<Read<LiveStateView> | undefined>(undefined);
  const [typical, setTypical] = useState<Read<TypicalPattern[]> | undefined>(undefined);
  const [pulse, setPulse] = useState<Read<PulseView> | null | undefined>(undefined);
  const [opp, setOpp] = useState<Read<OpportunityAnswer> | undefined>(undefined);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // The viewer's open session, when it is somewhere else, is their CURRENT experience; at this place the server says STAY itself.
  const current = session?.state === 'ok' && session.value ? session.value.subjectId : null;
  const loadDecision = useCallback(async () => {
    setDecision(undefined);
    setDecision(await fetchCompassDecision(placeId, pos ?? null, current));
  }, [placeId, pos, current]);
  const loadLive = useCallback(async () => { setLive(undefined); setLive(await fetchLiveState(placeId)); }, [placeId]);
  const loadTypical = useCallback(async () => { setTypical(undefined); setTypical(await fetchTypicalPatterns(placeId)); }, [placeId]);
  const loadPulse = useCallback(async () => {
    if (!neighborhood) { setPulse(null); return; }
    setPulse(undefined); setPulse(await fetchNeighborhoodPulse(neighborhood));
  }, [neighborhood]);
  const loadOpp = useCallback(async () => { setOpp(undefined); setOpp(await fetchPlaceOpportunity(placeId)); }, [placeId]);
  const loadSession = useCallback(async () => { setSession(undefined); setSession(await fetchOpenSession()); }, []);

  useEffect(() => { void loadLive(); void loadTypical(); void loadPulse(); void loadOpp(); void loadSession(); }, [loadLive, loadTypical, loadPulse, loadOpp, loadSession]);

  // The decision waits for the session read so the CURRENT experience can go with it.
  const sessionRead = session !== undefined;
  useEffect(() => { if (sessionRead) void loadDecision(); }, [sessionRead, loadDecision]);

  const going = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    const r = await startSessionFromOpportunity(placeId);
    setBusy(false);
    if (!r.ok) { setNote(SESSION_REFUSAL_WORDS[r.refusal] ?? `No session was opened. ${errorCopy(r.detail, '')}`.trim()); return; }
    setNote('Enjoy it. Tell Compass how it was when you leave.');
    setSession({ state: 'ok', value: r.value });
  }, [busy, placeId]);

  const report = useCallback(async (sessionId: string, outcome: string) => {
    if (busy) return;
    setBusy(true);
    const r = await closeSession(sessionId, outcome);
    setBusy(false);
    if (!r.ok) { setNote(SESSION_REFUSAL_WORDS[r.refusal] ?? `That wasn't recorded. ${errorCopy(r.detail, '')}`.trim()); return; }
    setNote('Thanks, recorded.');
    setSession({ state: 'ok', value: null });
    void loadOpp();
  }, [busy, loadOpp]);

  const allOff = [decision, live, typical, opp, session].every((x) => x?.state === 'off') && (pulse === null || pulse?.state === 'off');
  if (allOff) return null;

  return (
    <View style={s.wrap} testID="place-live-panel">
      {/* ── COMP-F15: should I go now? ── */}
      {decision?.state === 'off' ? null : (
        <View style={s.panel} testID="place-decision">
          <Text accessibilityRole="header" style={s.ask}>Should I go now?</Text>
          {decision === undefined ? <Waiting onInk testID="place-decision-loading" />
            : decision.state === 'failed' ? <Failed read={decision} what="Compass's decision" onRetry={() => void loadDecision()} testID="place-decision-failed" onInk />
            : (
              <>
                <View style={s.answer}><Text style={s.decision} testID="place-decision-word">{DECISION_WORDS[decision.value.decision] ?? decision.value.decision}</Text></View>
                {decisionCaveat(decision.value) ? <Text style={[s.sub, s.onInk]} testID="place-decision-caveat">{decisionCaveat(decision.value)}</Text> : null}
                <Text style={[s.sub, s.onInk]} testID="place-decision-summary">{decision.value.summary}</Text>
                {decision.value.reasons.filter((r) => DECISION_REASON_WORDS[r]).map((r) => <Text key={r} style={[s.meta, s.metaOnInk]}>• {DECISION_REASON_WORDS[r]}</Text>)}
                {truthWords(decision.value.grounding) ? <Text style={[s.meta, s.metaOnInk]} testID="place-decision-grounding">{`Based on: ${truthWords(decision.value.grounding)}`}</Text> : null}
                {decision.value.confirmation?.required ? <Text style={[s.meta, s.metaOnInk]}>Switching leaves where you are now. Only you can decide that.</Text> : null}
                <Quiet label="Ask again" onPress={() => void loadDecision()} testID="place-decision-again" onInk />
              </>
            )}
        </View>
      )}

      {/* ── SEN-F08: right now ── */}
      {live?.state === 'off' ? null : (
        <Block title="Right now" testID="place-live-state">
          {live === undefined ? <Waiting />
            : live.state === 'failed' ? <Failed read={live} what="what's happening here" onRetry={() => void loadLive()} testID="place-live-failed" />
            : (
              <>
                {live.value.liveReadFailed ? (
                  <Text style={s.error} testID="place-live-read-failed">
                    The live reading couldn't be read{live.value.state === 'typical' ? ', so this shows what is typical instead' : ''}. This is not a reading of quiet.
                  </Text>
                ) : null}
                <Text style={s.word} testID="place-live-word">{LIVE_STATE_WORDS[live.value.state] ?? live.value.state}</Text>
                {live.value.state === 'unknown' && !live.value.liveReadFailed ? <Text style={s.sub}>No current reports here. That isn't the same as quiet.</Text> : null}
                {live.value.claims.map((c, i) => (
                  <Text key={`${c.claimType}-${i}`} style={s.sub}>
                    {claimLine(c.claimType, c.value)}{truthWords(c.truth) ? <Text style={s.meta}>{` (${truthWords(c.truth)})`}</Text> : ''}
                  </Text>
                ))}
                {live.value.validUntil ? <Text style={s.meta}>Good until {hhmm(live.value.validUntil)}</Text> : null}
              </>
            )}
        </Block>
      )}

      {/* ── SEN-F08: typically ── */}
      {typical?.state === 'off' ? null : (
        <Block title="Usually" testID="place-typical">
          {typical === undefined ? <Waiting />
            : typical.state === 'failed' ? <Failed read={typical} what="this place's usual pattern" onRetry={() => void loadTypical()} testID="place-typical-failed" />
            : typicalLines(typical.value).length === 0 ? <Text style={s.sub} testID="place-typical-none">No usual pattern has been learned for this place yet.</Text>
            // "Tue 18:00", and then what is usual then.
            : typicalLines(typical.value).map((l) => { const [when, ...usual] = l.split(' — '); return <Text key={l} style={s.sub}><Text style={s.when}>{when}</Text>{` ${usual.join(' ')}`}</Text>; })}
          <Text style={s.meta}>A pattern from past weeks, not what is happening now.</Text>
        </Block>
      )}

      {/* ── SEN-F08: neighbourhood pulse ── */}
      {pulse === null || pulse?.state === 'off' ? null : (
        <Block title={`${neighborhood ?? ''} pulse`.trim()} testID="place-pulse">
          {pulse === undefined ? <Waiting />
            : pulse.state === 'failed' ? <Failed read={pulse} what="the neighborhood pulse" onRetry={() => void loadPulse()} testID="place-pulse-failed" />
            : pulse.value.exposable ? (
              <View testID="place-pulse-levels" style={s.levels}>
                {Object.entries(pulse.value.levels).map(([k, v]) => { const share = Math.round(Number(v) * 100); return (
                  <View key={k} accessible accessibilityLabel={`${k} ${share}%`} style={s.level}>
                    <View style={s.levelWords}><Text style={s.levelName}>{k.charAt(0).toUpperCase() + k.slice(1)}</Text><Text style={s.levelName}>{share}%</Text></View>
                    <View style={s.levelRoom}><View style={[s.levelBar, { width: `${Math.max(0, Math.min(100, share))}%` }]} /></View>
                  </View>
                ); })}
                <Text style={s.meta}>Across {pulse.value.subjectCount} places</Text>
              </View>
            ) : (
              <Text style={s.sub} testID="place-pulse-withheld">
                {pulse.value.reason === 'below_threshold' ? 'Too few live places here to show a pulse without singling one out.' : 'No live pulse to show for this neighborhood right now. That is not a reading of quiet.'}
              </Text>
            )}
        </Block>
      )}

      {/* ── SEN-F07: opportunity → session → outcome ── */}
      {session?.state === 'off' || (opp?.state === 'off' && !(session?.state === 'ok' && session.value)) ? null : (
        <Block title="Going?" testID="place-session">
          {session === undefined ? <Waiting />
            : session.state === 'failed' ? <Failed read={session} what="your open Compass session" onRetry={() => void loadSession()} testID="place-session-failed" />
            : session.value ? (
              <View testID="place-session-open" style={s.gap}>
                <Text style={s.sub}>
                  {session.value.subjectId === placeId ? "You're here on a Compass session." : 'You have an open Compass session at another place.'} How was it?
                </Text>
                <View style={s.chips}>
                  {SESSION_OUTCOMES.map((o) => (
                    <Pressable accessibilityRole="button" key={o.key} style={({ pressed }) => [s.chip, pressed && s.pressed]} disabled={busy} onPress={() => void report(session.value!.sessionId, o.key)} testID={`place-session-outcome-${o.key}`}>
                      <Text style={s.quietText}>{o.label}</Text>
                    </Pressable>
                  ))}
                </View>
                {hhmm(session.value.expiresAt) ? <Text style={s.meta}>Open until {hhmm(session.value.expiresAt)}</Text> : null}
              </View>
            ) : opp === undefined ? <Waiting />
            : opp.state === 'failed' ? <Failed read={opp} what="live opportunities here" onRetry={() => void loadOpp()} testID="place-opportunity-failed" />
            : opp.state === 'ok' && opp.value.found ? (
              <View testID="place-opportunity" style={s.gap}>
                <Text style={s.word}>{OPPORTUNITY_WORDS[opp.value.opportunity.kind] ?? opp.value.opportunity.kind}</Text>
                {hhmm(opp.value.opportunity.validUntil) ? <Text style={s.meta}>While the reading holds, until {hhmm(opp.value.opportunity.validUntil)}</Text> : null}
                <Pressable accessibilityRole="button" style={({ pressed }) => [s.goBtn, pressed && s.pressed]} disabled={busy} onPress={() => void going()} testID="place-going">
                  <Text style={s.goText}>I'm going</Text>
                </Pressable>
              </View>
            ) : opp.state === 'ok' && !opp.value.found ? (
              <Text style={s.sub} testID="place-opportunity-none">{OPPORTUNITY_REFUSAL_WORDS[opp.value.reason] ?? 'No live opportunity here right now.'}</Text>
            ) : null}
          {note ? <Text style={s.meta} testID="place-session-note">{note}</Text> : null}
        </Block>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 20, marginTop: 34, gap: 34 },
  gap: { gap: 10 },
  bone: { height: 16, borderRadius: 8 },
  panel: { padding: 22, paddingBottom: 20, borderRadius: corner.card, backgroundColor: brand.ink, gap: 10, overflow: 'hidden' },
  ask: { ...voice.card, color: brand.paper },
  // The word hangs like the last word of a headline, so its end needs room below.
  answer: { paddingBottom: 26, paddingTop: 2 },
  decision: { ...displayText(56), color: brand.accent, alignSelf: 'flex-start', transformOrigin: 'left center', transform: [{ rotate: TILT_DEG }] },
  block: { gap: 9 },
  label: { ...voice.section, color: brand.ink },
  word: { ...voice.card, fontSize: 23, lineHeight: 28, color: brand.ink },
  sub: { fontSize: 17, lineHeight: 24, letterSpacing: -0.3, color: brand.ink },
  when: { fontWeight: '800', fontVariant: ['tabular-nums'] },
  levels: { gap: 14, paddingTop: 4 },
  level: { gap: 7 },
  levelWords: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  levelName: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink, fontVariant: ['tabular-nums'] },
  levelRoom: { height: 12, borderRadius: 6, backgroundColor: brand.soft, overflow: 'hidden' },
  levelBar: { height: 12, borderRadius: 6, backgroundColor: brand.orange },
  meta: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: brand.secondary },
  onInk: { color: brand.paper },
  metaOnInk: { color: brand.onInk },
  error: { fontSize: 16, lineHeight: 23, fontWeight: '600', letterSpacing: -0.2, color: brand.strong },
  quiet: { alignSelf: 'flex-start', minHeight: 46, justifyContent: 'center', borderRadius: 23, paddingHorizontal: 20, backgroundColor: brand.soft, marginTop: 4 },
  quietOnInk: { backgroundColor: brand.inkLine },
  quietText: { ...voice.button, color: brand.ink },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 46, justifyContent: 'center', borderRadius: 23, paddingHorizontal: 18, backgroundColor: brand.soft },
  goBtn: { alignSelf: 'flex-start', minHeight: 52, justifyContent: 'center', paddingHorizontal: 26, borderRadius: 26, backgroundColor: brand.ink },
  goText: { ...voice.button, color: brand.paper },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
});

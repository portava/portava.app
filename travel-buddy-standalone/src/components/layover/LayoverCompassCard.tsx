/**
 * LayoverCompassCard — the Ask-Compass panel, extracted from the never-mounted
 * LayoverReturnPanel.
 *
 * ── WHY THIS FILE EXISTS ─────────────────────────────────────────────────────
 * LayoverReturnPanel was imported by nothing, and it was the only client caller
 * of POST /api/airport/sessions/:id/compass — so that route had no caller at
 * all. Three of the panel's four parts duplicated controls the dashboard
 * already has (a hard-return countdown in LayoverHero, "Set Reminder" in the
 * footer, and a "Safe Return" button that was a bare callback prop with no
 * implementation, now really implemented in LayoverSafeReturnCard). This is the
 * fourth part — the only one that reached a capability nothing else reaches —
 * kept and mounted. The panel itself is deleted rather than left dead.
 *
 * ── WHAT IT WILL DO WHEN THE FLAG IS OFF ─────────────────────────────────────
 * `layover_compass_enabled` gates the route; with it off the server answers
 * feature_disabled and `askCompass` returns null. That renders as a plain
 * "not available" line, not a fabricated answer.
 */
import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { ChevronDown, ChevronUp, Compass } from 'lucide-react-native';
import { brand, corner } from '../../theme/brand.ts'; import { FieldInput } from '../ui/formKit.tsx'; import { lay, Notice, press } from './layoverKit.tsx'; import { webState } from '../../lib/spokenOnWeb.ts';
import { askCompass, type CompassAnswer } from '../../services/layover.ts';
import { summarizeCertification } from './layoverReturnFacts.ts';
import { fmtClock } from './layoverFormat.ts';
import { LayoverCompassReplanAction } from './LayoverCompassReplanAction.tsx';

interface Props {
  sessionId: string;
  timezone: string | null;
  onReplanned?: () => void;
}

/**
 * The §12 tool names, in the words a traveller uses.
 *
 * An unmapped name falls through to the raw identifier rather than being
 * dropped: a tool the server gained and this file has not heard of is still
 * something the answer rested on, and hiding it would make the line a
 * half-truth about what was consulted.
 */
const TOOL_LABELS: Record<string, string> = {
  getLayoverContext: 'your layover',
  getConnectionState: 'your connection',
  getTimeWallet: 'your time',
  getSafeEnvelope: 'how far you can go',
  getReachableExperiences: 'what is reachable',
  simulatePlan: 'your plan',
  getReturnContract: 'your return deadline',
  getAirportState: 'this airport',
  getCrewCandidates: 'people nearby',
  requestConstraintClarification: 'what is still unknown',
  replan: 'a new plan',
  explainDecision: 'how this was decided',
};

function toolLabel(name: string): string {
  return TOOL_LABELS[name] ?? name;
}

export function LayoverCompassCard(props: Props) {
  return <SessionCompassCard key={props.sessionId} {...props} />;
}

function SessionCompassCard({ sessionId, timezone, onReplanned }: Props) {
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState<CompassAnswer | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const inFlight = useRef(false);
  const [replanNotice, setReplanNotice] = useState<string | null>(null);

  const handleAsk = useCallback(async () => {
    const q = question.trim();
    if (!q || inFlight.current) return;
    inFlight.current = true;
    setAsking(true);
    setUnavailable(false);
    setReplanNotice(null);
    try {
      const ans = await askCompass(sessionId, q);
      if (ans) { setAnswer(ans); setQuestion(''); }
      else { setAnswer(null); setUnavailable(true); }
    } catch {
      setAnswer(null);
      setUnavailable(true);
    } finally {
      inFlight.current = false;
      setAsking(false);
    }
  }, [question, sessionId]);

  const cert = summarizeCertification(answer?.certification);
  // §12 — the deterministic tools the server ran for THIS answer. Read with a
  // local narrowing rather than through `CompassAnswer`, because that type
  // lives in `services/layover.ts`, which this lane does not own; an older
  // server that does not publish the member renders no line at all.
  const consultedRaw = (answer as unknown as { toolsConsulted?: unknown } | null)?.toolsConsulted;
  const toolsConsulted = Array.isArray(consultedRaw)
    ? consultedRaw.filter((x): x is string => typeof x === 'string')
    : [];

  return (
    <View style={styles.card} testID="layover-compass-card">
      <Pressable accessibilityState={{ expanded: open }} {...webState({ expanded: open })}
        accessibilityRole="button"
        testID="compass-toggle"
        style={press(styles.toggle)}
        onPress={() => setOpen((o) => !o)}
      >
        <Compass size={28} strokeWidth={2.1} color={brand.accent} />
        <Text style={styles.toggleText}>Ask Compass about this layover</Text>
        {open ? <ChevronUp size={24} strokeWidth={2.3} color={brand.paper} /> : <ChevronDown size={24} strokeWidth={2.3} color={brand.paper} />}
      </Pressable>

      {open ? (
        <View style={styles.panel}>
          {answer ? (
            <View style={styles.answerBox} testID="compass-answer">
              <Text style={styles.answerText}>{answer.answer}</Text>{compassFallbackSentence(answer.assistant) ? <Text style={styles.tools} testID="compass-assistant-fallback">{compassFallbackSentence(answer.assistant)}</Text> : null}{/* census-layover §83 L100 */}
              {answer.safetyNote ? (
                <Notice testID="compass-safety-note">{answer.safetyNote}</Notice>
              ) : null}
              {answer.clarifyingQuestion ? (
                <Text style={lay.lead} testID="compass-clarifying">
                  {answer.clarifyingQuestion.question}
                </Text>
              ) : null}
              {toolsConsulted.length > 0 ? (
                <Text style={styles.tools} testID="compass-tools-consulted">
                  Checked: {toolsConsulted.map(toolLabel).join(' · ')}
                </Text>
              ) : null}
              {answer.boundaryViolations.length > 0 ? (
                <Text style={lay.warn} testID="compass-boundary-violation">
                  This answer was corrected to fit the time that is confirmed for you.
                </Text>
              ) : null}
              {cert ? (
                <Text style={lay.quiet} testID="compass-certification">
                  Worked out at {fmtClock(cert.computedAt, timezone)}. For support: {cert.versionLine}
                </Text>
              ) : null}
              <LayoverCompassReplanAction key={`${sessionId}:${(answer as CompassAnswer & { replanAction?: { id?: string } }).replanAction?.id ?? ''}`} sessionId={sessionId} action={(answer as CompassAnswer & { replanAction?: unknown }).replanAction} onRechecked={(message) => { setAnswer(null); setReplanNotice(message); onReplanned?.(); }} />
            </View>
          ) : null}

          {replanNotice ? <Text testID="compass-replan-notice" accessibilityRole="alert" style={styles.said}>{replanNotice}</Text> : null}

          {unavailable ? (
            <Text style={styles.said} testID="compass-unavailable">
              Compass isn't available for this layover right now.
            </Text>
          ) : null}

          <View style={styles.inputRow}>
            <FieldInput
              testID="compass-input"
              style={styles.input}
              placeholder="Can I make it to the old town and back?" accessibilityLabel="Your question for Compass"
              value={question}
              onChangeText={setQuestion}
              returnKeyType="send"
              onSubmitEditing={handleAsk}
            />
            <Pressable
              accessibilityRole="button" accessibilityLabel="Ask" accessibilityState={{ busy: asking }}
              testID="compass-ask-btn"
              style={press(styles.askBtn, !asking && !question.trim() && styles.askBtnOff)}
              onPress={handleAsk}
              disabled={asking || !question.trim()}
            >
              {asking
                ? <ActivityIndicator size="small" color={brand.ink} />
                : <Text style={[lay.mainText, !question.trim() && styles.askTextOff]}>Ask</Text>}
            </Pressable>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card:       { ...lay.ink, gap: 14 },
  toggle:     { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 13 },
  toggleText: { ...lay.title, color: brand.paper },
  panel:      { gap: 14 },
  answerBox:  { backgroundColor: brand.paper, borderRadius: corner.ticket, padding: 18, gap: 11 },
  answerText: { ...lay.lead, fontWeight: '600' },
  tools:      lay.quiet,
  said:       { ...lay.body, color: brand.paper },
  inputRow:   { flexDirection: 'row', alignItems: 'center', gap: 10 },
  input:      { flex: 1, minWidth: 0, backgroundColor: brand.paper },
  askBtn:     { ...lay.main, minHeight: 54, borderRadius: 27, paddingHorizontal: 20 },
  askBtnOff:  { backgroundColor: brand.inkLine },
  askTextOff: { color: brand.onInk },
});
import { compassFallbackSentence } from './layoverServedContract.ts';

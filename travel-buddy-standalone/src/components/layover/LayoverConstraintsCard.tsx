/**
 * LayoverConstraintsCard — "your bags and your connection", on the dashboard.
 *
 * Spec §4 `layover_constraints`, §5's landside guard, §12.1's one question and
 * App B.2 ("Unknown baggage blocks landside plan"). Census-layover L22, L35,
 * L49, L172, L229: the engine could only ever be told "checked bags: yes/no",
 * so a traveller who did not know was recorded as having none.
 *
 * ── THIS CARD RE-DERIVES NOTHING ─────────────────────────────────────────────
 * Whether landside is open, whether the unknown matters, which question to ask
 * and which fields can be kept are all the server's
 * (`GET /api/airport/sessions/:id/constraints`). The card renders `landsideGate`,
 * `question`, `declarable` and `layoverState` as they arrive. There is no
 * client-side rule here about minutes or verdicts — `LayoverReturnPanel.tsx` was
 * deleted at `a718beb5` for carrying its own.
 *
 * ── THE BADGE CANNOT CONTRADICT THE VERDICT CARD ABOVE IT ────────────────────
 * `CanILeaveCard` is mounted directly over this card and both now word the
 * verdict from ONE table (`layoverVerdictFacts.ts`). The badge is green on
 * exactly one path — the verdict is `yes`, the gate is open, and the server
 * named an affirmative state. It used to be green whenever `layoverState` was
 * LANDSIDE_AVAILABLE, which the server sent for an unconfirmed border and for a
 * tight window: "You can go out" under "Time is fine — entry unconfirmed".
 *
 * ── THE STATES THAT ARE NOT THE SAME STATE ───────────────────────────────────
 *   loading      we have not asked yet.
 *   failed       we asked and the read FAILED — including the server's own 503
 *                for a declared set it could not read. Says so, with the
 *                server's sentence and a retry. NEVER rendered as "nothing
 *                declared": that would show a traveller who answered "not sure"
 *                a card saying they have no bags.
 *   unsupported  this server has no such route, or Layover is off. Renders
 *                nothing: there is no claim to make.
 *   ready        the answer. `constraints: null` inside it is a MEASURED
 *                "nothing declared yet", and is shown as what is being counted.
 *
 * ── A SAVE THAT FAILS LEAVES THE LAST TRUE ANSWER ON SCREEN ──────────────────
 * The card never paints the option the traveller pressed until the server has
 * answered with it. A failed save shows the server's sentence and keeps the
 * previous answer; pressing again retries.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, Pressable, ActivityIndicator } from 'react-native';
import { ChevronDown, ChevronUp, HelpCircle, Luggage, RefreshCw } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts'; import { webState } from '../../lib/spokenOnWeb.ts';
import { color } from '../../theme/tokens.ts';
import { lay, press, WARN } from './layoverKit.tsx';
import {
  getLayoverConstraints,
  updateLayoverConstraints,
  type DeclarableConstraintField,
  type LayoverConstraintPatch,
  type LayoverConstraintsAnswer,
} from '../../services/layover.ts';
import {
  BAGGAGE_MODE_COPY,
  BAGGAGE_MODE_ORDER,
  CONNECTION_FIELD_COPY,
  TRI_STATE_OPTIONS,
  creationNoteForParam,
  describeClosures,
  legacyBaggageLine,
  questionPatch,
  questionWhy,
  selectedBaggageMode,
  storageNote,
  unsavedNote,
} from './layoverConstraintFacts.ts';
import { describeCautions, describeLandsideBadge } from './layoverVerdictFacts.ts'; import { inSentences } from './layoverFormat.ts'; import { errorCopy } from '../../lib/errorCopy.ts';

interface Props {
  sessionId: string;
  /** The layover is still active; a closed one is shown read-only. */
  canEdit: boolean;
  /** Bumped by the parent on pull-to-refresh so this card reloads with it. */
  refreshKey?: number;
  /**
   * Called after a declaration the server accepted. The verdict, the deadline
   * and the recommendations may all have moved, so the screen re-reads rather
   * than keep rendering the answer the declaration just replaced.
   */
  onChanged?: () => void;
  /**
   * What the start sheet learned from `POST /airport/sessions` about the
   * answers it sent: `not_stored` or `unsaved`, or absent when all was kept.
   * Shown until the traveller declares here — a "not sure" that failed to
   * store must not look stored.
   */
  creationNotice?: string | null;
  /**
   * For the page of the layover: what is counted is one line each, and the
   * choices open with "Change". A question the server asks, a closure, a
   * caution and what could not be kept are never folded.
   */
  folded?: boolean;
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'failed'; message: string }
  | { kind: 'unsupported' }
  | { kind: 'ready'; answer: LayoverConstraintsAnswer };

const READ_FAILED = 'Your bag and connection details could not be loaded.';

const STATE_TONE_FG: Record<string, string> = {
  ask: WARN,
  closed: WARN,
  // The ONE green. `describeLandsideBadge` returns it only for the verdict `yes`.
  open: color.success,
  // Never green, as in `CanILeaveCard`.
  caution: WARN,
  return: WARN,
  done: brand.ink,
  unknown: brand.ink,
};

export function LayoverConstraintsCard(props: Props) {
  return <SessionConstraintsCard key={props.sessionId} {...props} />;
}

function SessionConstraintsCard({ sessionId, canEdit, refreshKey = 0, onChanged, creationNotice = null, folded = false }: Props) {
  const [opened, setOpened] = useState(false);
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  /** The control that is saving, e.g. `baggageMode:UNKNOWN`. One save at a time. */
  const [saving, setSaving] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** Cleared by the first declaration the server accepts here. */
  const [declaredHere, setDeclaredHere] = useState(false);
  /** Only the newest read may land: a slow answer must not replace a newer one. */
  const readTicket = useRef(0);
  const appliedReadTicket = useRef(0);
  const mounted = useRef(false);
  const pendingDeclaration = useRef<object | null>(null);
  const editScope = useMemo(() => ({ active: false, canEdit }), [canEdit]);
  const changedCallback = useRef(onChanged);

  useLayoutEffect(() => {
    changedCallback.current = onChanged;
  }, [onChanged]);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      readTicket.current += 1;
    };
  }, []);

  useLayoutEffect(() => {
    editScope.active = true;
    setSaving(null);
    setSaveError(null);
    return () => {
      editScope.active = false;
      pendingDeclaration.current = null;
    };
  }, [editScope]);

  const load = useCallback(async () => {
    if (!mounted.current) return;
    const ticket = ++readTicket.current;
    let next: LoadState;
    try {
      const read = await getLayoverConstraints(sessionId);
      if (read.ok) next = { kind: 'ready', answer: read.answer };
      else if (read.reason === 'unsupported') next = { kind: 'unsupported' };
      else next = { kind: 'failed', message: errorCopy(read.message, 'Your details could not be loaded.') };
    } catch {
      // The service resolves in every case; this is the belt to that braces, so
      // a future throw becomes a stated failure and not a spinner for ever.
      next = { kind: 'failed', message: READ_FAILED };
    }
    if (!mounted.current || ticket !== readTicket.current) return;
    appliedReadTicket.current = ticket;
    setState(next);
  }, [sessionId]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  const declare = useCallback(async (key: string, patch: LayoverConstraintPatch) => {
    // A closed layover is read-only whatever was pressed.
    if (!mounted.current || !editScope.active || !editScope.canEdit || pendingDeclaration.current) return;
    const operation = {};
    pendingDeclaration.current = operation;
    setSaving(key);
    setSaveError(null);
    setNotice(null);
    // A read still in flight was asked BEFORE this declaration and must not
    // land on top of its answer.
    const ticket = ++readTicket.current;
    let outcome: Awaited<ReturnType<typeof updateLayoverConstraints>>;
    try {
      outcome = await updateLayoverConstraints(sessionId, patch);
    } catch {
      outcome = { ok: false, reason: 'unreachable', message: 'Your details could not be saved. Please try again.', retryable: true };
    }
    if (!mounted.current || !editScope.active || pendingDeclaration.current !== operation) return;
    pendingDeclaration.current = null;
    setSaving(null);
    if (!outcome.ok) {
      // The previous answer stays on screen: it is still the last thing the
      // server certified.
      setSaveError(errorCopy(outcome.message, 'Your details could not be saved. Please try again.'));
      return;
    }
    if (appliedReadTicket.current < ticket) setState({ kind: 'ready', answer: outcome.answer });
    setNotice(unsavedNote(outcome.unsaved));
    setDeclaredHere(true);
    changedCallback.current?.();
  }, [sessionId, editScope]);

  if (state.kind === 'unsupported') return null;

  if (state.kind === 'loading') {
    return (
      <View style={styles.card} testID="layover-constraints-loading">
        <Header />
        <ActivityIndicator color={brand.ink} style={styles.wait} />
      </View>
    );
  }

  if (state.kind === 'failed') {
    return (
      <View style={styles.card} testID="layover-constraints-failed">
        <Header />
        {/* NOT "nothing declared". See the header: an unread answer is not an
            empty one. Nothing is said here about what the times above assume,
            because this card did not get an answer that says. */}
        <Text style={styles.body} testID="layover-constraints-failed-message">{state.message}</Text>
        <Pressable
          onPress={() => { setState({ kind: 'loading' }); void load(); }}
          accessibilityRole="button"
          accessibilityLabel="Retry loading your bag and connection details"
          style={press(lay.button, lay.start)}
          testID="layover-constraints-retry"
        >
          <RefreshCw size={19} strokeWidth={2.3} color={brand.paper} />
          <Text style={lay.buttonText}>Try again</Text>
        </Pressable>
      </View>
    );
  }

  const { answer } = state;
  // The verdict decides the badge; the state only names WHICH affirmative or
  // journey state it is. See `layoverVerdictFacts.ts`.
  const lifecycle = describeLandsideBadge({
    layoverState: answer.layoverState,
    verdict: answer.verdict,
    gate: answer.landsideGate,
  });
  const status = lifecycle?.label.replace(' — ', ', ');
  const closures = describeClosures(answer.landsideGate.closedBy);
  const cautions = describeCautions(answer.landsideGate.cautions);
  const startNote = declaredHere ? null : creationNoteForParam(creationNotice);
  const selectedMode = selectedBaggageMode(answer);
  const declarable = (f: DeclarableConstraintField) => answer.declarable.includes(f);
  const note = storageNote(answer);
  const busy = saving !== null;
  const unfolded = !folded || opened;
  // A closed layover is not asked anything: it is told why, by the closures.
  const question = canEdit ? answer.question : null;
  // One element type for the three questions' options: the bag question's are
  // modes, the two connection questions' are booleans.
  const questionOptions: Array<{ value: string | boolean; label: string }> = question ? question.options : [];

  return (
    <View style={styles.card} testID="layover-constraints-card">
      <View style={styles.headRow}>
        <Header />
        {lifecycle ? (
          <Text
            style={[styles.stateBadge, { color: STATE_TONE_FG[lifecycle.tone] ?? brand.ink }]}
            // Named for the TONE, not the server's state token: a stale
            // LANDSIDE_AVAILABLE that this build declines to draw green must
            // not be findable as if it had been.
            testID={`layover-badge-${lifecycle.tone}`}
            accessibilityLabel={`Status: ${status}`}
          >
            {status}
          </Text>
        ) : null}
      </View>

      {/* What the START sheet could not keep. Until the traveller declares
          here, an answer that was not stored must not look stored. */}
      {startNote ? (
        <Text style={styles.notice} testID="layover-constraints-not-stored">{startNote}</Text>
      ) : null}

      {/* §12.1 / App B.2 — the ONE question, and only when the server says the
          answer could change the verdict. */}
      {question ? (
        <View style={styles.questionBox} testID="layover-constraints-question">
          <View style={styles.questionHead}>
            <HelpCircle size={26} strokeWidth={2.2} color={brand.ink} />
            <Text style={styles.questionTitle}>{question.prompt}</Text>
          </View>
          <Text style={styles.questionBody} testID="layover-constraints-question-why">
            {questionWhy(question.field)}
          </Text>
          <View style={lay.row}>
            {questionOptions.map((opt) => {
              const key = `question:${String(opt.value)}`;
              // The QUESTION's field, not always the bag mode. A value this
              // build cannot express is not offered rather than sent wrong.
              const patch = questionPatch(question, opt.value);
              if (!patch) return null;
              return (
                <Pressable
                  key={String(opt.value)}
                  onPress={() => { void declare(key, patch); }}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel={opt.label}
                  accessibilityState={{ disabled: busy, busy: saving === key }}
                  style={press(lay.button, busy && saving !== key ? lay.off : null)}
                  testID={`layover-constraints-answer-${String(opt.value)}`}
                >
                  {saving === key
                    ? <ActivityIndicator size="small" color={brand.paper} />
                    : <Text style={lay.buttonText}>{opt.label}</Text>}
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      {/* What closed landside, in the server's order. Absent when it is open. */}
      {closures.length > 0 && !question ? (
        <View style={styles.closedBox} testID="layover-landside-closed">
          <Text style={styles.closedTitle}>Why we are not suggesting anything outside the airport</Text>
          {closures.map((c) => (
            <Text key={c.code} style={styles.closedLine} testID={`layover-landside-closed-${c.code}`}>{inSentences(c.sentence)}</Text>
          ))}
        </View>
      ) : null}

      {/* Nothing forbids landside, and nothing confirms it: said in the same
          amber as the verdict above, never left to read as a yes. */}
      {cautions.length > 0 && closures.length === 0 && !question ? (
        <View style={styles.closedBox} testID="layover-landside-caution">
          <Text style={styles.closedTitle}>Why this is not a clear yes</Text>
          {cautions.map((c) => (
            <Text key={c.code} style={styles.closedLine} testID={`layover-landside-caution-${c.code}`}>{inSentences(c.sentence)}</Text>
          ))}
        </View>
      ) : null}

      {/* Bags */}
      <View style={styles.block}>
        <Text style={styles.blockTitle}>Your bags</Text>
        {selectedMode ? (
          <Text style={styles.current} testID="layover-constraints-baggage-current">
            <Text style={styles.strong}>{BAGGAGE_MODE_COPY[selectedMode].label}.</Text> {BAGGAGE_MODE_COPY[selectedMode].blurb}
          </Text>
        ) : (
          // Nothing four-way is stored. Say what is being COUNTED rather than
          // name a mode the traveller never chose.
          <Text style={styles.current} testID="layover-constraints-baggage-legacy">
            {legacyBaggageLine(answer.baggageCharged)}
          </Text>
        )}
        {unfolded && canEdit && declarable('baggageMode') ? (
          <View style={lay.row}>
            {BAGGAGE_MODE_ORDER.map((mode) => {
              const key = `baggageMode:${mode}`;
              const active = selectedMode === mode;
              return (
                <Pressable
                  key={mode}
                  onPress={() => { void declare(key, { baggageMode: mode }); }}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel={`Bags: ${BAGGAGE_MODE_COPY[mode].label}`}
                  accessibilityState={{ disabled: busy, busy: saving === key, selected: active }} {...webState({ selected: active })}
                  style={press(lay.chip, active ? lay.chipOn : null, busy && saving !== key ? lay.off : null)}
                  testID={`layover-constraints-baggage-${mode}`}
                >
                  {saving === key
                    ? <ActivityIndicator size="small" color={active ? brand.paper : brand.ink} />
                    : <Text style={[lay.chipText, active ? lay.chipTextOn : null]}>{BAGGAGE_MODE_COPY[mode].label}</Text>}
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </View>

      {/* The two connection facts — offered only where the server can keep them. */}
      {(['recheckRequired', 'airportChangeRequired'] as const).map((field) => {
        if (!declarable(field)) return null;
        const copy = CONNECTION_FIELD_COPY[field];
        const value = answer.constraints ? answer.constraints[field] : null;
        const stated = answer.constraints !== null;
        return (
          <View key={field} style={styles.block}>
            <Text style={styles.blockTitle}>{copy.title}</Text>
            {unfolded ? <Text style={styles.blurb}>{copy.blurb}</Text> : <Text style={styles.current}>{TRI_STATE_OPTIONS.find((opt) => stated && opt.value === value)?.label ?? 'Not answered yet'}</Text>}
            {unfolded ? <View style={lay.row}>
              {TRI_STATE_OPTIONS.map((opt) => {
                const key = `${field}:${String(opt.value)}`;
                const active = stated && value === opt.value;
                const patch: LayoverConstraintPatch = field === 'recheckRequired'
                  ? { recheckRequired: opt.value }
                  : { airportChangeRequired: opt.value };
                return (
                  <Pressable
                    key={String(opt.value)}
                    onPress={() => { void declare(key, patch); }}
                    disabled={busy || !canEdit}
                    accessibilityRole="button"
                    accessibilityLabel={`${copy.title} ${opt.label}`}
                    accessibilityState={{ disabled: busy || !canEdit, busy: saving === key, selected: active }} {...webState({ selected: active })}
                    style={press(lay.chip, active ? lay.chipOn : null, busy && saving !== key ? lay.off : null)}
                    testID={`layover-constraints-${field}-${String(opt.value)}`}
                  >
                    {saving === key
                      ? <ActivityIndicator size="small" color={active ? brand.paper : brand.ink} />
                      : <Text style={[lay.chipText, active ? lay.chipTextOn : null]}>{opt.label}</Text>}
                  </Pressable>
                );
              })}
            </View> : null}
          </View>
        );
      })}

      {folded && canEdit && answer.declarable.length > 0 ? (
        <Pressable accessibilityRole="button" accessibilityLabel={opened ? 'Close your bags and connection' : 'Change your bags and connection'} accessibilityState={{ expanded: opened }} {...webState({ expanded: opened })}
          style={press(lay.second)} onPress={() => setOpened((o) => !o)} testID="layover-constraints-change">
          <Text style={lay.secondText}>{opened ? 'Done' : 'Change'}</Text>
          {opened ? <ChevronUp size={20} strokeWidth={2.4} color={brand.ink} /> : <ChevronDown size={20} strokeWidth={2.4} color={brand.ink} />}
        </Pressable>
      ) : null}

      {saveError ? (
        <Text style={styles.saveError} testID="layover-constraints-save-error">{saveError}</Text>
      ) : null}
      {notice ? <Text style={styles.notice} testID="layover-constraints-unsaved">{notice}</Text> : null}
      {note ? <Text style={styles.footnote} testID="layover-constraints-storage-note">{note}</Text> : null}
    </View>
  );
}

function Header() {
  return (
    <View style={styles.titleRow}>
      <Luggage size={26} strokeWidth={2.2} color={brand.ink} />
      <Text style={lay.title}>Your bags and connection</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { ...lay.panel, gap: 14 },
  wait: { alignSelf: 'flex-start' },
  headRow: { gap: 8 },
  titleRow: lay.head,
  stateBadge: lay.lead,
  body: lay.body,
  questionBox: { ...lay.tint, marginHorizontal: -8, borderRadius: 24 },
  questionHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 11 },
  questionTitle: lay.title,
  questionBody: { ...lay.body, marginBottom: 4 },
  closedBox: { ...lay.tint, marginHorizontal: -8, borderRadius: 24, gap: 8 },
  closedTitle: lay.lead,
  closedLine: lay.body,
  block: { ...lay.entry, gap: 8 },
  blockTitle: lay.label,
  current: lay.body,
  strong: { fontWeight: '800' },
  blurb: { ...lay.quiet, marginBottom: 2 },
  saveError: lay.warn,
  notice: lay.warn,
  footnote: lay.quiet,
});

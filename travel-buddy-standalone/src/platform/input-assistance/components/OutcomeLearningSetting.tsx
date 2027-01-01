/**
 * The OD-INPUT-1 opt-in, as a self-contained settings row.
 *
 * "Explicit opt-in, off by default, purpose-limited, and separated from core
 * assistance." How each clause shows up here:
 *   - EXPLICIT: turning the switch on does not grant anything. It opens the
 *     disclosure (outcomeLearning.ts OUTCOME_DISCLOSURE_BODY) and only "Allow"
 *     sends the grant — with the version of the words shown, which the server
 *     checks against the version it stamps.
 *   - OFF BY DEFAULT: the switch reflects the SERVER's answer and starts off.
 *   - PURPOSE-LIMITED: the words say what is kept, for what, for how long.
 *   - SEPARATED: nothing about suggestions changes either way; the row says so.
 *   - WITHDRAWAL IS ONE TAP, and the row says whether what was kept was deleted
 *     now or will expire — a failed delete is reported, not hidden.
 *
 * An UNREADABLE setting renders as unreadable with a retry — never as "off",
 * which would invite the person to re-grant a consent they already gave or hide
 * one they came here to withdraw.
 *
 * Rendered by app/settings/index.tsx behind `input_outcome_learning_enabled`;
 * it also hides itself when the server says the setting is not offered, unless
 * the person is still opted in (they must always be able to withdraw).
 */
import React, { useCallback, useEffect, useState, useRef } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { choice, field, people } from '../../../components/ui/formKit.tsx';
import { SettingsSwitch } from '../../../components/settings/SettingsUI.tsx';
import { space } from '../../../theme/tokens.ts';
import { brand, corner } from '../../../theme/brand.ts';
import {
  OUTCOME_DISCLOSURE_BODY,
  OUTCOME_DISCLOSURE_TITLE,
  applyOutcomeConsent,
  currentOutcomeAccount,
  currentOutcomeScope, isCurrentOutcomeScope, subscribeOutcomeScope, holdOutcomeWithdrawal, clearOutcomeWithdrawal, hasOutcomeWithdrawalHold,
  stateGrantsOutcomes,
  type OutcomeConsentState,
} from '../services/outcomeLearning.ts';
import {
  readOutcomeConsent as defaultRead,
  writeOutcomeConsent as defaultWrite,
  type OutcomeConsentRead,
  type OutcomeConsentWrite,
} from '../services/outcomeLearningTransport.ts';

export interface OutcomeLearningSettingProps {
  read?: () => Promise<OutcomeConsentRead>;
  write?: (enabled: boolean) => Promise<OutcomeConsentWrite>;
}

type View_ =
  | { kind: 'loading' }
  | { kind: 'unreadable' }
  | { kind: 'ready'; state: OutcomeConsentState };

export function OutcomeLearningSetting({ read = defaultRead, write = defaultWrite }: OutcomeLearningSettingProps) {
  const [view, setView] = useState<View_>({ kind: 'loading' });
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [pendingWithdrawal, setPendingWithdrawal] = useState(false);
  const request = useRef(0);
  const mounted = useRef(true);

  const load = useCallback(async () => {
    const id = ++request.current;
    const scope = currentOutcomeScope();
    setView({ kind: 'loading' });
    const r = await read().catch(() => ({ status: 'unreadable' } as const));
    if (!mounted.current || id !== request.current) return;
    if (!isCurrentOutcomeScope(scope)) { setView({ kind: 'unreadable' }); return; }
    if (r.status === 'ok') {
      setView({ kind: 'ready', state: r.state });
      const pending = hasOutcomeWithdrawalHold(scope.account) && r.state.enabled;
      setPendingWithdrawal(pending);
      if (pending) setNote('Learning is paused on this device. Retry to turn it off for your account.');
      applyOutcomeConsent(scope.account, stateGrantsOutcomes(r.state), r.state.consentedAt);
    } else {
      setView({ kind: 'unreadable' });
    }
  }, [read]);

  useEffect(() => {
    mounted.current = true;
    let account = currentOutcomeAccount();
    const stop = subscribeOutcomeScope(() => {
      if (account === currentOutcomeAccount()) return;
      account = currentOutcomeAccount();
      request.current += 1;
      setBusy(false); setReviewing(false); setNote(null); setPendingWithdrawal(false);
      void load();
    });
    void load();
    return () => { mounted.current = false; request.current += 1; stop(); };
  }, [load]);

  const commit = useCallback(
    async (enabled: boolean) => {
      const account = currentOutcomeAccount();
      if (account && !enabled) { holdOutcomeWithdrawal(account); setPendingWithdrawal(true); }
      const scope = currentOutcomeScope();
      const id = ++request.current;
      setBusy(true);
      setNote(null);
      const w = await write(enabled).catch(() => ({ status: 'failed' } as const));
      if (!mounted.current || id !== request.current) return;
      if (!isCurrentOutcomeScope(scope)) { setBusy(false); setView({ kind: 'unreadable' }); return; }
      setBusy(false);
      setReviewing(false);
      if (w.status === 'ok' && (enabled ? stateGrantsOutcomes(w.state) : !w.state.enabled && !!w.state.withdrawnAt)) {
        setPendingWithdrawal(false);
        setView({ kind: 'ready', state: w.state });
        if (enabled && scope.account && stateGrantsOutcomes(w.state)) clearOutcomeWithdrawal(scope.account);
        applyOutcomeConsent(scope.account, stateGrantsOutcomes(w.state), w.state.consentedAt);
        if (!enabled) {
          setNote(
            w.countersErased === true
              ? 'Turned off. What we kept has been deleted.'
              : w.countersErased === false
                ? 'Turned off. What we kept will be deleted within 30 days.'
                : 'Turned off. We couldn’t confirm whether what we kept was deleted.',
          );
        }
        return;
      }
      if (w.status === 'stale_disclosure') {
        setNote('This explanation has changed. Please read it again.');
        void load();
        return;
      }
      if (w.status === 'unavailable') {
        setNote('This setting isn’t available yet.');
        return;
      }
      setNote(enabled ? 'Your change couldn’t be saved. Please try again.'
        : 'Learning is paused on this device. Turning it off for your account couldn’t be saved. Please retry.');
    },
    [write, load],
  );

  if (view.kind === 'loading') return null;

  if (view.kind === 'unreadable') {
    return (
      <View style={styles.card} testID="outcome-learning-unreadable">
        <Text style={styles.title}>{OUTCOME_DISCLOSURE_TITLE}</Text>
        <Text style={styles.body}>This setting couldn’t be loaded.</Text>
        <Pressable accessibilityRole="button" style={({ pressed }) => [people.act, styles.quiet, pressed && choice.pressed]} onPress={() => void load()} testID="outcome-learning-retry">
          <Text style={[people.actText, styles.quietText]}>Try again</Text>
        </Pressable>
      </View>
    );
  }

  const { state } = view;
  // Offered, or still on (a person can always withdraw).
  if (!state.available && !state.enabled) return null;

  return (
    <View style={styles.card} testID="outcome-learning-setting">
      <View style={styles.row}>
        <Text style={styles.title}>{OUTCOME_DISCLOSURE_TITLE}</Text>
        <SettingsSwitch
          value={(state.enabled && !pendingWithdrawal) || reviewing}
          disabled={busy}
          onValueChange={(next) => {
            if (next) {
              setNote(null);
              setReviewing(true);
            } else if (reviewing) {
              setReviewing(false);
            } else {
              void commit(false);
            }
          }}
          accessibilityLabel={OUTCOME_DISCLOSURE_TITLE}
          testID="outcome-learning-switch"
        />
      </View>
      <Text style={field.hint}>Your suggestions work the same either way.</Text>
      {pendingWithdrawal ? <Pressable accessibilityRole="button" disabled={busy}
        style={({ pressed }) => [people.act, styles.quiet, pressed && choice.pressed]} onPress={() => void commit(false)} testID="outcome-learning-retry-withdrawal">
        <Text style={[people.actText, styles.quietText]}>Retry withdrawal</Text>
      </Pressable> : null}
      {reviewing ? (
        <View style={styles.review} testID="outcome-learning-disclosure">
          <Text style={styles.body}>{OUTCOME_DISCLOSURE_BODY}</Text>
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              style={({ pressed }) => [people.act, styles.quiet, pressed && choice.pressed]}
              onPress={() => setReviewing(false)}
              testID="outcome-learning-decline"
            >
              <Text style={[people.actText, styles.quietText]}>Not now</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              style={({ pressed }) => [people.act, pressed && choice.pressed]}
              onPress={() => void commit(true)}
              testID="outcome-learning-allow"
            >
              <Text style={people.actText}>Allow</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
      {note ? (
        <Text style={field.hint} accessibilityLiveRegion="polite" testID="outcome-learning-note">
          {note}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: space.lg, borderRadius: corner.tile, backgroundColor: brand.soft, gap: space.md },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md },
  title: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink, flexShrink: 1 },
  body: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink },
  review: { gap: space.md },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  quiet: { alignSelf: 'flex-start', backgroundColor: brand.paper },
  quietText: { color: brand.ink },
});

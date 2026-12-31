/**
 * Global Input Intelligence — §24 Paste Intelligence: the REVIEW SCREEN
 * (flow GII-F08, census G154–G157, G161, G162).
 *
 *   paste → "Find places" → the server classifies it and resolves every item
 *   through the shared gateway (it writes nothing) → THIS SCREEN shows each item
 *   with its status and candidates → the person ticks what they want →
 *   "Add N" → `onConfirm` persists exactly those, through the field's own path.
 *
 * §24: "Bulk extraction must always lead to a review screen before persistent
 * mutation." Nothing reaches `onConfirm` without a tap on the confirm button,
 * and a partial answer is never pre-ticked (see `pasteReview.ts`).
 *
 * Every state is true: reading → a spinner; a failed read → the reason and
 * Retry (never an empty review); per item, `failed` / `no_match` /
 * `unsupported` each say which one it is; a write that fails comes back and
 * stays on screen with Retry.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'; import { Modal, DraftDismiss, DraftInput } from '../../../components/ui/Modal.tsx'; import { ClockRoom } from '../../../components/ui/ClockRoom.tsx';
import { Check, AlertTriangle, X } from 'lucide-react-native'; import { KeyboardSafeView } from '../../../components/ui/KeyboardSafeView.tsx';
import { DANGER, choice, field, sheet } from '../../../components/ui/formKit.tsx';
import { icon as iconToken, space } from '../../../theme/tokens.ts';
import { brand, corner, voice } from '../../../theme/brand.ts';
import type { InputContext } from '../types/inputContext.ts'; import type { InputSuggestion } from '../types/inputSuggestion.ts';
import { webState } from '../../../lib/spokenOnWeb.ts';
import { extractPastedEntities } from './pasteExtraction.ts'; import { usePrefersReducedMotion } from '../components/reducedMotion.ts';
import {
  acceptedDestinations,
  destinationFromCandidate,
  initialSelection,
  itemStatusCopy,
  reviewSummary,
  toggleSelection, pickOnly, firstOnly, pickedCandidate,
  type PasteDestination,
  type PasteExtraction,
  type PasteSelection,
} from './pasteReview.ts';

export interface PasteReviewSheetProps {
  visible: boolean;
  context: InputContext;
  fieldId: string;
  /** What the confirm button adds, e.g. "destination". */
  noun?: string;
  onClose: () => void;
  /**
   * Persist exactly the ticked destinations. Resolve with the ones that could
   * NOT be saved (empty when all were); they stay on screen with Retry.
   */
  onConfirm?: (destinations: PasteDestination[]) => Promise<PasteDestination[]>;
  /** Optional input accessory rendered beside the paste box (e.g. a dictation button). */
  renderInputAccessory?: (append: (text: string) => void) => React.ReactNode; /** census G159: a field that takes ONE place — the picked candidate goes here instead of `onConfirm`; resolve false to keep the review open. */ onPick?: (candidate: InputSuggestion) => Promise<boolean>; composeTitle?: string; composeHelp?: string;
}

type Phase = 'compose' | 'extracting' | 'error' | 'review' | 'applying';

export function PasteReviewSheet({
  visible,
  context,
  fieldId,
  noun = 'destination',
  onClose,
  onConfirm,
  renderInputAccessory, onPick, composeTitle, composeHelp,
}: PasteReviewSheetProps) {
  const [text, setText] = useState('');
  const [typing, setTyping] = useState(false);
  const [phase, setPhase] = useState<Phase>('compose');
  const [error, setError] = useState<{ message: string; retryable: boolean } | null>(null);
  const [extraction, setExtraction] = useState<PasteExtraction | null>(null);
  const [selection, setSelection] = useState<PasteSelection>({});
  const [applyFailed, setApplyFailed] = useState<number>(0);
  const abortRef = useRef<AbortController | null>(null);
  // §46 census G351: the OS "reduce motion" setting stops the slide.
  const reduceMotion = usePrefersReducedMotion();

  useEffect(() => {
    if (!visible) {
      abortRef.current?.abort();
      setText('');
      setPhase('compose');
      setError(null);
      setExtraction(null);
      setSelection({});
      setApplyFailed(0);
    }
  }, [visible]);
  useEffect(() => () => abortRef.current?.abort(), []); // also when it is no longer drawn at all

  const extract = useCallback(async () => {
    const pasted = text.trim();
    if (!pasted) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setPhase('extracting');
    setError(null);
    setApplyFailed(0);
    const res = await extractPastedEntities({ context, fieldId, text: pasted }, ctrl.signal);
    if (ctrl.signal.aborted) return;
    if (!res.ok) {
      setError({ message: res.error, retryable: res.retryable });
      setPhase('error');
      return;
    }
    setExtraction(res.data);
    setSelection(onPick ? firstOnly(initialSelection(res.data.items)) : initialSelection(res.data.items));
    setPhase('review');
  }, [text, context, fieldId, onPick]);

  const chosen = useMemo(
    () => (extraction ? acceptedDestinations(extraction.items, selection) : []),
    [extraction, selection],
  );
  const summary = useMemo(() => (extraction ? reviewSummary(extraction.items) : null), [extraction]);

  const confirm = useCallback(async () => {
    if (!extraction || chosen.length === 0) return;
    setPhase('applying');
    let failed: PasteDestination[];
    try {
      failed = onPick ? await pickOne(onPick, extraction.items, selection, chosen) : await onConfirm!(chosen);
    } catch {
      failed = chosen;
    }
    if (failed.length === 0) {
      onClose();
      return;
    }
    // Keep ONLY what failed ticked, so Retry re-sends those and nothing twice.
    const failedIdx = new Set(failed.map((d) => d.itemIndex));
    setSelection((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => failedIdx.has(Number(k)))));
    setApplyFailed(failed.length);
    setPhase('review');
  }, [extraction, chosen, onConfirm, onClose, onPick, selection]);

  const append = useCallback((more: string) => {
    setText((prev) => (prev.trim() ? `${prev.replace(/\s+$/, '')}\n${more}` : more));
  }, []);

  const plural = (n: number) => `${n} ${noun}${n === 1 ? '' : 's'}`;

  const confirmLabel = applyFailed > 0 ? 'Try again' : chosen.length === 0 ? 'Tick what to add' : `Add ${plural(chosen.length)}`;

  return (
    <Modal
      visible={visible} dirty={text.trim() !== ''}
      animationType={reduceMotion ? 'none' : 'slide'}
      onRequestClose={onClose}
      statusBarTranslucent
      testID="paste-review-modal"
    >
      <ClockRoom /><View style={styles.screen} testID="paste-review-sheet" accessibilityViewIsModal>
        <View style={styles.header}>
          <Text style={styles.title} accessibilityRole="header">
            {phase === 'review' || phase === 'applying' ? 'Review before adding' : (composeTitle ?? 'Paste a list, link or coordinates')}
          </Text>
          <DraftDismiss onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" style={sheet.close} hitSlop={8} testID="paste-close">
            <X size={22} strokeWidth={2.3} color={brand.ink} />
          </DraftDismiss>
        </View>

        {phase === 'compose' || phase === 'error' ? (
          <KeyboardSafeView contentContainerStyle={styles.body}>
            <Text style={field.hint}>
              {composeHelp ?? 'One stop per line, a Google Maps, Apple Maps or OpenStreetMap link, or coordinates. Nothing is added until you review it.'}
            </Text>
            <View style={styles.inputRow}>
              <DraftInput
                value={text}
                onChangeText={setText}
                multiline
                placeholder={'Da Nang\nHoi An\nhttps://maps.google.com/…'}
                placeholderTextColor={brand.secondary}
                onFocus={() => setTyping(true)}
                onBlur={() => setTyping(false)}
                style={[field.box, field.many, field.typed, styles.input, typing && field.on]}
                accessibilityLabel="Pasted list, link or coordinates"
                testID="paste-input"
                autoCorrect={false}
              />
              {renderInputAccessory ? renderInputAccessory(append) : null}
            </View>
            {phase === 'error' && error ? (
              <View style={styles.errorBox} accessibilityRole="alert" testID="paste-error">
                <AlertTriangle size={iconToken.s20} strokeWidth={2.3} color={DANGER} />
                <Text style={[field.error, styles.errorText]}>{error.message}</Text>
              </View>
            ) : null}
            <Pressable
              onPress={extract}
              disabled={!text.trim()}
              accessibilityRole="button"
              accessibilityState={{ disabled: !text.trim() }}
              style={({ pressed }) => [sheet.main, !text.trim() && sheet.mainOff, pressed && choice.pressed]}
              testID={phase === 'error' ? 'paste-retry' : 'paste-extract'}
            >
              <Text style={[sheet.mainText, !text.trim() && sheet.mainTextOff]}>{phase === 'error' && error?.retryable ? 'Try again' : 'Find places'}</Text>
            </Pressable>
          </KeyboardSafeView>
        ) : null}

        {phase === 'extracting' ? (
          <View style={styles.center} testID="paste-loading">
            <ActivityIndicator color={brand.ink} />
            <Text style={field.hint}>Reading your paste…</Text>
          </View>
        ) : null}

        {(phase === 'review' || phase === 'applying') && extraction && summary ? (
          <>
            <ScrollView style={styles.list} contentContainerStyle={styles.listBody}>
              <Text style={field.hint} testID="paste-summary">
                {summary.resolved} found
                {summary.noMatch ? ` · ${summary.noMatch} not matched` : ''}
                {summary.failed ? ` · ${summary.failed} couldn’t be checked` : ''}
                {summary.unsupported ? ` · ${summary.unsupported} unreadable link${summary.unsupported === 1 ? '' : 's'}` : ''}
              </Text>
              {extraction.truncated ? (
                <Text style={[field.hint, styles.warn]} testID="paste-truncated">Only the first {extraction.items.length} items were read.</Text>
              ) : null}
              {applyFailed > 0 ? (
                <View style={styles.errorBox} accessibilityRole="alert" testID="paste-apply-error">
                  <AlertTriangle size={iconToken.s20} strokeWidth={2.3} color={DANGER} />
                  <Text style={[field.error, styles.errorText]}>
                    {onPick ? 'That place couldn’t be used. Try again.' : `${plural(applyFailed)} couldn’t be added. The others were saved. Try again for these.`}
                  </Text>
                </View>
              ) : null}
              {extraction.items.map((item) => {
                const note = itemStatusCopy(item);
                const bad = item.status === 'failed' || item.status === 'unsupported';
                return (
                  <View key={item.index} style={styles.item} testID={`paste-item-${item.index}`}>
                    <View style={styles.itemHead}>
                      <Text style={styles.itemText} numberOfLines={2}>{item.query ?? item.raw}</Text>
                      {item.dayLabel || item.timeHint ? (
                        <Text style={field.hint}>{[item.dayLabel, item.timeHint].filter(Boolean).join(' · ')}</Text>
                      ) : null}
                    </View>
                    {item.candidates.map((c, ci) => {
                      if (!destinationFromCandidate(c)) return null;
                      const checked = selection[item.index] === ci;
                      return (
                        <Pressable
                          key={c.id}
                          onPress={() => setSelection((prev) => (onPick ? pickOnly : toggleSelection)(prev, item.index, ci))}
                          accessibilityRole={onPick ? 'radio' : 'checkbox'}
                          accessibilityState={{ checked }} {...webState({ checked }, 'checkbox')}
                          accessibilityLabel={`${c.label}${c.subtitle ? `, ${c.subtitle}` : ''}`}
                          style={({ pressed }) => [styles.candidate, checked && choice.on, pressed && choice.pressed]}
                          testID={`paste-candidate-${item.index}-${ci}`}
                        >
                          <View style={[styles.box, checked && styles.boxOn]}>
                            {checked ? <Check size={iconToken.s18} strokeWidth={3} color={brand.ink} /> : null}
                          </View>
                          <View style={{ flex: 1 }}>
                            <Text style={[styles.candidateLabel, checked && choice.textOn]}>{c.label}</Text>
                            {c.subtitle ? <Text style={[field.hint, checked && choice.smallOn]}>{c.subtitle}</Text> : null}
                          </View>
                        </Pressable>
                      );
                    })}
                    {note ? (
                      <Text style={bad ? field.error : field.hint} testID={`paste-item-status-${item.index}`}>
                        {note}
                      </Text>
                    ) : null}
                  </View>
                );
              })}
            </ScrollView>
            <View style={styles.footer}>
              <Pressable onPress={() => setPhase('compose')} accessibilityRole="button" style={({ pressed }) => [sheet.second, pressed && choice.pressed]} testID="paste-edit">
                <Text style={sheet.secondText}>Edit paste</Text>
              </Pressable>
              <Pressable
                accessibilityLabel={phase === 'applying' ? 'Adding items' : confirmLabel}
                onPress={confirm}
                disabled={chosen.length === 0 || phase === 'applying'}
                accessibilityRole="button"
                accessibilityState={{ busy: Boolean(phase === 'applying'), disabled: chosen.length === 0 || phase === 'applying' }}
                style={({ pressed }) => [sheet.main, styles.grow, chosen.length === 0 && sheet.mainOff, pressed && choice.pressed]}
                testID="paste-confirm"
              >
                {phase === 'applying' ? (
                  <ActivityIndicator color={brand.ink} />
                ) : (
                  <Text style={[sheet.mainText, chosen.length === 0 && sheet.mainTextOff]}>
                    {confirmLabel}
                  </Text>
                )}
              </Pressable>
            </View>
          </>
        ) : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, width: '100%', maxWidth: 640, alignSelf: 'center', backgroundColor: brand.paper, paddingTop: space.xl, paddingHorizontal: 20 },
  header: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: space.md, paddingBottom: space.lg },
  title: { ...voice.section, color: brand.ink, flex: 1, paddingTop: 5 },
  body: { gap: space.lg, paddingBottom: space.lg },
  warn: { color: brand.ink, fontWeight: '600' },
  inputRow: { flexDirection: 'row', gap: space.sm, alignItems: 'flex-start' },
  input: { flex: 1, minHeight: 180 },
  errorBox: { flexDirection: 'row', gap: space.sm, alignItems: 'flex-start' },
  errorText: { flexShrink: 1 },
  grow: { flex: 1 },
  center: { alignItems: 'center', gap: space.md, paddingTop: space.xxxl },
  list: { flex: 1 },
  listBody: { gap: space.md, paddingBottom: space.lg },
  item: { backgroundColor: brand.soft, borderRadius: corner.tile, padding: 14, gap: space.sm },
  itemHead: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: space.xs },
  itemText: { ...voice.card, color: brand.ink, flexShrink: 1 },
  candidate: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 60, paddingVertical: 10, paddingHorizontal: 14, borderRadius: 18, backgroundColor: brand.paper },
  candidateLabel: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  box: { width: 26, height: 26, borderRadius: 9, borderWidth: 2, borderColor: '#7D7D84', alignItems: 'center', justifyContent: 'center' },
  boxOn: { backgroundColor: brand.orange, borderColor: brand.orange },
  footer: { flexDirection: 'row', gap: space.sm, paddingVertical: space.lg, alignItems: 'center' },
});

/**
 * census G159: hand the one ticked candidate to the field. Resolves with the
 * destinations still to retry — none when the field took the pick.
 */
async function pickOne(
  onPick: (candidate: InputSuggestion) => Promise<boolean>,
  items: Parameters<typeof pickedCandidate>[0],
  selection: PasteSelection,
  chosen: PasteDestination[],
): Promise<PasteDestination[]> {
  const candidate = pickedCandidate(items, selection);
  return candidate && (await onPick(candidate)) ? [] : chosen;
}

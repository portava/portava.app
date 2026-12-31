/**
 * TrustScoreInfoSheet
 *
 * Bottom sheet explaining the trust score formula to the owner.
 * Shows each factor, its earned points, maximum, and an actionable hint when
 * the factor is not yet maxed.
 *
 * Rendered as a plain Modal so it requires no extra dependencies.
 */
import React from 'react';
import {
  View, Text, Pressable, ScrollView, StyleSheet,
} from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { AlertTriangle, Check, X } from 'lucide-react-native';
import type { TrustScoreBreakdown, TrustScoreFactor } from '../../types/models.ts';
import { brand, corner, displayText, voice } from '../../theme/brand.ts';
import { avatar, icon } from '../../theme/tokens.ts';
import { BASIS_NOTE } from '../../features/passport/useTrustProjection.ts';

/** The two states a factor can be in beside "not yet": reached, and taken away. */
const REACHED = '#2E7D5B';
const TAKEN = '#B3261E';

interface Props {
  visible: boolean;
  onClose: () => void;
  score: number | null;
  label: string | null;
  breakdown: TrustScoreBreakdown | null;
}

function FactorRow({ factor }: { factor: TrustScoreFactor }) {
  const isPenalty = factor.maxPoints < 0;
  const isEarned = factor.points !== 0;
  const isMaxed = factor.maxed;

  const accentColor = isPenalty ? TAKEN : isMaxed ? REACHED : brand.ink;

  return (
    <View style={fr.row}>
      <View style={[fr.mark, isPenalty ? fr.markTaken : isMaxed && fr.markReached]}>
        {isPenalty ? (
          <AlertTriangle size={14} color={brand.paper} strokeWidth={2.4} />
        ) : isMaxed ? (
          <Check size={15} color={brand.paper} strokeWidth={3} />
        ) : null}
      </View>

      <View style={fr.body}>
        <Text style={[fr.label, !(isEarned || isPenalty) && fr.labelOpen]}>
          {factor.label}
        </Text>
        {factor.hint ? (
          <Text style={fr.hint}>{factor.hint}</Text>
        ) : null}
      </View>

      <Text style={[fr.points, { color: accentColor }]}>
        {isPenalty
          ? `${factor.points}`
          : `+${factor.points} / ${factor.maxPoints}`}
      </Text>
    </View>
  );
}

/**
 * What a standing RESTS ON — the explanation the app already ships.
 *
 * These are the user-facing sentences of `BASIS_NOTE` in
 * `src/features/passport/useTrustProjection.ts`, which `TrustScreen` already
 * prints beside each domain row.
 *
 * They replace the former `TierGuide`, whose five band names ("Trusted
 * Traveler", "Community Member", "Growing Traveler", "New Explorer", "Getting
 * Started") were a SECOND standing vocabulary that disagreed with the server's
 * own words on the same screen. The server owns the word — `presentationWord`
 * in `artifacts/api-server/src/services/passport/PassportProjectionService.ts`
 * returns Excellent / Strong / Established / Building / New on different
 * boundaries — so a 62 was "Established" to the server and "Community Member"
 * to the guide that existed to explain it. The guide is gone; the server's word
 * is rendered verbatim and this block explains what it rests on.
 *
 * Only the two sentences that describe a BASIS are listed. `BASIS_NOTE`'s
 * `unavailable` copy ("Trust records are unavailable right now.") is a live
 * outage state, not a basis, and stating it here when records are readable
 * would report an outage as a fact — the failure mode #471 removed elsewhere.
 * `measured` and `not_applicable` map to `null` by design: an annotation
 * printed on every row is decoration, not a distinction.
 *
 * IMPORTED from `BASIS_NOTE` rather than re-typed, so a third vocabulary is
 * impossible rather than merely detectable.
 * `TrustScoreInfoSheet.basis.component.test.tsx` still reads the sentences back
 * out of `deriveTrustView`, which keeps the assertion honest if the constant is
 * ever re-inlined.
 */
const BASIS_LINES: readonly string[] = [
  BASIS_NOTE.partial,
  BASIS_NOTE.substituted,
].filter((s): s is string => typeof s === 'string' && s.length > 0);

function BasisGuide() {
  return (
    <View style={bg.wrap}>
      {BASIS_LINES.map((line, i) => (
        <View key={line}>
          {i > 0 ? <View style={s.divider} /> : null}
          <View style={bg.row}>
            <Text style={bg.line}>{line}</Text>
          </View>
        </View>
      ))}
    </View>
  );
}

export function TrustScoreInfoSheet({ visible, onClose, score, label, breakdown }: Props) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <Pressable accessible={false} style={s.backdrop} onPress={onClose} testID="trust-sheet-backdrop" />
      <View style={s.sheet}>
        <View style={s.cover}>
          <View style={s.handle} />
          <View style={s.header}>
            <Text style={s.title} accessibilityRole="header">Trust Score</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close trust score information" onPress={onClose} hitSlop={12} style={({ pressed }) => [s.closeBtn, pressed && s.pressed]} testID="trust-sheet-close">
              <X size={21} color={brand.ink} strokeWidth={2.4} />
            </Pressable>
          </View>

          {/* Current score */}
          {score != null ? (
            <View style={s.scoreRow}>
              <Text style={[displayText(88), s.scoreNum]} maxFontSizeMultiplier={1.3}>{Math.round(score)}</Text>
              <View style={s.scoreText}>
                <Text style={s.scoreDenom}>/ 100</Text>
                {label ? <Text style={s.scoreLabel}>{label}</Text> : null}
              </View>
            </View>
          ) : null}
        </View>

        <ScrollView
          style={s.scroll}
          contentContainerStyle={s.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          {breakdown ? (
            <>
              <Text style={s.sectionTitle} accessibilityRole="header">How your score is calculated</Text>
              <View style={s.factorsCard}>
                {breakdown.factors.map((f, i) => (
                  <View key={f.key}>
                    {i > 0 ? <View style={s.divider} /> : null}
                    <FactorRow factor={f} />
                  </View>
                ))}
              </View>
              <Text style={s.footerNote}>
                Scores update within minutes of a qualifying action. Safety flags are reviewed by the Rumazi team.
              </Text>
            </>
          ) : (
            <>
              <Text style={s.sectionTitle} accessibilityRole="header">How it works</Text>
              <Text style={s.bodyText}>
                Your Trust Score (0 to 100) reflects your overall standing in the Rumazi community.
                It is calculated from ID verification, passport stamps, account age, buddy reviews,
                and safety history.
              </Text>
              <Text style={[s.sectionTitle, s.sectionNext]}>What a standing rests on</Text>
              <Text style={s.bodyText}>
                Each area of your Passport carries the standing Rumazi measured for it. Where a
                standing is not a direct measurement, the Passport says so beside the word:
              </Text>
              <View style={{ marginTop: 10 }}>
                <BasisGuide />
              </View>
              <Text style={s.footerNote}>
                A standing shown without a note was measured from your own record.
              </Text>
            </>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

// ─── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(20,20,22,0.55)' },
  sheet: { backgroundColor: brand.paper, borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card, paddingBottom: 24, maxHeight: '86%', overflow: 'hidden' },
  cover: { backgroundColor: brand.ink, paddingTop: 10, paddingBottom: 18, paddingLeft: 22, paddingRight: 16 },
  handle: { width: 40, height: 4, borderRadius: 2, backgroundColor: '#74747C', alignSelf: 'center', marginBottom: 14 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  title: { ...voice.section, color: brand.paper, flex: 1 },
  closeBtn: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  scoreRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 12 },
  scoreNum: { color: brand.orange, fontVariant: ['tabular-nums'] },
  scoreText: { flex: 1, paddingBottom: 12, gap: 1 },
  scoreDenom: { ...voice.button, color: brand.onInk },
  scoreLabel: { ...voice.card, color: brand.paper },
  scroll: { flexShrink: 1 },
  scrollContent: { paddingHorizontal: 22, paddingTop: 24, paddingBottom: 24 },
  sectionTitle: { ...voice.card, color: brand.ink, marginBottom: 8 },
  sectionNext: { marginTop: 28 },
  factorsCard: {},
  divider: { height: 1, backgroundColor: brand.line },
  footerNote: { fontSize: 14, lineHeight: 20, letterSpacing: -0.15, color: brand.secondary, marginTop: 18 },
  bodyText: { fontSize: 16, lineHeight: 23, letterSpacing: -0.25, color: brand.ink },
});

const fr = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', paddingVertical: 14, gap: 14 },
  mark: { width: icon.s24, height: icon.s24, borderRadius: icon.s24 / 2, borderWidth: 2, borderColor: brand.secondary, borderStyle: 'dashed', alignItems: 'center', justifyContent: 'center' },
  markReached: { backgroundColor: REACHED, borderColor: REACHED, borderStyle: 'solid' },
  markTaken: { backgroundColor: TAKEN, borderColor: TAKEN, borderStyle: 'solid' },
  body: { flex: 1, gap: 3 },
  label: { ...voice.button, fontSize: 17, lineHeight: 22, color: brand.ink },
  labelOpen: { color: brand.secondary },
  hint: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: brand.secondary },
  points: { ...voice.button, lineHeight: 22, fontVariant: ['tabular-nums'], textAlign: 'right' },
});

const bg = StyleSheet.create({
  wrap: {},
  row: { paddingVertical: 14 },
  line: { ...voice.button, lineHeight: 22, color: brand.ink },
});

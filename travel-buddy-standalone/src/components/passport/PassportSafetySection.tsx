/**
 * PassportSafetySection — Safety & Trust dossier block.
 * Shows verification levels + trust score on an ink panel: a checked line has a filled tick, an open one a ring.
 * Only shows truthful backend data — never fabricates verification states.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Check } from 'lucide-react-native';
import type { VerificationLevelStatus } from '../VerificationLevelsRail.tsx';
import { brand, corner, displayText, voice } from '../../theme/brand.ts';
import { avatar, dot } from '../../theme/tokens.ts'; import { basicVerifiedSubtitle } from '../../lib/verification.ts';

interface Props {
  levels: VerificationLevelStatus;
  trustScore?: number | null;
  trustLabel?: string | null;
  noSafetyFlags?: boolean;
  isOwner?: boolean;
  onPrivacySettings?: () => void;
}

interface LevelRowProps {
  label: string;
  subtitle: string;
  active: boolean;
  first?: boolean;
}

function LevelRow({ label, subtitle, active, first }: LevelRowProps) {
  return (
    <View style={[r.row, !first && r.divider]}>
      <View style={[r.mark, active && r.markActive]}>
        {active ? <Check size={18} color={brand.ink} strokeWidth={3} /> : null}
      </View>
      <View style={r.text}>
        <Text style={r.label}>{label}</Text>
        <Text style={r.sub}>{subtitle}</Text>
      </View>
      <Text style={[r.state, active && r.stateActive]}>
        {active ? 'Verified' : 'Not yet'}
      </Text>
    </View>
  );
}

/** Verified is a state, so it has its own colour: 10:1 on ink, and under the ink tick. */
const VERIFIED = '#3DDC97';

const r = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 14 },
  divider: { borderTopWidth: 1, borderTopColor: brand.inkLine },
  mark: { width: avatar.s32, height: avatar.s32, borderRadius: avatar.s32 / 2, borderWidth: 2, borderColor: '#74747C', borderStyle: 'dashed', alignItems: 'center', justifyContent: 'center' },
  markActive: { backgroundColor: VERIFIED, borderColor: VERIFIED, borderStyle: 'solid' },
  text: { flex: 1, gap: 1 },
  label: { ...voice.button, fontSize: 17, lineHeight: 21, color: brand.paper },
  sub: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: brand.onInk },
  state: { ...voice.button, fontSize: 14, lineHeight: 18, color: brand.onInk },
  stateActive: { color: VERIFIED },
});

export function PassportSafetySection({
  levels, trustScore, trustLabel, noSafetyFlags = true, isOwner, onPrivacySettings,
}: Props) {
  return (
    <View style={s.section}>
      <Text style={s.headingTitle} accessibilityRole="header">Safety and trust</Text>

      {/* Trust Score row */}
      {trustScore != null ? (
        <View style={s.trustRow}>
          <Text style={[displayText(68), s.trustScore]} maxFontSizeMultiplier={1.3}>{Math.round(trustScore)}</Text>
          <View style={s.trustText}>
            <Text style={s.trustLabel}>Trust score, out of 100</Text>
            {trustLabel ? (
              <Text style={s.trustLabelText}>{trustLabel}</Text>
            ) : null}
          </View>
        </View>
      ) : null}

      {/* Verification levels */}
      <View style={s.levels}>
        <LevelRow
          first
          label="Basic Verified"
          subtitle={basicVerifiedSubtitle(levels.identity)}
          active={levels.basicVerified}
        />
        <LevelRow
          label="Trusted Traveler"
          subtitle="Home country locked in"
          active={levels.trustedTraveler}
        />
        <LevelRow
          label="Host Verified"
          subtitle="For event & trip hosting"
          active={levels.hostVerified}
        />
        <LevelRow
          label="Buddy Verified"
          subtitle="For Rent a Buddy marketplace"
          active={levels.buddyVerified}
        />
      </View>

      {/* Safety flags summary (public-safe — never exposes count) */}
      <View style={s.flagsRow}>
        <View style={[s.flagDot, noSafetyFlags && s.flagDotOk]} />
        <Text style={s.flagsText}>
          {noSafetyFlags ? 'No active safety flags' : 'Safety record under review'}
        </Text>
      </View>
      {isOwner && onPrivacySettings ? (
        <Pressable accessibilityRole="button" onPress={onPrivacySettings} style={({ pressed }) => [s.settings, pressed && s.pressed]}>
          <Text style={s.settingsLink}>Privacy Settings</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  section: { marginHorizontal: 16, padding: 22, gap: 16, borderRadius: corner.card, backgroundColor: brand.ink },
  headingTitle: { ...voice.card, color: brand.paper },
  trustRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 14 },
  trustScore: { color: brand.paper, fontVariant: ['tabular-nums'] },
  trustText: { flex: 1, gap: 1, paddingBottom: 8 },
  trustLabel: { ...voice.print, fontSize: 13, color: brand.onInk },
  trustLabelText: { ...voice.button, color: brand.paper },
  levels: { gap: 0 },
  flagsRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  flagDot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, backgroundColor: brand.onInk },
  flagDotOk: { backgroundColor: VERIFIED },
  flagsText: { flex: 1, fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.paper },
  settings: { minHeight: 50, borderRadius: 25, paddingHorizontal: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  settingsLink: { ...voice.button, color: brand.ink },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
});

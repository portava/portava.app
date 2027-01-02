import React from 'react';
import { View, Text, ScrollView, StyleSheet, Pressable } from 'react-native';
import { BadgeCheck, CalendarCheck, Check, Handshake, House, type LucideIcon } from 'lucide-react-native';
import { brand, corner, voice } from '../theme/brand.ts';
import { avatar, color, dot, radius, space } from '../theme/tokens.ts'; import { basicVerifiedSubtitle } from '../lib/verification.ts';
import { TicketTear } from './ui/Ticket.tsx';

export interface VerificationLevelStatus {
  basicVerified: boolean;
  /** What the identity check covered, if there was one. */
  identity?: 'id' | 'id_selfie' | null;
  trustedTraveler: boolean;
  hostVerified: boolean;
  buddyVerified: boolean;
}

interface LevelCardProps {
  icon: LucideIcon;
  label: string;
  subtitle: string;
  statusLabel: string;
  active: boolean;
}

/** One level as a ticket: what it is on the body, and on the stub whether the person has it. */
function LevelCard({ icon: Icon, label, subtitle, statusLabel, active }: LevelCardProps) {
  return (
    <View style={s.card}>
      <View style={s.body}>
        <View style={[s.mark, active && s.markActive]}>
          {active ? <Check size={20} color={brand.ink} strokeWidth={3} /> : <Icon size={20} color={brand.onInk} strokeWidth={2.2} />}
        </View>
        <Text style={s.label}>{label}</Text>
        <Text style={s.subtitle}>{subtitle}</Text>
      </View>
      <TicketTear ground={brand.paper} line="#54545C" size={20} />
      <View style={s.stub}>
        <View style={[s.statusDot, active && s.statusDotActive]} />
        <Text style={[s.statusText, active && s.statusTextActive]}>{statusLabel}</Text>
      </View>
    </View>
  );
}

interface Props {
  levels: VerificationLevelStatus;
  onLearnMore?: () => void;
}

export function VerificationLevelsRail({ levels, onLearnMore }: Props) {
  return (
    <View style={s.section}>
      <View style={s.header}>
        <Text accessibilityRole="header" style={s.sectionTitle}>Verification levels</Text>
        {onLearnMore ? (
          <Pressable accessibilityRole="button" onPress={onLearnMore} hitSlop={8} style={({ pressed }) => [s.learn, pressed && s.pressed]}>
            <Text style={s.learnMore}>Learn more</Text>
          </Pressable>
        ) : null}
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={s.rail}
      >
        <LevelCard
          icon={BadgeCheck}
          label="Basic Verified"
          subtitle={basicVerifiedSubtitle(levels.identity)}
          statusLabel={levels.basicVerified ? 'Verified' : 'Not started'}
          active={levels.basicVerified}
        />
        <LevelCard
          icon={House}
          label="Trusted Traveler"
          subtitle="Home country locked"
          statusLabel={levels.trustedTraveler ? 'All good' : 'Locked'}
          active={levels.trustedTraveler}
        />
        <LevelCard
          icon={CalendarCheck}
          label="Host Verified"
          subtitle="For event hosts"
          statusLabel={levels.hostVerified ? 'Verified' : 'Not active'}
          active={levels.hostVerified}
        />
        <LevelCard
          icon={Handshake}
          label="Buddy Verified"
          subtitle="For Rent a Buddy"
          statusLabel={levels.buddyVerified ? 'Verified' : 'Not active'}
          active={levels.buddyVerified}
        />
      </ScrollView>
    </View>
  );
}

/** Verified is a state, so it has its own colour, the one of PassportSafetySection: 10:1 on ink, and under the ink tick. */
const VERIFIED = '#3DDC97';

const s = StyleSheet.create({
  section: { marginTop: space.xl, gap: 14 },
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.sm, marginHorizontal: space.lg },
  sectionTitle: { ...voice.section, flexShrink: 1, color: brand.ink },
  learn: { minHeight: 44, justifyContent: 'center', borderRadius: radius.pill, backgroundColor: brand.soft, paddingHorizontal: space.lg },
  learnMore: { ...voice.button, fontSize: 15, color: brand.ink },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  rail: { paddingHorizontal: space.lg, gap: 10 },
  // The tickets of a rail are as high as the highest of them, so the tear stands at one height.
  card: { width: 178, borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.ink },
  body: { flexGrow: 1, padding: 18, paddingBottom: 6 },
  mark: { width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.inkLine, marginBottom: 22 },
  markActive: { backgroundColor: VERIFIED },
  label: { ...voice.card, fontSize: 20, lineHeight: 23, color: brand.paper },
  subtitle: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: brand.onInk, marginTop: 4 },
  stub: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 18, paddingTop: 6, paddingBottom: 16 },
  statusDot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, backgroundColor: color.faint },
  statusDotActive: { backgroundColor: VERIFIED },
  statusText: { ...voice.button, fontSize: 15, flexShrink: 1, color: brand.onInk },
  statusTextActive: { color: VERIFIED },
});

/**
 * Small shared pieces for the Intelligence Gathering capture surfaces:
 *  - SuppressedNotice     — why prompts are hidden (disabled / emergency / paused)
 *  - PrivateLocationBadge — "location + time, prefilled and privately verified"
 *  - SentToast            — the one-tap success confirmation, as large as the question was
 *  - IntelNotice          — a screen that has nothing to ask, and says why
 *  - IntelTrouble         — what went wrong, below the control it went wrong with
 *
 * PrivateLocationBadge never renders coordinates. The traveler's location is
 * used to attach the report to a place and is kept private (visibility defaults
 * to `private`); the badge only affirms that verification happened.
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { ShieldCheck, ShieldAlert, Clock, Lock, CirclePause, CircleAlert, type LucideIcon } from 'lucide-react-native';
import { space } from '../../theme/tokens.ts';
import { brand } from '../../theme/brand.ts';
import { IntelHeadline } from './IntelModalScaffold.tsx';
import type { SuppressReason } from '../../hooks/useIntelPrompts.ts';

export function SuppressedNotice({ reason }: { reason: Exclude<SuppressReason, null> }) {
  const map = {
    disabled: {
      Icon: Lock,
      title: 'You can’t share this here yet',
      body: 'This is turned off at the moment. Nothing is being sent.',
    },
    safe_return: {
      Icon: ShieldAlert,
      title: 'Paused during Safe Return',
      body: 'While a Safe Return check-in is active we won’t ask you to share anything. Your safety comes first.',
    },
    paused: {
      Icon: CirclePause,
      title: 'You paused these questions',
      body: 'We don’t ask you about places while they are paused. You can turn them on again in Settings, under Live intel prompts.',
    },
    throttled: {
      Icon: Clock,
      title: 'Just a moment',
      body: 'You were asked about this place recently. We won’t ask again for a little while.',
    },
  }[reason];
  return <IntelNotice icon={map.Icon} title={map.title} body={map.body} />;
}

/** In place of a question: what is the matter, large, and what it means. */
export function IntelNotice({ icon: Icon, title, body, children, testID }: { icon?: LucideIcon; title: string; body: string; children?: React.ReactNode; testID?: string }) {
  return (
    <View style={styles.notice} testID={testID}>
      {Icon ? <Icon size={34} strokeWidth={2} color={brand.ink} /> : null}
      <Text accessibilityRole="header" style={styles.noticeTitle}>{title}</Text>
      <Text style={styles.noticeBody}>{body}</Text>
      {children}
    </View>
  );
}

export function IntelTrouble({ children }: { children: string }) {
  return (
    <View style={styles.trouble}>
      <CircleAlert size={20} strokeWidth={2.2} color={brand.ink} />
      <Text accessibilityRole="alert" style={styles.troubleText}>{children}</Text>
    </View>
  );
}

export function PrivateLocationBadge({
  placeName,
  verified,
  timeLabel,
}: {
  placeName?: string | null;
  verified: boolean;
  timeLabel: string;
}) {
  const Icon = verified ? ShieldCheck : ShieldAlert;
  return (
    <View style={styles.badge}>
      <Icon size={22} strokeWidth={2.2} color={brand.ink} />
      <View style={styles.badgeWords}>
        {placeName ? <Text style={styles.badgeTitle} numberOfLines={2}>{placeName}</Text> : null}
        <Text style={styles.badgeMeta}>
          {verified ? 'Your location was found, and is not shown to anyone' : 'Your location was not found'} · {timeLabel}
        </Text>
      </View>
    </View>
  );
}

export function SentToast({ label = 'Signal sent' }: { label?: string }) {
  return <View accessibilityLiveRegion="polite"><IntelHeadline words={label} /></View>;
}

const styles = StyleSheet.create({
  notice: { alignItems: 'flex-start', gap: space.md, paddingTop: space.xl },
  noticeTitle: { fontSize: 32, lineHeight: 37, fontWeight: '800', letterSpacing: -1.1, color: brand.ink, marginTop: space.sm },
  noticeBody: { fontSize: 18, lineHeight: 26, letterSpacing: -0.25, color: brand.secondary, marginBottom: space.sm },
  trouble: { flexDirection: 'row', gap: space.md, backgroundColor: brand.tint, borderRadius: 18, padding: space.lg },
  troubleText: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2, color: brand.ink },
  badge: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 44 },
  badgeWords: { flex: 1 },
  badgeTitle: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.35, color: brand.ink },
  badgeMeta: { fontSize: 15, lineHeight: 20, letterSpacing: -0.15, color: brand.secondary, fontVariant: ['tabular-nums'] },
});

/**
 * Small shared pieces for the Intelligence Gathering capture surfaces:
 *  - SuppressedNotice     — why prompts are hidden (disabled / emergency / paused)
 *  - PrivateLocationBadge — "location + time, prefilled and privately verified"
 *  - SentToast            — the one-tap success confirmation
 *
 * PrivateLocationBadge never renders coordinates. The traveler's location is
 * used to attach the report to a place and is kept private (visibility defaults
 * to `private`); the badge only affirms that verification happened.
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { ShieldCheck, ShieldAlert, Clock, Lock, CirclePause, Check } from 'lucide-react-native';
import { color, space, radius, typography } from '../../theme/tokens.ts';
import type { SuppressReason } from '../../hooks/useIntelPrompts.ts'; import { tr } from '../../i18n/index.ts';

export function SuppressedNotice({ reason }: { reason: Exclude<SuppressReason, null> }) {
  const map = {
    disabled: {
      Icon: Lock,
      tint: color.faint,
      title: tr('intel.signalsArentCollectingHereYet'),
      body: tr('intel.thisFeatureTurnedOffNothingBeingCaptured'),
    },
    safe_return: {
      Icon: ShieldAlert,
      tint: color.signal,
      title: tr('intel.pausedDuringSafeReturn'),
      body: tr('intel.whileSafeReturnCheckActiveWeWont'),
    },
    paused: {
      Icon: CirclePause,
      tint: color.warn,
      title: tr('intel.promptsArePaused'),
      body: tr('intel.youvePausedCapturePromptsCanResumeThem'),
    },
    throttled: {
      Icon: Clock,
      tint: color.mute,
      title: tr('intel.justAMoment'),
      body: tr('intel.youWereAskedAboutPlaceRecentlyWe'),
    },
  }[reason];
  const { Icon, tint, title, body } = map;
  return (
    <View style={[styles.notice, { borderColor: tint + '55' }]}>
      <Icon size={20} color={tint} />
      <View style={{ flex: 1 }}>
        <Text style={styles.noticeTitle}>{title}</Text>
        <Text style={styles.noticeBody}>{body}</Text>
      </View>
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
  return (
    <View style={styles.badge}>
      <View style={styles.badgeIcon}>
        {verified ? <ShieldCheck size={16} color={color.success} /> : <ShieldAlert size={16} color={color.warn} />}
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.badgeTitle} numberOfLines={1}>
          {placeName ? placeName : tr('intel.here')}
        </Text>
        <View style={styles.badgeMetaRow}>
          <Lock size={11} color={color.mute} />
          <Text style={styles.badgeMeta}>
            {verified ? tr('intel.locationVerifiedPrivately') : tr('intel.locationNotVerified')} · {timeLabel}
          </Text>
        </View>
      </View>
      <Clock size={14} color={color.faint} />
    </View>
  );
}

export function SentToast({ label = tr('intel.signalSent') }: { label?: string }) {
  return (
    <View style={styles.toast}>
      <Check size={16} color={color.onInk} />
      <Text style={styles.toastText}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  notice: {
    flexDirection: 'row',
    gap: space.md,
    alignItems: 'flex-start',
    padding: space.lg,
    borderRadius: radius.md,
    borderWidth: 1,
    backgroundColor: color.paperRaised,
  },
  noticeTitle: { ...typography.cardTitle, color: color.ink },
  noticeBody: { ...typography.caption, color: color.mute, marginTop: 3, lineHeight: 19 },

  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    backgroundColor: color.paperRaised,
  },
  badgeIcon: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.paper,
  },
  badgeTitle: { ...typography.cardTitle, color: color.ink },
  badgeMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  badgeMeta: { ...typography.metadata, color: color.mute, flexShrink: 1 },

  toast: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: color.ink,
    borderRadius: radius.pill,
    paddingVertical: 12,
  },
  toastText: { ...typography.button, color: color.onInk },
});

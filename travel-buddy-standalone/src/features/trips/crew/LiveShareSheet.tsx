/**
 * LiveShareSheet — bottom sheet for starting a temporary live location share
 * with selected trip crew members. Duration options: 15m / 30m / 1h.
 * Visibility is capped at "neighborhood" by default (never exact).
 */
import React, { useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, Modal, ActivityIndicator, Switch,
} from 'react-native';
import { X, Navigation, Clock } from 'lucide-react-native';
import { color, space, radius, type as t } from '../../../theme/tokens.ts';
import type { CrewMemberCard, ShareDuration, startLiveShare } from './tripCrewLocation.ts'; import { formatSpan, tr } from '../../../i18n/index.ts';

interface Props {
  visible: boolean;
  members: CrewMemberCard[];
  onDismiss: () => void;
  /** Sends the request and answers with null once the share runs, or with the reason why that is not known. */
  onStart: (options: Parameters<typeof startLiveShare>[1], durationMs: number) => Promise<string | null>;
}

const DURATIONS: { value: ShareDuration; label: string; ms: number }[] = [
  { value: '15m', label: formatSpan(15, 'minute', 'long'), ms: 15 * 60_000 },
  { value: '30m', label: formatSpan(30, 'minute', 'long'), ms: 30 * 60_000 },
  { value: '1h', label: formatSpan(1, 'hour', 'long'), ms: 60 * 60_000 },
];

const VISIBILITY_OPTIONS = [
  { value: 'city_only' as const, label: tr('tripLive.cityOnly') },
  { value: 'neighborhood' as const, label: tr('tripLive.neighborhood') },
  { value: 'nearby' as const, label: tr('tripLive.nearbyApprox') },
];

export function LiveShareSheet({ visible, members, onDismiss, onStart }: Props) {
  const [duration, setDuration] = useState<ShareDuration>('30m');
  const [visibility, setVisibility] = useState<'city_only' | 'neighborhood' | 'nearby'>('neighborhood');
  const [shareWithAll, setShareWithAll] = useState(true);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const eligibleMembers = members.filter((m) => m.canReceiveLiveShare === true && !m.ghostMode && m.statusLabel !== 'location_hidden');
  const audienceLabel = tr('tripLive.shareAllCrewMembers', { count: eligibleMembers.length });

  function toggleMember(userId: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
    setError(null);
  }

  async function handleStart() {
    // Honor the user's choice: "share with all" sends to every eligible crew
    // member; otherwise ONLY the explicitly selected members receive the share.
    const allowedIds = shareWithAll
      ? eligibleMembers.map((m) => m.userId)
      : eligibleMembers.filter((m) => selectedIds.has(m.userId)).map((m) => m.userId);

    if (allowedIds.length === 0) {
      setError(shareWithAll ? tr('tripLive.noCrewMembersShare') : tr('tripLive.selectLeastOneCrewMember'));
      return;
    }

    setLoading(true);
    setError(null);
    const problem = await onStart({ duration, visibilityLevel: visibility, allowedMemberIds: allowedIds },
      DURATIONS.find((d) => d.value === duration)!.ms);
    setLoading(false);
    if (problem) setError(problem); else onDismiss();
  }

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onDismiss}>
      <Pressable accessible={false} style={s.overlay} onPress={onDismiss} />
      <View style={s.sheet}>
        <View style={s.handle} />

        {/* Header */}
        <View style={s.head}>
          <Navigation size={18} color={color.signal} />
          <Text style={s.title}>{tr('tripLive.shareLocationTemporarily')}</Text>
          <View style={{ flex: 1 }} />
          <Pressable accessibilityRole="button" accessibilityLabel={tr('tripLive.closeLiveSharingSettings')} onPress={onDismiss} hitSlop={8}><X size={20} color={color.ink} /></Pressable>
        </View>

        <Text style={s.note}>
          {tr('tripLive.chooseAreaLabelSelectedCrewMembersCan')}
        </Text>

        {/* Duration picker */}
        <Text style={s.sectionLabel}>{tr('tripLive.duration')}</Text>
        <View style={s.options}>
          {DURATIONS.map((d) => (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: Boolean(duration === d.value) }}
              key={d.value}
              style={[s.option, duration === d.value && s.optionActive]}
              onPress={() => setDuration(d.value)}
            >
              <Clock size={13} color={duration === d.value ? color.onInk : color.ink} />
              <Text style={[s.optionText, duration === d.value && s.optionTextActive]}>
                {d.label}
              </Text>
            </Pressable>
          ))}
        </View>

        {/* Visibility picker */}
        <Text style={s.sectionLabel}>{tr('tripLive.precision')}</Text>
        <View style={s.options}>
          {VISIBILITY_OPTIONS.map((v) => (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: Boolean(visibility === v.value) }}
              key={v.value}
              style={[s.option, visibility === v.value && s.optionActive]}
              onPress={() => setVisibility(v.value)}
            >
              <Text style={[s.optionText, visibility === v.value && s.optionTextActive]}>
                {v.label}
              </Text>
            </Pressable>
          ))}
        </View>

        {/* Share with all toggle */}
        <View style={s.toggleRow}>
          <View style={{ flex: 1 }}>
            <Text style={s.toggleLabel}>{audienceLabel}</Text>
            <Text style={s.toggleSub}>{tr('tripLive.turnOffChooseSpecificCrewMembers')}</Text>
          </View>
          <Switch
            accessibilityLabel={audienceLabel}
            value={shareWithAll}
            onValueChange={(v) => { setShareWithAll(v); setError(null); }}
            trackColor={{ true: color.signal }}
          />
        </View>

        {/* Per-member selection — shown when not sharing with everyone */}
        {!shareWithAll ? (
          <View style={s.memberList}>
            {eligibleMembers.map((m) => {
              const on = selectedIds.has(m.userId);
              const label = m.name ?? (m.handle ? `@${m.handle}` : tr('tripLive.crewMember'));
              return (
                <Pressable
                  key={m.userId}
                  style={s.memberRow}
                  onPress={() => toggleMember(m.userId)}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  accessibilityLabel={tr('tripLive.shareWith', { label })}
                >
                  <View style={[s.memberCheck, on && s.memberCheckOn]}>
                    {on ? <Text style={s.memberCheckMark}>✓</Text> : null}
                  </View>
                  <Text style={s.memberName} numberOfLines={1}>{label}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {error ? <Text style={s.error}>{error}</Text> : null}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tr('tripLive.startSharing')}
          accessibilityState={{ busy: Boolean(loading) }}
          style={[s.cta, loading && s.ctaDisabled]} onPress={() => { void handleStart(); }} disabled={loading}>
          {loading ? (
            <ActivityIndicator color={color.onInk} />
          ) : (
            <>
              <Navigation size={16} color={color.onInk} />
              <Text style={s.ctaText}>{tr('tripLive.startSharing')}</Text>
            </>
          )}
        </Pressable>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: {
    backgroundColor: color.paperRaised,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: space.lg,
    paddingBottom: 34,
    paddingTop: space.sm,
  },
  handle: {
    width: 36, height: 4, borderRadius: 2, backgroundColor: color.haze,
    alignSelf: 'center', marginBottom: space.md,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.sm },
  title: { ...t.bodyStrong, color: color.ink, fontWeight: '700', flexShrink: 1 },
  note: { ...t.small, color: color.mute, lineHeight: 18, marginBottom: space.md },
  sectionLabel: {
    ...t.stamp, fontFamily: 'Courier', color: color.mute, fontSize: 10,
    letterSpacing: 0.8, textTransform: 'uppercase', marginBottom: space.sm, marginTop: space.sm,
  },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginBottom: space.sm },
  option: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    paddingHorizontal: space.md, paddingVertical: 8,
    borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze,
    backgroundColor: color.paper,
  },
  optionActive: { backgroundColor: color.signalStrong, borderColor: color.signalStrong },
  optionText: { ...t.small, fontWeight: '700', color: color.ink, fontSize: 12, flexShrink: 1 },
  optionTextActive: { color: color.onInk },
  toggleRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingVertical: space.md,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.haze,
    marginTop: space.sm,
  },
  toggleLabel: { ...t.small, fontWeight: '600', color: color.ink },
  toggleSub: { ...t.small, color: color.mute, fontSize: 11, marginTop: 2 },
  error: { ...t.small, color: '#DC2626', marginBottom: space.sm },

  memberList: { marginBottom: space.sm, gap: 2 },
  memberRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    minHeight: 40, paddingHorizontal: 4,
  },
  memberCheck: {
    width: 20, height: 20, borderRadius: 6,
    borderWidth: 1.5, borderColor: color.haze,
    alignItems: 'center', justifyContent: 'center',
  },
  memberCheckOn: { backgroundColor: color.signalStrong, borderColor: color.signalStrong },
  memberCheckMark: { color: color.onInk, fontSize: 12, fontWeight: '700' },
  memberName: { ...t.body, color: color.ink, flex: 1 },
  cta: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    backgroundColor: color.signalStrong, borderRadius: radius.md, paddingVertical: 14, marginTop: space.md,
  },
  ctaDisabled: { opacity: 0.6 },
  ctaText: { ...t.bodyStrong, color: color.onInk, flexShrink: 1 },
});

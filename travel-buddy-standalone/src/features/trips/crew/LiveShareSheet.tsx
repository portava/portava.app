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
import type { ActiveLiveShare, CrewMemberCard, ShareDuration } from './tripCrewLocation.ts';
import { captureMessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import { startLiveShare } from './tripCrewLocation.ts';

interface Props {
  visible: boolean;
  tripId: string;
  members: CrewMemberCard[];
  onDismiss: () => void;
  onStarted: (share: ActiveLiveShare) => void; /** The server may hold a share this sheet could not confirm. */ onUnconfirmed: () => void;
}

const DURATIONS: { value: ShareDuration; label: string }[] = [
  { value: '15m', label: '15 minutes' },
  { value: '30m', label: '30 minutes' },
  { value: '1h', label: '1 hour' },
];

const VISIBILITY_OPTIONS = [
  { value: 'city_only' as const, label: 'City only' },
  { value: 'neighborhood' as const, label: 'Neighborhood' },
  { value: 'nearby' as const, label: 'Nearby (approx.)' },
];

export function LiveShareSheet({ visible, tripId, members, onDismiss, onStarted, onUnconfirmed }: Props) {
  const [duration, setDuration] = useState<ShareDuration>('30m');
  const [visibility, setVisibility] = useState<'city_only' | 'neighborhood' | 'nearby'>('neighborhood');
  const [shareWithAll, setShareWithAll] = useState(true);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const eligibleMembers = members.filter((m) => m.canReceiveLiveShare === true && !m.ghostMode && m.statusLabel !== 'location_hidden');
  const audienceLabel = `Share with all ${eligibleMembers.length} crew member${eligibleMembers.length === 1 ? '' : 's'}`;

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
      setError(shareWithAll ? 'No crew members to share with' : 'Select at least one crew member');
      return;
    }

    const owner = captureMessagingOwnerRequest();
    if (!owner) { setError('Check your account before sharing.'); return; }
    setLoading(true);
    setError(null);
    const result = await startLiveShare(tripId, {
      duration,
      visibilityLevel: visibility,
      allowedMemberIds: allowedIds,
    });
    setLoading(false);

    if (!owner.isCurrent()) return;
    if (!result.ok) { onUnconfirmed(); // the share may have started: its Stop control must not depend on this reply
      setError(result.error);
      return;
    }
    if (result.data?.ok !== true || !result.data.sessionId || !(Date.parse(result.data.expiresAt) > Date.now())) {
      onUnconfirmed(); setError('Could not confirm location sharing. Check your active shares.');
      return;
    }
    onStarted({ userId: owner.ownerId, sessionId: result.data.sessionId, expiresAt: result.data.expiresAt,
      visibilityLevel: visibility, allowedMemberIds: allowedIds, startedAt: new Date().toISOString() });
    onDismiss();
  }

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onDismiss}>
      <Pressable style={s.overlay} onPress={onDismiss} />
      <View style={s.sheet}>
        <View style={s.handle} />

        {/* Header */}
        <View style={s.head}>
          <Navigation size={18} color={color.signal} />
          <Text style={s.title}>Share location temporarily</Text>
          <View style={{ flex: 1 }} />
          <Pressable accessibilityRole="button" accessibilityLabel="Close live sharing settings" onPress={onDismiss} hitSlop={8}><X size={20} color={color.ink} /></Pressable>
        </View>

        <Text style={s.note}>
          Choose the area label selected crew members can see and when sharing ends.
        </Text>

        {/* Duration picker */}
        <Text style={s.sectionLabel}>DURATION</Text>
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
        <Text style={s.sectionLabel}>PRECISION</Text>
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
            <Text style={s.toggleSub}>Turn off to choose specific crew members</Text>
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
              const label = m.name ?? (m.handle ? `@${m.handle}` : 'Crew member');
              return (
                <Pressable
                  key={m.userId}
                  style={s.memberRow}
                  onPress={() => toggleMember(m.userId)}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  accessibilityLabel={`Share with ${label}`}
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
          accessibilityLabel="Start sharing"
          accessibilityState={{ busy: Boolean(loading) }}
          style={[s.cta, loading && s.ctaDisabled]} onPress={handleStart} disabled={loading}>
          {loading ? (
            <ActivityIndicator color={color.onInk} />
          ) : (
            <>
              <Navigation size={16} color={color.onInk} />
              <Text style={s.ctaText}>Start sharing</Text>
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
  title: { ...t.bodyStrong, color: color.ink, fontWeight: '700' },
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
  optionText: { ...t.small, fontWeight: '700', color: color.ink, fontSize: 12 },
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
  ctaText: { ...t.bodyStrong, color: color.onInk },
});

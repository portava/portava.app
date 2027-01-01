/**
 * LiveShareSheet — bottom sheet for starting a temporary live location share
 * with selected trip crew members. Duration options: 15m / 30m / 1h.
 * Visibility is capped at "neighborhood" by default (never exact).
 */
import React, { useState } from 'react';
import {
  ScrollView, View, Text, Pressable, StyleSheet, ActivityIndicator, Switch,
} from 'react-native'; import { WebSwitchStyle, webSwitch } from '../../../components/ui/webSwitch.tsx'; import { Modal } from '../../../components/ui/Modal.tsx';
import { Check, X, Navigation } from 'lucide-react-native';
import { avatar } from '../../../theme/tokens.ts';
import { brand } from '../../../theme/brand.ts';
import { sheet as sheetKit } from '../../../components/ui/formKit.tsx';
import { switchLook, tripCard } from '../shared/tripLook.tsx';
import type { CrewMemberCard, ShareDuration, startLiveShare } from './tripCrewLocation.ts';

interface Props {
  visible: boolean;
  members: CrewMemberCard[];
  onDismiss: () => void;
  /** Sends the request and answers with null once the share runs, or with the reason why that is not known. */
  onStart: (options: Parameters<typeof startLiveShare>[1], durationMs: number) => Promise<string | null>;
}

const DURATIONS: { value: ShareDuration; label: string; ms: number }[] = [
  { value: '15m', label: '15 minutes', ms: 15 * 60_000 },
  { value: '30m', label: '30 minutes', ms: 30 * 60_000 },
  { value: '1h', label: '1 hour', ms: 60 * 60_000 },
];

const VISIBILITY_OPTIONS = [
  { value: 'city_only' as const, label: 'City only' },
  { value: 'neighborhood' as const, label: 'Neighborhood' },
  { value: 'nearby' as const, label: 'Nearby (approx.)' },
];

export function LiveShareSheet({ visible, members, onDismiss, onStart }: Props) {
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
        {/* Header */}
        <View style={s.head}>
          <Text accessibilityRole="header" style={s.title}>Share location temporarily</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Close live sharing settings" onPress={onDismiss} style={s.close}><X size={21} strokeWidth={2.3} color={brand.ink} /></Pressable>
        </View>
        <ScrollView style={s.body} contentContainerStyle={s.bodyIn} showsVerticalScrollIndicator={false}>

        <Text style={s.note}>
          Choose the area label selected crew members can see and when sharing ends.
        </Text>

        {/* Duration picker */}
        <Text style={s.sectionLabel}>How long</Text>
        <View style={s.options}>
          {DURATIONS.map((d) => (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: Boolean(duration === d.value) }}
              key={d.value}
              style={[s.option, duration === d.value && s.optionActive]}
              onPress={() => setDuration(d.value)}
            >
              <Text style={[s.optionText, duration === d.value && s.optionTextActive]}>
                {d.label}
              </Text>
            </Pressable>
          ))}
        </View>

        {/* Visibility picker */}
        <Text style={s.sectionLabel}>How exact</Text>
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
          <WebSwitchStyle /><Switch {...webSwitch}
            accessibilityLabel={audienceLabel}
            value={shareWithAll}
            onValueChange={(v) => { setShareWithAll(v); setError(null); }}
            {...switchLook}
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
                    {on ? <Check size={19} strokeWidth={3} color={brand.paper} /> : null}
                  </View>
                  <Text style={s.memberName} numberOfLines={2}>{label}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        </ScrollView>
        {/* Beside the button, not at the end of a list of people that can be longer than the sheet. */}
        {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Start sharing"
          accessibilityState={{ busy: Boolean(loading) }}
          style={[s.cta, loading && s.ctaDisabled]} onPress={() => { void handleStart(); }} disabled={loading}>
          {loading ? (
            <ActivityIndicator color={brand.ink} />
          ) : (
            <>
              <Navigation size={20} strokeWidth={2.4} color={brand.ink} />
              <Text style={s.ctaText}>Start sharing</Text>
            </>
          )}
        </Pressable>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  overlay: sheetKit.shade,
  sheet: { ...sheetKit.body, marginTop: 'auto', maxHeight: '90%', paddingBottom: 34 },
  head: { ...sheetKit.head, alignItems: 'flex-start' },
  title: sheetKit.title,
  close: sheetKit.close,
  body: { flexGrow: 0, flexShrink: 1 },
  bodyIn: { paddingHorizontal: 20 },
  note: tripCard.body,
  sectionLabel: { ...tripCard.title, marginTop: 22, marginBottom: 10 },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  option: { ...tripCard.button, backgroundColor: brand.soft },
  optionActive: { backgroundColor: brand.ink },
  optionText: tripCard.buttonText,
  optionTextActive: { color: brand.paper },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 16, marginTop: 24, paddingVertical: 8 },
  toggleLabel: tripCard.title,
  toggleSub: tripCard.detail,
  error: { ...tripCard.body, color: brand.strong, marginTop: 12, marginHorizontal: 20 },
  memberList: { marginTop: 4 },
  memberRow: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 54, borderTopWidth: 1, borderTopColor: brand.line },
  memberCheck: { width: avatar.s30, height: avatar.s30, borderRadius: avatar.s30 / 2, borderWidth: 2, borderColor: brand.secondary, alignItems: 'center', justifyContent: 'center' },
  memberCheckOn: { backgroundColor: brand.ink, borderColor: brand.ink },
  memberName: { ...tripCard.title, flex: 1 },
  cta: { ...sheetKit.main, marginHorizontal: 20, marginTop: 18 },
  ctaDisabled: { opacity: 0.6 },
  ctaText: sheetKit.mainText,
});

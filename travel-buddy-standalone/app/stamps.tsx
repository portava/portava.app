import { FormScrollView } from '../src/components/ui/FormScrollView.tsx';
import React, { useState, useEffect, useCallback } from 'react';
import { View, Text, ScrollView, Pressable, StyleSheet, ActivityIndicator, RefreshControl } from 'react-native'; import { Modal } from '../src/components/ui/Modal.tsx';
import { X, Layers } from 'lucide-react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../src/services/messagingOwnerRequest.ts';
import { AppHeader } from '../src/components/ui/AppHeader';
import { PulseFilterRail } from '../src/components/PulseFilterRail';
import { OwnerStampArtwork, StampPersonalizer } from '../src/components/stamps/StampPersonalizer.tsx';
import { getMyPassportStamps, updateStampVisibility } from '../src/services/passportStamps';
import type { PassportStampNew, SettableStampVisibility } from '../src/services/passportStamps';
import { deriveStampVerification, stampEarnedLabel, toLegacyStamp as toLegacy } from '../src/services/passportStampMappers.ts';
import { VERIFICATION_META } from '../src/features/passport/stampVerificationPresentation.ts';
import { journeysHref } from '../src/features/passport/passportNav.ts'; import { closeThenNavigate } from '../src/lib/deferredNavigate.ts';
import { color, space, radius, type as t, avatar } from '../src/theme/tokens';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../src/hooks/useNavBarCollapse';

const FILTERS: { label: string; kind?: string }[] = [
  { label: 'All' },
  { label: 'Cities',       kind: 'city' },
  { label: 'Areas',        kind: 'neighborhood' },
  { label: 'Plans',        kind: 'plan' },
  { label: 'Hosted',       kind: 'host' },
  { label: 'Gems',         kind: 'hidden_gem' },
  { label: 'Safe Return',  kind: 'safe_return' },
  { label: 'Crew',         kind: 'trip_crew' },
];

import { normalizeRarity, RARITY_COLORS } from '../src/lib/stampRarity.ts';

export default function StampsPage() {
  return <StampList key={usePrivateSurfaceKey()} />;
}

function StampList() {
  const [owner] = useState(captureMessagingOwnerRequest);
  const saving = React.useRef(new Set<string>());
  const [writes, setWrites] = useState<Record<string, {pending?: SettableStampVisibility; error?: string}>>({});
  const [stamps, setStamps]       = useState<PassportStampNew[]>([]);
  const [loading, setLoading]     = useState(true);
  const [filter, setFilter]       = useState('All');
  const [selected, setSelected]   = useState<PassportStampNew | null>(null);
  const {pending, error:visError} = selected && writes[selected.id] || {};
  const visUpdating = !!pending;
  const rarity = normalizeRarity(selected?.definition?.rarity);
  const [refreshing, setRefreshing] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false); // a failed read is not "no stamps"

  const navBarScrollHandler = useNavBarScrollHandler();

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    const res = await getMyPassportStamps(undefined, {owner:owner ?? undefined});
    setLoading(false);
    setRefreshing(false);
    setLoadFailed(!res.ok);
    if (res.ok) setStamps(res.data);
  }, [owner]);

  const handleRefresh = useCallback(() => { load(true); }, [load]);

  useEffect(() => { load(); }, [load]);

  const active = FILTERS.find((f) => f.label === filter);
  const shown = active?.kind
    ? stamps.filter((s) => s.stampType === active.kind)
    : stamps;

  async function handleVisChange(stampId: string, vis: SettableStampVisibility) {
    if (saving.current.has(stampId) || selected?.id !== stampId) return;
    function showError(error: string) {
      setWrites(current => ({...current,[stampId]:{error}}));
    }
    if (!owner?.isCurrent()) { showError('Sign in again to change visibility.'); return; }
    saving.current.add(stampId);
    setWrites(current => ({...current,[stampId]:{pending:vis}}));
    try {
      const res = await updateStampVisibility(stampId, vis, {owner});
      if (!owner.isCurrent()) return;
      if (!res.ok && res.message !== 'unconfirmed') {
        showError('Not saved — this stamp keeps its current visibility. Please try again.');
        return;
      }
      // If the acknowledgement was lost, re-read only the existing bounded
      // page and reconcile this stamp. Never reissue the change automatically.
      const reread = res.ok ? null : await getMyPassportStamps(undefined, {owner});
      if (!owner.isCurrent()) return;
      const visibility = res.ok ? vis : reread?.ok ? reread.data.find(s => s.id === stampId)?.visibility : undefined;
      if (visibility) {
        setStamps(prev => prev.map(s => s.id === stampId ? {...s, visibility} : s));
        setSelected(prev => prev?.id === stampId ? {...prev, visibility} : prev);
      }
      if (visibility !== vis) showError('Could not confirm visibility. Refresh before trying again.');
      else setWrites(current => ({...current,[stampId]:{}}));
    } catch {
      if (owner.isCurrent()) showError('Could not confirm visibility. Refresh before trying again.');
    } finally { saving.current.delete(stampId); }
  }

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      <AppHeader
        variant="detail"
        title="STAMPS"
        onBack={() => returnToPreviousScreen('/(tabs)/passport')}
        rightActions={[
          // TM-social PASS-F09 — collections progress + the stamp catalog
          { icon: <Layers size={22} color={color.signal} />, onPress: () => router.push('/stamp-collections' as never), accessibilityLabel: 'Stamp collections' },
        ]}
      />

      <PulseFilterRail
        filters={FILTERS.map((f) => f.label)}
        active={[filter]}
        onPress={(label) => setFilter(label)}
      />

      {loading ? (
        <View style={styles.center}><ActivityIndicator color={color.signal} /></View>
      ) : (
        <ScrollView
          testID="main-scroll"
          contentContainerStyle={styles.grid}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={color.signal} />
          }
        >
          {shown.map((s, i) => {
            const leg = toLegacy(s);
            return (
              <View key={s.id} style={styles.cell}>
                <View style={styles.stampContainer}>
                  <OwnerStampArtwork stamp={leg} size={90} rotate={((i % 3) - 1) * 4} onPress={() => setSelected(s)} />
                </View>
                <View style={styles.textContainer}>
                  <Text style={styles.cellName} numberOfLines={1}>{leg.label}</Text>
                  {leg.sublabel ? <Text style={styles.cellSub} numberOfLines={1}>{leg.sublabel}</Text> : null}
                  {s.isRevoked ? <Text style={styles.revokedTag}>revoked</Text> : null}
                </View>
              </View>
            );
          })}
          {/* Static affordance for '+ more to come' — only when there are stamps to follow */}
          {shown.length > 0 && (
          <View style={styles.cell}>
            <View style={[styles.stampContainer, styles.emptyStampContainer]}>
               <Text style={styles.emptyStampPlus}>+</Text>
            </View>
            <View style={styles.textContainer}>
               <Text style={styles.cellSub}>more to come</Text>
            </View>
          </View>
          )}
          {shown.length === 0 && (
            <View style={styles.empty}><Text style={styles.emptyText}>{loadFailed && stamps.length === 0 ? 'Your stamps could not be loaded. Pull down to try again.' : 'No stamps in this category yet.'}</Text></View>
          )}
          <NavBarFiller />
        </ScrollView>
      )}

      <Modal visible={!!selected} transparent animationType="fade" onRequestClose={() => setSelected(null)}>
        <Pressable accessible={false} style={styles.backdrop} onPress={() => setSelected(null)}>
          <Pressable accessible={false} style={styles.sheet} onPress={(e) => e.stopPropagation()}>
            <Pressable accessibilityRole="button" accessibilityLabel="Close stamp details" style={styles.close} onPress={() => setSelected(null)} hitSlop={12}>
              <X size={20} color={color.ink} />
            </Pressable>
            {selected && (
              <FormScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: space.md }}>
                <View style={{ alignItems: 'center' }}>
                  <StampPersonalizer isOwner neighborhood={selected.neighborhood} stamp={toLegacy(selected)} size={168} />
                </View>
                {/* Name + rarity */}
                <View style={{ alignItems: 'center', gap: space.xs }}>
                  <Text style={styles.detailName}>
                    {selected.titleOverride ?? selected.definition?.name ?? toLegacy(selected).label}
                  </Text>
                  {selected.definition?.rarity && (
                    <View style={[styles.rarityBadge, { backgroundColor: RARITY_COLORS[rarity].ring + '25' }]}>
                      <Text style={[styles.rarityText, { color: RARITY_COLORS[rarity].text }]}>
                        {rarity.toUpperCase()}
                      </Text>
                    </View>
                  )}
                </View>

                {/* Location */}
                {(selected.city || selected.country) && (
                  <View style={styles.row}>
                    <Text style={styles.rowKey}>Location</Text>
                    <Text style={styles.rowVal}>{[selected.city, selected.country].filter(Boolean).join(', ')}</Text>
                  </View>
                )}

                {/* How earned */}
                <View style={styles.row}>
                  <Text style={styles.rowKey}>How earned</Text>
                  <Text style={styles.rowVal}>
                    {stampEarnedLabel(selected)}
                  </Text>
                </View>

                {/* Earned date */}
                <View style={styles.row}>
                  <Text style={styles.rowKey}>Earned</Text>
                  <Text style={styles.rowVal}>
                    {new Date(selected.earnedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}
                  </Text>
                </View>

                <View style={styles.row}>
                  <Text style={styles.rowKey}>Verification</Text>
                  <Text style={styles.rowVal}>{VERIFICATION_META[deriveStampVerification(selected.sourceType, selected.verificationLevel)].label}</Text>
                </View>
                {!selected.isRevoked && selected.tripId && (
                  <Pressable accessibilityRole="button" style={styles.row} onPress={() => {
                    closeThenNavigate(() => setSelected(null), journeysHref(null, selected.tripId) as never);
                  }}>
                    <Text style={styles.rowVal}>View Journey</Text>
                  </Pressable>
                )}

                {/* Description */}
                {selected.definition?.description ? (
                  <Text style={styles.desc}>{selected.definition.description}</Text>
                ) : null}

                {/* Revoked notice */}
                {selected.isRevoked && (
                  <View style={styles.revokedBanner}>
                    <Text style={styles.revokedBannerText}>This stamp has been revoked.</Text>
                  </View>
                )}

                {/* Visibility */}
                {!selected.isRevoked && (
                  <>
                    {/* Not `rowKey`: its `flex: 1` (meant for the label/value rows) is a zero flex-basis here, in a
                        content-sized column, and collapsed this label to 0pt — the buttons had no heading. */}
                    <Text style={styles.visLabel}>Visibility</Text>
                    {/* Only what PATCH /stamps/:id/visibility accepts (public | friends_only | private). The sheet
                        used to offer "Circle" (`circle_only`), which the server refuses. */}
                    <View style={styles.visRow}>
                      {(['public', 'friends_only', 'private'] as SettableStampVisibility[]).map((v) => (
                        <Pressable
                          key={v}
                          style={[styles.visBtn, selected.visibility === v && styles.visBtnActive]}
                          accessibilityRole="radio"
                          accessibilityLabel={v === 'friends_only' ? 'Friends' : v.charAt(0).toUpperCase() + v.slice(1)} accessibilityState={{checked:selected.visibility === v, disabled:visUpdating, busy:pending === v}}
                          onPress={() => handleVisChange(selected.id, v)}
                          disabled={visUpdating}
                        >
                          <Text style={[styles.visBtnText, selected.visibility === v && styles.visBtnTextActive]}>
                            {v === 'friends_only' ? 'Friends' : v.charAt(0).toUpperCase() + v.slice(1)}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                    {visError ? <Text style={styles.visError} accessibilityRole="alert">{visError}</Text> : null}
                  </>
                )}
              </FormScrollView>
            )}
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  center:      { flex: 1, alignItems: 'center', justifyContent: 'center' },
  grid:        { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-start', padding: space.xl, paddingTop: 16, rowGap: 32, columnGap: '5%' },
  cell:        { width: '30%', alignItems: 'center', gap: 8 },
  stampContainer: { height: 100, alignItems: 'center', justifyContent: 'center' },
  emptyStampContainer: { width: avatar.s96, height: avatar.s96, borderRadius: avatar.s96 / 2, borderWidth: 1, borderColor: color.haze, borderStyle: 'dashed' },
  emptyStampPlus: { fontSize: 24, color: color.mute, fontWeight: '300' },
  textContainer: { height: 32, alignItems: 'center', justifyContent: 'flex-start', gap: 2 },
  cellName:    { fontSize: 11, color: color.ink, fontWeight: '700', textAlign: 'center', letterSpacing: 0.5 },
  cellSub:     { fontSize: 10, color: color.mute, textAlign: 'center' },
  revokedTag:  { ...t.small, color: '#DC2626', fontFamily: 'Courier', fontSize: 10 },
  empty:       { width: '100%', padding: space.xl, alignItems: 'center' },
  emptyText:   { ...t.body, color: color.mute },
  backdrop:    { flex: 1, backgroundColor: 'rgba(17,17,15,0.55)', alignItems: 'center', justifyContent: 'center', padding: space.xl },
  sheet:       { width: '100%', maxWidth: 360, maxHeight: '90%', backgroundColor: color.paperRaised, borderRadius: radius.lg, padding: space.xl },
  close:       { position: 'absolute', right: space.md, top: space.md, zIndex: 2 },
  detailName:  { ...t.title, color: color.ink, fontWeight: '800', textAlign: 'center' },
  rarityBadge: { alignSelf: 'center', paddingHorizontal: 10, paddingVertical: 3, borderRadius: radius.pill },
  rarityText:  { ...t.small, fontWeight: '700', letterSpacing: 0.5 },
  row:         { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: space.sm },
  rowKey:      { ...t.small, color: color.mute, fontWeight: '600', flex: 1 },
  rowVal:      { ...t.small, color: color.ink, fontWeight: '500', flex: 2, textAlign: 'right' },
  desc:        { ...t.body, color: color.mute, textAlign: 'center', fontStyle: 'italic' },
  revokedBanner:     { backgroundColor: '#FEE2E2', borderRadius: radius.md, padding: space.sm, alignItems: 'center' },
  revokedBannerText: { ...t.small, color: '#DC2626', fontWeight: '600' },
  visLabel:    { ...t.small, color: color.mute, fontWeight: '600' },
  visError:    { ...t.small, color: '#DC2626', fontWeight: '600' },
  visRow:      { flexDirection: 'row', gap: space.sm },
  visBtn:      { flex: 1, alignItems: 'center', paddingVertical: space.sm, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paper },
  visBtnActive:     { borderColor: color.signal, backgroundColor: '#FFF0F3' },
  visBtnText:       { ...t.small, color: color.mute, fontWeight: '600' },
  visBtnTextActive: { color: color.signal },
});

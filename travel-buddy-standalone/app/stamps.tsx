import React, { useState, useEffect, useCallback } from 'react';
import { View, Text, ScrollView, Pressable, Modal, StyleSheet, ActivityIndicator, RefreshControl } from 'react-native';
import { X, Layers } from 'lucide-react-native';
import { router } from 'expo-router';
import { usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../src/services/messagingOwnerRequest.ts';
import { AppHeader } from '../src/components/ui/AppHeader';
import { PulseFilterRail } from '../src/components/PulseFilterRail';
import { StampArtwork } from '../src/components/StampArtwork';
import { getMyPassportStamps, updateStampVisibility } from '../src/services/passportStamps';
import type { PassportStampNew, SettableStampVisibility } from '../src/services/passportStamps';
import type { PassportStamp } from '../src/types/models';
import { color, space, radius, type as t, avatar } from '../src/theme/tokens';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../src/hooks/useNavBarCollapse'; import { codeLabel, codeText, countryName, formatDate, placeWithCountry, tr } from '../src/i18n/index.ts';

const FILTERS: { label: string; kind?: string }[] = [
  { label: tr('common.all') },
  { label: tr('stamps.cities'),       kind: 'city' },
  { label: tr('stamps.areas'),        kind: 'neighborhood' },
  { label: tr('stamps.plans'),        kind: 'plan' },
  { label: tr('stamps.hosted'),       kind: 'host' },
  { label: tr('stamps.gems'),         kind: 'hidden_gem' },
  { label: tr('stamps.safeReturn'),  kind: 'safe_return' },
  { label: tr('stamps.crew'),         kind: 'trip_crew' },
];

const RARITY_COLORS: Record<string, string> = {
  common:    '#6B7280',
  uncommon:  '#16A34A',
  rare:      '#2563EB',
  epic:      '#7C3AED',
  legendary: '#D97706',
};

const SOURCE_LABELS: Record<string, string> = {
  trip:        tr('stamps.completedATrip'),
  plan:        tr('stamps.joinedATravelPlan'),
  host:        tr('stamps.hostedAnExperience'),
  safe_return: tr('stamps.completedVerifiedSafeMeetup'),
  hidden_gem:  tr('stamps.discoveredAHiddenGem'),
  check_in:    tr('stamps.gpsVerifiedCheckIn'),
  system:      tr('stamps.awardedByPortava'),
  manual:      tr('stamps.manuallyAwarded'),
  event:       tr('stamps.attendedAnEvent'),
};

function toLegacy(s: PassportStampNew): PassportStamp {
  const label = s.titleOverride ?? s.definition?.name ?? s.city ?? (s.country != null ? countryName(s.country) : codeText(s.stampType));
  const kind = (
    s.stampType === 'city' ? 'city'
    : s.stampType === 'plan' ? 'plan'
    : s.stampType === 'hidden_gem' ? 'gem'
    : s.stampType === 'safe_return' ? 'safe'
    : s.stampType === 'host' ? 'host'
    : 'city'
  ) as any;
  const sub: string[] = [];
  if (s.country && s.city) sub.push(countryName(s.country));
  if (s.earnedAt) sub.push(new Date(s.earnedAt).getFullYear().toString());
  return {
    id: s.id, kind, label,
    sublabel: sub.join(' · ') || undefined,
    earnedAt: s.earnedAt,
    locked: s.isRevoked,
    // Propagate AI-generated artwork so StampArtwork renders the picture stamp
    universalArtworkUrl: s.definition?.universalArtworkUrl ?? undefined,
  };
}

export default function StampsPage() {
  return <StampList key={usePrivateSurfaceKey()} />;
}

function StampList() {
  const [owner] = useState(captureMessagingOwnerRequest);
  const saving = React.useRef(new Set<string>());
  const [writes, setWrites] = useState<Record<string, {pending?: SettableStampVisibility; error?: string}>>({});
  const [stamps, setStamps]       = useState<PassportStampNew[]>([]);
  const [loading, setLoading]     = useState(true);
  const [filter, setFilter]       = useState(FILTERS[0]);
  const [selected, setSelected]   = useState<PassportStampNew | null>(null);
  const {pending, error:visError} = selected && writes[selected.id] || {};
  const visUpdating = !!pending;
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

  // The rail knows a filter only by its words; the stamps are chosen by the kind.
  const shown = filter.kind
    ? stamps.filter((s) => s.stampType === filter.kind)
    : stamps;

  async function handleVisChange(stampId: string, vis: SettableStampVisibility) {
    if (saving.current.has(stampId) || selected?.id !== stampId) return;
    function showError(error: string) {
      setWrites(current => ({...current,[stampId]:{error}}));
    }
    if (!owner?.isCurrent()) { showError(tr('stamps.signAgainChangeVisibility')); return; }
    saving.current.add(stampId);
    setWrites(current => ({...current,[stampId]:{pending:vis}}));
    try {
      const res = await updateStampVisibility(stampId, vis, {owner});
      if (!owner.isCurrent()) return;
      if (!res.ok && res.message !== 'unconfirmed') {
        showError(tr('stamps.notSavedStampKeepsCurrentVisibility'));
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
      if (visibility !== vis) showError(tr('stamps.couldNotConfirmVisibilityRefreshBefore'));
      else setWrites(current => ({...current,[stampId]:{}}));
    } catch {
      if (owner.isCurrent()) showError(tr('stamps.couldNotConfirmVisibilityRefreshBefore'));
    } finally { saving.current.delete(stampId); }
  }

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      <AppHeader
        variant="detail"
        title={tr('stamps.stamps')}
        onBack={router.back}
        rightActions={[
          // TM-social PASS-F09 — collections progress + the stamp catalog
          { icon: <Layers size={22} color={color.signal} />, onPress: () => router.push('/stamp-collections' as never), accessibilityLabel: tr('stamps.stampCollections') },
        ]}
      />

      <PulseFilterRail
        filters={FILTERS.map((f) => f.label)}
        active={[filter.label]}
        onPress={(label) => setFilter(FILTERS.find((f) => f.label === label) ?? FILTERS[0])}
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
                  <StampArtwork stamp={leg} size={90} rotate={((i % 3) - 1) * 4} onPress={() => setSelected(s)} />
                </View>
                <View style={styles.textContainer}>
                  <Text style={styles.cellName} numberOfLines={1}>{leg.label}</Text>
                  {leg.sublabel ? <Text style={styles.cellSub} numberOfLines={1}>{leg.sublabel}</Text> : null}
                  {s.isRevoked ? <Text style={styles.revokedTag}>{tr('stamps.revoked')}</Text> : null}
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
               <Text style={styles.cellSub}>{tr('stamps.moreToCome')}</Text>
            </View>
          </View>
          )}
          {shown.length === 0 && (
            <View style={styles.empty}><Text style={styles.emptyText}>{loadFailed && stamps.length === 0 ? tr('stamps.yourStampsCouldNotLoadedPullDown') : tr('stamps.noStampsCategoryYet')}</Text></View>
          )}
          <NavBarFiller />
        </ScrollView>
      )}

      <Modal visible={!!selected} transparent animationType="fade" onRequestClose={() => setSelected(null)}>
        <Pressable accessible={false} style={styles.backdrop} onPress={() => setSelected(null)}>
          <Pressable accessible={false} style={styles.sheet} onPress={(e) => e.stopPropagation()}>
            <Pressable accessibilityRole="button" accessibilityLabel={tr('stamps.closeStampDetails')} style={styles.close} onPress={() => setSelected(null)} hitSlop={8}>
              <X size={20} color={color.ink} />
            </Pressable>
            {selected && (
              <View style={{ gap: space.md }}>
                {/* Name + rarity */}
                <View style={{ alignItems: 'center', gap: space.xs }}>
                  <Text style={styles.detailName}>
                    {selected.titleOverride ?? selected.definition?.name ?? toLegacy(selected).label}
                  </Text>
                  {selected.definition?.rarity && (
                    <View style={[styles.rarityBadge, { backgroundColor: (RARITY_COLORS[selected.definition.rarity] ?? '#6B7280') + '25' }]}>
                      <Text style={[styles.rarityText, { color: RARITY_COLORS[selected.definition.rarity] ?? '#6B7280' }]}>
                        {codeText(selected.definition.rarity).toUpperCase()}
                      </Text>
                    </View>
                  )}
                </View>

                {/* Location */}
                {(selected.city || selected.country) && (
                  <View style={styles.row}>
                    <Text style={styles.rowKey}>{tr('stamps.location')}</Text>
                    <Text style={styles.rowVal}>{placeWithCountry(selected.city, selected.country)}</Text>
                  </View>
                )}

                {/* How earned */}
                <View style={styles.row}>
                  <Text style={styles.rowKey}>{tr('stamps.howEarned')}</Text>
                  <Text style={styles.rowVal}>
                    {SOURCE_LABELS[selected.sourceType] ?? codeText(selected.sourceType)}
                  </Text>
                </View>

                {/* Earned date */}
                <View style={styles.row}>
                  <Text style={styles.rowKey}>{tr('stamps.earned')}</Text>
                  <Text style={styles.rowVal}>
                    {formatDate(selected.earnedAt, { year: 'numeric', month: 'long', day: 'numeric' })}
                  </Text>
                </View>

                {/* Description */}
                {selected.definition?.description ? (
                  <Text style={styles.desc}>{selected.definition.description}</Text>
                ) : null}

                {/* Revoked notice */}
                {selected.isRevoked && (
                  <View style={styles.revokedBanner}>
                    <Text style={styles.revokedBannerText}>{tr('stamps.thisStampHasBeenRevoked')}</Text>
                  </View>
                )}

                {/* Visibility */}
                {!selected.isRevoked && (
                  <>
                    {/* Not `rowKey`: its `flex: 1` (meant for the label/value rows) is a zero flex-basis here, in a
                        content-sized column, and collapsed this label to 0pt — the buttons had no heading. */}
                    <Text style={styles.visLabel}>{tr('stamps.visibility')}</Text>
                    {/* Only what PATCH /stamps/:id/visibility accepts (public | friends_only | private). The sheet
                        used to offer "Circle" (`circle_only`), which the server refuses. */}
                    <View style={styles.visRow}>
                      {(['public', 'friends_only', 'private'] as SettableStampVisibility[]).map((v) => (
                        <Pressable
                          key={v}
                          style={[styles.visBtn, selected.visibility === v && styles.visBtnActive]}
                          accessibilityRole="radio"
                          accessibilityState={{checked:selected.visibility === v, disabled:visUpdating, busy:pending === v}}
                          onPress={() => handleVisChange(selected.id, v)}
                          disabled={visUpdating}
                        >
                          <Text style={[styles.visBtnText, selected.visibility === v && styles.visBtnTextActive]}>
                            {v === 'friends_only' ? tr('common.friends') : codeLabel(v)}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                    {visError ? <Text style={styles.visError} accessibilityRole="alert">{visError}</Text> : null}
                  </>
                )}
              </View>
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
  sheet:       { width: '100%', maxWidth: 360, backgroundColor: color.paperRaised, borderRadius: radius.lg, padding: space.xl },
  close:       { position: 'absolute', end: space.md, top: space.md, zIndex: 2 },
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
  visBtn:      { flex: 1, paddingHorizontal: space.xs, alignItems: 'center', paddingVertical: space.sm, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paper },
  visBtnActive:     { borderColor: color.signal, backgroundColor: '#FFF0F3' },
  visBtnText:       { ...t.small, textAlign: 'center', color: color.mute, fontWeight: '600' },
  visBtnTextActive: { color: color.signal },
});

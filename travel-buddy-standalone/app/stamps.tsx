import { FormScrollView } from '../src/components/ui/FormScrollView.tsx';
import React, { useState, useEffect, useCallback } from 'react';
import { View, Text, Pressable, StyleSheet, RefreshControl, useWindowDimensions } from 'react-native'; import { Modal } from '../src/components/ui/Modal.tsx';
import { CloudOff, X, Layers, Plus, RotateCw, Route } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../src/services/messagingOwnerRequest.ts';
import { PulseFilterRail } from '../src/components/PulseFilterRail';
import { OwnerStampArtwork, StampPersonalizer } from '../src/components/stamps/StampPersonalizer.tsx';
import { AudienceMark, audience, StampFront, StampRevoked, stampSheet, StampTicket, useStampSize } from '../src/components/stamps/StampPage.tsx';
import { StampsToCollect } from '../src/components/stamps/StampsToCollect.tsx';
import { BookButton, BookFacts, BookPage, BOOK_COLUMN, type BookFact } from '../src/features/passport/book.tsx';
import { SettingsButton } from '../src/components/settings/SettingsUI.tsx';
import { ShimmerBox } from '../src/components/ui/ShimmerBox.tsx';
import { DANGER } from '../src/components/ui/formKit.tsx';
import { getMyPassportStamps, updateStampVisibility } from '../src/services/passportStamps';
import type { PassportStampNew, SettableStampVisibility } from '../src/services/passportStamps';
import { deriveStampVerification, stampEarnedLabel, toLegacyStamp as toLegacy } from '../src/services/passportStampMappers.ts';
import { journeysHref } from '../src/features/passport/passportNav.ts'; import { closeThenNavigate } from '../src/lib/deferredNavigate.ts';
import { brand, displayText, displayWidth, TILT, TILT_DEG } from '../src/theme/brand.ts';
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

import { normalizeRarity } from '../src/lib/stampRarity.ts';

/** What the cover says about the collection. While it is not known (still loading, or not loaded) it says no number. */
function coverWords(known: boolean, count: number): { lead: string; accent: string } {
  if (!known) return { lead: 'Your', accent: 'stamps' };
  if (count === 0) return { lead: 'Your first', accent: 'stamp' };
  return { lead: `${count} ${count === 1 ? 'stamp' : 'stamps'} and`, accent: 'counting' };
}

export default function StampsPage() {
  return <StampList key={usePrivateSurfaceKey()} />;
}

function StampList() {
  const [owner] = useState(captureMessagingOwnerRequest);
  const saving = React.useRef(new Set<string>());
  const [writes, setWrites] = useState<Record<string, {pending?: SettableStampVisibility; error?: string}>>({});
  const [stamps, setStamps]       = useState<PassportStampNew[]>([]);
  const [whole, setWhole]         = useState(true); // the read is one page of 100: with more than that nothing here is a total
  const [loading, setLoading]     = useState(true);
  const [filter, setFilter]       = useState('All');
  const [selected, setSelected]   = useState<PassportStampNew | null>(null);
  const {pending, error:visError} = selected && writes[selected.id] || {};
  const visUpdating = !!pending;
  const [refreshing, setRefreshing] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false); // a failed read is not "no stamps"

  const navBarScrollHandler = useNavBarScrollHandler();
  const insets = useSafeAreaInsets();
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const [sheetWidth, setSheetWidth] = useState(Math.min(windowWidth, BOOK_COLUMN));
  const detailSize = useStampSize(0, 264);

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    const res = await getMyPassportStamps(undefined, {owner:owner ?? undefined});
    setLoading(false);
    setRefreshing(false);
    setLoadFailed(!res.ok);
    if (res.ok) { setStamps(res.data); setWhole((res.total ?? res.data.length) <= res.data.length); }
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
        showError('Not saved. This stamp keeps its current visibility. Please try again.');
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

  const counted = stamps.filter(s => !s.isRevoked);
  const places = (key: 'city' | 'country') => new Set(counted.map(s => s[key]?.trim().toLowerCase()).filter(Boolean)).size;
  const facts: BookFact[] = loading || !whole ? [] : [
    { value: places('city'), label: places('city') === 1 ? 'city' : 'cities' },
    { value: places('country'), label: places('country') === 1 ? 'country' : 'countries' },
  ].filter(fact => fact.value > 0);

  // Two in a row on a phone; the first one takes the whole width, so that the sheet does not look like a table.
  const columns = Math.max(2, Math.floor((sheetWidth - 24) / 210));
  const cell = Math.floor((sheetWidth - 32 - (columns - 1) * 12) / columns);
  const [first, ...rest] = shown;
  const unread = loadFailed && stamps.length === 0;
  const nameOf = (s: PassportStampNew) => toLegacy(s).label;
  const firstSize = first ? Math.round(Math.max(28, Math.min(52, (sheetWidth - 48) / Math.max(...nameOf(first).split(/\s+/).map(displayWidth)))) / Math.max(1, Math.min(fontScale, 1.3))) : 0;

  const page = {
    name: 'Stamps',
    ...coverWords(!loading && !loadFailed && whole, counted.length),
    onBack: () => returnToPreviousScreen('/(tabs)/passport'), backLabel: 'Back',
    // TM-social PASS-F09 — collections progress + the stamp catalog
    right: <BookButton icon={Layers} label="Stamp collections" onPress={() => router.push('/stamp-collections' as never)} />,
    cover: facts.length ? <BookFacts onInk facts={facts} style={styles.facts} /> : null,
  };
  const rail = (
    <View style={styles.rail}>
      <PulseFilterRail
        filters={FILTERS.map((f) => f.label)}
        active={[filter]}
        onPress={(label) => setFilter(label)}
      />
    </View>
  );

  return (
    <View style={styles.root}>
      {loading ? (
        <BookPage key="reading" {...page}>
          {rail}
          <View style={styles.waiting} accessible accessibilityRole="progressbar" accessibilityLabel="Loading your stamps" accessibilityState={{ busy: true }}>
            {[250, 140, 140].map((size, i) => <View key={i} style={styles.struck}><ShimmerBox width={size} height={size} borderRadius={26} /></View>)}
          </View>
        </BookPage>
      ) : (
        <BookPage
          key="read"
          {...page}
          end={<NavBarFiller />}
          scroll={{
            testID: 'main-scroll',
            onScroll: navBarScrollHandler,
            refreshControl: <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={brand.accent} progressViewOffset={insets.top + 56} />,
          }}
        >
          {rail}
          <View onLayout={event => setSheetWidth(event.nativeEvent.layout.width)}>
            {first ? (
              <View style={styles.first}>
                <OwnerStampArtwork stamp={toLegacy(first)} size={Math.round(Math.min(300, sheetWidth * 0.72))} rotate={TILT} onPress={() => setSelected(first)} />
                <View style={styles.firstWords}>
                  <Text style={[displayText(firstSize), styles.firstName]} numberOfLines={3}>{nameOf(first)}</Text>
                  {toLegacy(first).sublabel ? <Text style={styles.firstSub}>{toLegacy(first).sublabel}</Text> : null}
                  {first.isRevoked ? <Text style={styles.revokedTag}>revoked</Text> : null}
                </View>
              </View>
            ) : null}
            {shown.length > 0 ? (
              <View style={styles.grid}>
                {rest.map((s) => {
                  const leg = toLegacy(s);
                  return (
                    <View key={s.id} style={[styles.cell, { width: cell }]}>
                      <OwnerStampArtwork stamp={leg} size={Math.min(172, cell - 22)} rotate={TILT} onPress={() => setSelected(s)} />
                      <View style={styles.cellWords}>
                        <Text style={styles.cellName} numberOfLines={2}>{leg.label}</Text>
                        {leg.sublabel ? <Text style={styles.cellSub} numberOfLines={2}>{leg.sublabel}</Text> : null}
                        {s.isRevoked ? <Text style={styles.revokedTag}>revoked</Text> : null}
                      </View>
                    </View>
                  );
                })}
                {/* Static affordance for '+ more to come' — only when there are stamps to follow */}
                <View style={[styles.cell, { width: cell }]}>
                  <View style={[styles.free, { width: Math.min(172, cell - 22), height: Math.min(172, cell - 22) }]}>
                    <Plus size={34} strokeWidth={2.2} color={brand.secondary} />
                  </View>
                  <View style={styles.cellWords}><Text style={styles.cellSub}>more to come</Text></View>
                </View>
              </View>
            ) : (
              <View style={styles.empty}>
                <View style={[styles.free, styles.freeAlone]}>{unread ? <CloudOff size={44} strokeWidth={2} color={brand.secondary} /> : <Plus size={44} strokeWidth={2} color={brand.secondary} />}</View>
                <Text style={styles.emptyText} accessibilityRole={unread ? 'alert' : undefined}>{unread ? 'Your stamps could not be loaded. Pull down to try again.' : stamps.length === 0 ? 'Visit places to earn your first stamp.' : 'No stamps in this category yet.'}</Text>
                {/* A browser has no pull to refresh, and neither has a keyboard. */}
                {unread ? <View><SettingsButton small tone="ink" icon={RotateCw} label="Try again" onPress={() => { void load(); }} /></View> : null}
              </View>
            )}
          </View>
          <StampsToCollect />
        </BookPage>
      )}

      <Modal visible={!!selected} transparent animationType="fade" onRequestClose={() => setSelected(null)}>
        <Pressable accessible={false} style={stampSheet.backdrop} onPress={() => setSelected(null)}>
          <Pressable accessible={false} style={stampSheet.sheet} onPress={(e) => e.stopPropagation()}>
            <Pressable accessibilityRole="button" accessibilityLabel="Close stamp details" style={({ pressed }) => [stampSheet.close, pressed && styles.pressed]} onPress={() => setSelected(null)} hitSlop={12}>
              <X size={21} color={brand.paper} strokeWidth={2.3} />
            </Pressable>
            {selected && (
              <FormScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
                <StampFront
                  top={18}
                  name={selected.titleOverride ?? selected.definition?.name ?? toLegacy(selected).label}
                  rarity={selected.definition?.rarity ? normalizeRarity(selected.definition.rarity) : null}
                  story={selected.definition?.description}
                  foot={
                    <StampTicket style={styles.ticket} city={selected.city} country={selected.country} earnedAt={selected.earnedAt} how={stampEarnedLabel(selected)}
                      verification={deriveStampVerification(selected.sourceType, selected.verificationLevel)} />
                  }
                >
                  <StampPersonalizer isOwner neighborhood={selected.neighborhood} stamp={toLegacy(selected)} size={detailSize} rotate={TILT} />
                </StampFront>

                <View style={stampSheet.page}>
                {!selected.isRevoked && selected.tripId && (
                  <SettingsButton tone="ink" icon={Route} label="View Journey" onPress={() => {
                    closeThenNavigate(() => setSelected(null), journeysHref(null, selected.tripId) as never);
                  }} />
                )}

                {/* Revoked notice */}
                {selected.isRevoked && (
                  <StampRevoked />
                )}

                {/* Visibility */}
                {!selected.isRevoked && (
                  <>
                    {/* No `flex` here: in a content-sized column it is a zero flex-basis, and once collapsed this label to
                        0pt — the buttons had no heading. */}
                    <Text accessibilityRole="header" style={stampSheet.heading}>Visibility</Text>
                    {/* Only what PATCH /stamps/:id/visibility accepts (public | friends_only | private). The sheet
                        used to offer "Circle" (`circle_only`), which the server refuses. */}
                    <View style={audience.row}>
                      {(['public', 'friends_only', 'private'] as SettableStampVisibility[]).map((v) => (
                        <Pressable
                          key={v}
                          style={({ pressed }) => [audience.button, selected.visibility === v && audience.on, visUpdating && pending !== v && audience.off, pressed && audience.pressed]}
                          accessibilityRole="radio"
                          accessibilityLabel={v === 'friends_only' ? 'Friends' : v.charAt(0).toUpperCase() + v.slice(1)} accessibilityState={{checked:selected.visibility === v, disabled:visUpdating, busy:pending === v}} aria-checked={selected.visibility === v}
                          onPress={() => handleVisChange(selected.id, v)}
                          disabled={visUpdating}
                        >
                          <AudienceMark value={v} label={v === 'friends_only' ? 'Friends' : v.charAt(0).toUpperCase() + v.slice(1)} on={selected.visibility === v} pending={pending === v} />
                        </Pressable>
                      ))}
                    </View>
                    {visError ? <Text style={styles.visError} accessibilityRole="alert">{visError}</Text> : null}
                  </>
                )}
                </View>
              </FormScrollView>
            )}
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root:        { flex: 1, backgroundColor: brand.paper },
  facts:       { paddingHorizontal: 24, marginTop: 16 },
  rail:        { paddingTop: 10 },
  waiting:     { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 36, paddingTop: 44, paddingHorizontal: 20 },
  struck:      { transform: [{ rotate: TILT_DEG }] },
  first:       { alignItems: 'center', paddingTop: 44, paddingHorizontal: 24, gap: 30 },
  firstWords:  { alignSelf: 'stretch' },
  firstName:   { color: brand.ink },
  firstSub:    { fontSize: 18, lineHeight: 24, fontWeight: '600', letterSpacing: -0.35, color: brand.secondary, marginTop: 4 },
  grid:        { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 34, paddingHorizontal: 16, paddingTop: 44 },
  cell:        { alignItems: 'center', gap: 20 },
  cellWords:   { alignSelf: 'stretch', paddingHorizontal: 10 },
  cellName:    { fontSize: 18, lineHeight: 22, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  cellSub:     { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary, marginTop: 1 },
  revokedTag:  { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, color: DANGER, marginTop: 1 },
  free:        { borderRadius: 24, borderWidth: 2, borderStyle: 'dashed', borderColor: '#A9AAB4', alignItems: 'center', justifyContent: 'center', transform: [{ rotate: TILT_DEG }] },
  freeAlone:   { width: 150, height: 150 },
  empty:       { alignItems: 'center', paddingHorizontal: 28, paddingTop: 48, paddingBottom: 12, gap: 34 },
  emptyText:   { fontSize: 20, lineHeight: 27, fontWeight: '700', letterSpacing: -0.5, color: brand.ink, textAlign: 'center' },
  ticket:      { marginTop: 26 },
  visError:    { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: DANGER },
  pressed:     { opacity: 0.86, transform: [{ scale: 0.975 }] },
});

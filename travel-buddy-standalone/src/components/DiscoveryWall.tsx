import { HideCardMenu } from './compass/HideCardMenu.tsx'; import { EventMenuScrollView } from '../features/eventMenu/EventMenuScrollView.tsx';
import { VisibleRecommendation } from './discovery/VisibleRecommendation.tsx';
import React, { useState, useEffect } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet, Alert } from 'react-native';
import { notDone } from '../lib/notDone.ts';
import { Avatar } from './ui/Avatar.tsx';
import { CachedImage } from './CachedImage.tsx';
import { useEntityHeaderImage } from '../hooks/useEntityHeaderImage.ts';
import { router } from 'expo-router';
import {
  Compass, Search, SlidersHorizontal, Bookmark, MapPin, Plus, Sparkles, Info,
  Gem, Route, Flag, ThumbsUp,
} from 'lucide-react-native'; import { ChevronRight } from './icons/directional.tsx';
import { TelegraphSendIcon } from './icons/TelegraphSendIcon.tsx';
import type { RouteStopDraft } from './RouteBuilderSheet.tsx';
import type { DiscoveryItem } from '../data/discovery.ts';
import type { NeighborhoodVibe, TravelerPick, SavedDiscoveryItem } from '../data/discovery.ts';
import { color, space, radius, type as t, shadow, layout, avatar, icon } from '../theme/tokens.ts';
import { usePlanPicker } from './PlanPickerController.tsx';
import { TravelSectionHeader, TravelEmptyState } from './primitives.tsx';
import { DiscoveryShareSheet } from './DiscoveryShareSheet.tsx';
import type { DiscoverySharePayload } from './DiscoveryShareSheet.tsx'; import { chatShareRef } from '../features/telegraph/sharing/shareApi.ts';
import { HighlightRing } from './HighlightRing.tsx';
import { HighlightViewer } from './HighlightViewer.tsx';
import { useHighlightRingState } from '../hooks/useHighlightRingState.ts';
import { saveCommunityPlace, reportCommunityPlace, getPlaceLiveStatusCached } from '../services/discovery.ts';
import { placeLiveAnchorOf } from '../features/discovery/placeLiveAnchor.ts';
import { currentDiscoveryScope, onDiscoveryScopeChange } from '../services/discoveryViewerScope.ts';
import { removeSaved } from '../services/discoveryBookmarks.ts'; import { forThisAccount } from '../services/forThisAccount.ts';
import type { PlaceReportReason, PlaceLiveStatus } from '../services/discovery.ts';
import { PlaceQuickActions } from './PlaceQuickActions.tsx';
import { communityBylineText } from '../features/discovery/communityByline.ts'; import { codeText, formatDecimal, tr } from '../i18n/index.ts';

/**
 * Live open-now status for community place cards. Reuses the shared
 * getPlaceLiveStatusCached service (10-min cache, dedup, 3-concurrent limit)
 * so community cards add no new fetch path. The 600 ms delay skips cards the
 * user scrolls past quickly. Honest degradation: any failure returns null and
 * the caller renders nothing. The place's own coordinates are the identity
 * anchor (lead ruling D-67): a card without them fetches nothing, because no
 * live record could be confirmed as that place.
 */
function useLiveOpenNow(name: string | null | undefined, lat: number | null | undefined, lng: number | null | undefined): boolean | null {
  const [liveStatus, setLiveStatus] = useState<PlaceLiveStatus | null>(null);
  useEffect(() => {
    setLiveStatus(null);
    const anchor = placeLiveAnchorOf({ lat, lng });
    if (!name?.trim() || !anchor) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      getPlaceLiveStatusCached(name, anchor)
        .then((ls) => { if (!cancelled) setLiveStatus(ls); })
        .catch(() => {});
    }, 600);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [name, lat, lng]);
  return liveStatus?.available && typeof liveStatus.openNow === 'boolean'
    ? liveStatus.openNow
    : null;
}

/** Verified live "Open now / Closed now" pill — renders nothing when status is unknown. */
function LiveOpenPill({ openNow, testID }: { openNow: boolean | null; testID?: string }) {
  if (openNow == null) return null;
  return (
    <View
      style={[lp.pill, openNow ? lp.open : lp.closed]}
      testID={testID}
      accessibilityLabel={openNow ? tr('discovery.openNowVerifiedLive') : tr('discovery.closedNowVerifiedLive')}
    >
      <Text style={[lp.text, { color: openNow ? '#047857' : '#B91C1C' }]}>
        {openNow ? tr('discovery.openNow') : tr('discovery.closedNow')}
      </Text>
    </View>
  );
}

const lp = StyleSheet.create({
  pill:   { borderRadius: 999, paddingHorizontal: 7, paddingVertical: 2, borderWidth: 1, alignSelf: 'flex-start' },
  open:   { backgroundColor: '#ECFDF5', borderColor: '#A7F3D0' },
  closed: { backgroundColor: '#FEF2F2', borderColor: '#FECACA' },
  text:   { fontSize: 10, fontWeight: '700' },
});

// Module-level set so saved state survives card unmount/remount during scroll recycling.
// Pre-populated by prefillSavedPlaceIds() on Discovery load so returning users
// see filled bookmarks for places they saved in previous sessions.
const savedPlaceIds = new Set<string>();

// Subscribers are notified after prefillSavedPlaceIds() mutates the set so
// already-mounted cards can re-check their id and re-render if needed.
type SavedListener = () => void;
const savedListeners = new Set<SavedListener>();
const pendingSaves = new Set<string>();
let savedViewer = currentDiscoveryScope().viewer;
let savedGeneration = 0;

function notifyBookmarks() {
  for (const fn of savedListeners) fn();
}

onDiscoveryScopeChange(() => {
  const next = currentDiscoveryScope().viewer;
  if (savedViewer === next) return; // A mute invalidates a feed, not the traveler's save set.
  savedViewer = next;
  savedGeneration++;
  savedPlaceIds.clear();
  pendingSaves.clear();
  notifyBookmarks();
});

function subscribeToSavedIds(fn: SavedListener): () => void {
  savedListeners.add(fn);
  return () => savedListeners.delete(fn);
}

/**
 * Seed the module-level saved set from the API response.
 * Called once on Discovery mount (when the user is signed in).
 * Existing entries are not removed — this is additive only.
 * Notifies all mounted card subscribers so they re-render immediately.
 */
export function prefillSavedPlaceIds(ids: string[]): void {
  let changed = false;
  for (const id of ids) {
    if (!savedPlaceIds.has(id)) { savedPlaceIds.add(id); changed = true; }
  }
  if (changed) notifyBookmarks();
}

const REPORT_REASONS: { label: string; value: PlaceReportReason }[] = [
  { label: tr('discovery.spam'),        value: 'spam' },
  { label: tr('discovery.offensive'),   value: 'offensive' },
  { label: tr('discovery.inaccurate'),  value: 'inaccurate' },
  { label: tr('discovery.unsafe'),      value: 'unsafe' },
  { label: tr('discovery.duplicate'),   value: 'duplicate' },
  { label: tr('discovery.otherReason'),       value: 'other' },
];

function showReportSheet(placeId: string, onDone?: () => void) {
  Alert.alert(
    tr('discovery.reportThisPlace'),
    tr('discovery.whyReportingPlace'),
    [
      ...REPORT_REASONS.map(({ label, value }) => ({
        text: label,
        onPress: forThisAccount(async () => {
          const result = await reportCommunityPlace(placeId, value);
          Alert.alert(
            result.ok ? tr('discovery.reported') : tr('discovery.couldNotReport'),
            result.ok
              ? tr('discovery.thanksHelpingKeepDiscoveryAccurate')
              : tr('discovery.pleaseTryAgainLater'),
          );
          if (result.ok) onDone?.();
        }),
      })),
      { text: tr('common.cancel'), style: 'cancel' as const },
    ],
  );
}

/* ── Header ── */
export function DiscoveryHeader({
  city = 'Cebu', filterCount = 0, onSearch, onFilter, onSaved, // i18n-ignore: the name of a city
}: {
  city?: string; filterCount?: number;
  onSearch?: () => void; onFilter?: () => void; onSaved?: () => void;
}) {
  return (
    <View style={[h.wrap, { paddingTop: space.sm }]}>
      <View style={h.row}>
        <Compass size={26} color={color.signal} />
        <View style={{ flex: 1 }}>
          <Text style={h.title}>{tr('discovery.discovery2', { city })}</Text>
          <Text style={h.sub}>{tr('discovery.placesGemsExperiencesMatchVibe')}</Text>
        </View>
      </View>
      <View style={h.controls}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.search')} style={h.iconBtn} onPress={onSearch} hitSlop={6}><Search size={20} color={color.ink} /></Pressable>
        <Pressable style={h.filterBtn} onPress={onFilter} hitSlop={6}>
          <SlidersHorizontal size={18} color={color.ink} />
          <Text style={h.filterText}>{tr('discovery.filter')}</Text>
          {filterCount > 0 && <View style={h.badge}><Text style={h.badgeText}>{filterCount}</Text></View>}
        </Pressable>
        <View style={{ flex: 1 }} />
        <Pressable style={h.savedBtn} onPress={onSaved} hitSlop={6}>
          <Bookmark size={17} color={color.signal} />
          <Text style={h.savedText}>{tr('discovery.savedSection')}</Text>
        </Pressable>
      </View>
    </View>
  );
}

/* ── Provisional label pill ── */
function ProvNote({ text }: { text: string }) {
  return (
    <View style={prov.row}>
      <Info size={12} color={color.mute} />
      <Text style={prov.text}>{text}</Text>
    </View>
  );
}

/* ── Compass Pick / For You ── */
export function CompassPickBlock({ pick, side }: { pick: DiscoveryItem; side: DiscoveryItem[] }) {
  const planPicker = usePlanPicker();
  return (
    <View style={cp.wrap}>
      <Pressable accessible={false} style={cp.hero} onPress={() => router.push('/(tabs)/ai')}>
        <View style={cp.heroMedia}>
          <View style={cp.labelDark}><Text style={cp.labelDarkText}>{tr('discovery.compassPick')}</Text></View>
        </View>
        <View style={cp.heroBody}>
          <View style={cp.heroTitleRow}>
            <Text style={cp.heroTitle}>{pick.name}</Text>
            <Sparkles size={16} color={color.signal} />
          </View>
          <Text style={cp.heroSub}>{tr('discovery.compassPick2', { category: codeText(pick.category.replace(/-/g, '_')) })}</Text>
          <View style={cp.locRow}><MapPin size={13} color={color.onInk} /><Text style={cp.heroLoc}>{pick.neighborhood}, {pick.city}</Text></View>
          <View style={cp.matchRow}><Info size={13} color={color.onInk} /><Text style={cp.matchText} numberOfLines={2}>{pick.blurb}</Text></View>
          <View style={cp.heroBtns}>
            <Pressable style={cp.ghostBtn} onPress={() => router.push('/(tabs)/ai')}><Text style={cp.ghostText}>{tr('discovery.viewDetails')}</Text></Pressable>
            <Pressable style={cp.addBtn} onPress={() => planPicker.open({ id: pick.id, type: 'experience', title: pick.name, city: pick.city, category: 'Compass Pick' /* i18n-ignore: stored with the plan */ })}>
              <Plus size={15} color={color.onInk} /><Text style={cp.addText}>{tr('discovery.addToPlan')}</Text>
            </Pressable>
          </View>
        </View>
      </Pressable>

      <View style={cp.sideCol}>
        {side.map((s) => (
          <Pressable key={s.id} style={cp.sideCard} onPress={() => router.push('/(tabs)/ai')}>
            <View style={cp.sideBody}>
              <View style={[cp.sideTag, s.source === 'traveler' ? cp.tagGreen : cp.tagGray]}>
                <Text style={[cp.sideTagText, s.source === 'traveler' ? cp.tagGreenText : cp.tagGrayText]}>
                  {s.source === 'traveler' ? tr('discovery.popularWithTravelers') : tr('discovery.starterCityNote')}
                </Text>
              </View>
              <Text style={cp.sideTitle}>{s.name}</Text>
              <Text style={cp.sideBlurb} numberOfLines={2}>{s.blurb}</Text>
              {s.source === 'traveler' && s.savedCount
                ? <View style={cp.savedRow}><Bookmark size={11} color={color.mute} /><Text style={cp.savedNote}>{tr('discovery.savedByTravelers', { count: s.savedCount })}</Text></View>
                : <ProvNote text={tr('discovery.starterCityNoteProvisional')} />}
            </View>
            <View style={cp.sideThumb} />
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/* ── Category chips with icons ── */
export function CategoryChips({ active, onPick, categories }: { active: string; onPick: (c: string) => void; categories: readonly string[] }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={cc.row}>
      {categories.map((c) => {
        const on = c === active;
        return (
          <Pressable key={c} style={[cc.chip, on && cc.chipOn]} onPress={() => onPick(c)}>
            <Text style={[cc.chipText, on && cc.chipTextOn]}>{c}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/* ── Featured experience card (horizontal) ── */
export function FeaturedCard({ item, onAdd }: { item: DiscoveryItem; onAdd?: () => void }) {
  return (
    <Pressable accessible={false} style={fc.card} onPress={() => router.push('/(tabs)/ai')}>
      <View style={fc.media}>
        <View style={fc.sparkle}><Sparkles size={14} color={color.onInk} /></View>
      </View>
      <View style={fc.body}>
        <Text style={fc.title} numberOfLines={1}>{item.name}</Text>
        <Text style={fc.sub} numberOfLines={1}>{item.blurb}</Text>
        <View style={fc.locRow}><MapPin size={11} color={color.mute} /><Text style={fc.loc} numberOfLines={1}>{item.neighborhood}</Text></View>
        <View style={fc.btnRow}>
          <Pressable style={fc.addBtn} onPress={onAdd}><Text style={fc.addText}>{tr('discovery.addToPlan')}</Text></Pressable>
          <Pressable style={fc.saveBtn} hitSlop={6}><Bookmark size={16} color={color.mute} /></Pressable>
        </View>
      </View>
    </Pressable>
  );
}

export function SectionHead({ title, onViewAll }: { title: string; onViewAll?: () => void }) {
  return (
    <View style={sh.row}>
      <Text style={sh.title}>{title}</Text>
      <View style={{ flex: 1 }} />
      {onViewAll && (
        <Pressable style={sh.viewAll} onPress={onViewAll} hitSlop={6}>
          <Text style={sh.viewAllText}>{tr('common.viewAll')}</Text>
          <ChevronRight size={15} color={color.signal} />
        </Pressable>
      )}
    </View>
  );
}

/* ─────────────────────────────────────────────────────────────────────────────
   DiscoveryWall2 exports — merged here so DiscoveryWall is the single canonical file.
   ───────────────────────────────────────────────────────────────────────────── */

/** Shared avatar with optional HighlightRing for Discovery user avatars. */
function DiscoveryUserAvatar({ userId, avatarUrl, size, handle }: { userId?: string; avatarUrl: string; size: number; handle?: string | null }) {
  const ringState = useHighlightRingState(userId ?? null);
  const [viewerOpen, setViewerOpen] = useState(false);
  const onPress = ringState?.hasActive
    ? () => setViewerOpen(true)
    : handle
    ? () => router.push(`/u/${encodeURIComponent(handle)}` as any)
    : undefined;
  return (
    <>
      <HighlightRing
        hasActive={ringState?.hasActive ?? false}
        allViewed={ringState?.allViewed ?? false}
        size={size}
        ringWidth={1.5}
        gap={1.5}
        onPress={onPress}
      >
        <Avatar uri={avatarUrl} name={handle} size={size} />
      </HighlightRing>
      {ringState?.highlights && (
        <HighlightViewer
          visible={viewerOpen}
          highlights={ringState.highlights}
          onClose={() => setViewerOpen(false)}
        />
      )}
    </>
  );
}

/* ── Hidden Gems ── */
export function HiddenGemCard({ gem, onAddToRoute }: { gem: DiscoveryItem; onAddToRoute?: (draft: RouteStopDraft) => void }) {
  const planPicker = usePlanPicker();
  const [shareVisible, setShareVisible] = useState(false);
  const { saved, saving, save, displayCount } = useCommunityBookmark(gem.id, gem.savedCount);
  const [reported, setReported] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  const liveOpenNow = useLiveOpenNow(gem.name, gem.lat, gem.lng);

  // Resolves: gem.imageUrl → category fallback asset. Never null.
  const resolvedImageUrl = useEntityHeaderImage({
    url: gem.imageUrl,
    entityType: 'hidden_gem',
    category: gem.category ?? undefined,
  });
  const sharePayload: DiscoverySharePayload = {
    sourceId: gem.id,
    sourceType: 'traveler_pick', // gem.id is a discovery_places id, not a hidden_gems one: the chat cannot open it, so no share is offered (D35-2)
    title: gem.name,
    category: gem.category ?? 'Hidden Gem', // i18n-ignore: sent with the message, the same in every language
    city: gem.city ?? gem.neighborhood ?? '',
    blurb: gem.blurb,
  };
  return (
    <>
      <View style={g.card}>
        <View style={g.media}>
          {resolvedImageUrl && !imgFailed ? (
            <CachedImage
              source={{ uri: resolvedImageUrl }}
              style={StyleSheet.absoluteFillObject}
              resizeMode="cover"
              onError={() => setImgFailed(true)}
            />
          ) : null}
          <View style={g.gemBadge}><Gem size={14} color={color.onInk} /></View>
          <Pressable
            style={g.saveIcon}
            hitSlop={layout.hitSlop}
            accessibilityRole="button"
            accessibilityLabel={saved ? tr('discovery.saved2', { name: gem.name }) : tr('discovery.save', { name: gem.name })}
            accessibilityState={{ busy: saving, selected: saved, disabled: saving || saved }}
            disabled={saving || saved}
            onPress={save}
          >
            <Bookmark size={15} color={color.onInk} fill={saved ? color.onInk : 'none'} />
          </Pressable>
        </View>
        <View style={g.body}>
          <Text style={g.name} numberOfLines={1}>{gem.name}</Text>
          <View style={g.locRow}><MapPin size={11} color={color.mute} /><Text style={g.loc} numberOfLines={1}>{gem.neighborhood}</Text></View>
          {liveOpenNow != null && (
            <View style={{ marginTop: 3 }}>
              <LiveOpenPill openNow={liveOpenNow} testID={`gem-open-now-${gem.id}`} />
            </View>
          )}
          {gem.rating != null && (
            <View style={g.ratingRow}>
              <Text style={g.ratingStar}>★</Text>
              <Text style={g.ratingValue}>{formatDecimal(gem.rating.toFixed(1))}</Text>
            </View>
          )}
          {(gem as any).worthItCount != null && (gem as any).worthItCount > 0 && (
            <View style={g.worthItRow}>
              <ThumbsUp size={11} color="#047857" strokeWidth={2} />
              <Text style={g.worthItText}>{tr('discovery.worthIt', { count: (gem as any).worthItCount })}</Text>
            </View>
          )}
          <Text style={g.blurb} numberOfLines={2}>{gem.blurb}</Text>
          {displayCount > 0 && (
            <View style={g.savedRow}>
              <Bookmark size={11} color={color.mute} />
              <Text style={g.savedNote}>{tr('discovery.savedByTravelers', { count: displayCount })}</Text>
            </View>
          )}
          {gem.submittedBy ? (
            <View style={g.byRow}>
              <DiscoveryUserAvatar userId={gem.submittedBy.id} avatarUrl={gem.submittedBy.avatarUrl} size={18} handle={gem.submittedBy.handle} />
              <Pressable accessibilityRole={gem.submittedBy.handle ? "button" : "text"} disabled={!gem.submittedBy.handle}
                hitSlop={layout.hitSlop}
                onPress={gem.submittedBy.handle ? () => router.push(`/u/${encodeURIComponent(gem.submittedBy!.handle!)}` as any) : undefined}
              >
                {/* C19: resolved from (displayName, handle) only — never the legacy `name`,
                    which carries `@username` when the server withheld the name and can
                    contradict the server's one `nameAllowed` decision. */}
                <Text style={g.by}>{tr('discovery.by', { communityBylineText: communityBylineText(gem.submittedBy) })}</Text>
              </Pressable>
            </View>
          ) : null}
          <View style={g.btnRow}>
            <PlaceQuickActions
              place={{ id: gem.id, name: gem.name, city: gem.city ?? null }}
              sourceId={gem.id} recommendationId={gem.recommendationId}
              variant="light"
            />
            {onAddToRoute ? (
              <Pressable
                style={({ pressed }) => [g.routeBtn, pressed && { opacity: layout.pressedOpacity }]}
                onPress={() => onAddToRoute({ id: gem.id, title: gem.name, lat: null, lng: null, sourceType: 'hidden_gem', sourceId: gem.id, category: gem.category as string })}
                hitSlop={layout.hitSlop}
              >
                <Route size={12} color={color.deep} />
                <Text style={g.routeText}>{tr('discovery.route')}</Text>
              </Pressable>
            ) : null}
            {chatShareRef(sharePayload) ? <Pressable accessibilityRole="button" accessibilityLabel={tr('discovery.share', { name: gem.name })}
              style={({ pressed }) => [g.shareBtn, pressed && { opacity: layout.pressedOpacity }]}
              hitSlop={layout.hitSlop}
              onPress={() => setShareVisible(true)}
            >
              <TelegraphSendIcon size={13} color={color.mute} />
            </Pressable> : null}
            <Pressable accessibilityRole="button" accessibilityLabel={reported ? tr('discovery.gemReported') : tr('discovery.reportGem')}
              style={({ pressed }) => [g.reportBtn, pressed && { opacity: layout.pressedOpacity }]}
              hitSlop={layout.hitSlop}
              disabled={reported}
              onPress={() => showReportSheet(gem.id, () => setReported(true))}
            >
              <Flag size={13} color={reported ? color.mute : color.mute} />
            </Pressable><HideCardMenu card={gem.hideable ?? {}} label={tr('compass.hideOrMuteFrom', { name: gem.name })} style={g.reportBtn} />
          </View>
        </View>
      </View>
      <DiscoveryShareSheet
        visible={shareVisible}
        item={sharePayload}
        onClose={() => setShareVisible(false)}
      />
    </>
  );
}

export function HiddenGemsSection({ gems, onAddToRoute }: { gems: DiscoveryItem[]; onAddToRoute?: (draft: RouteStopDraft) => void }) {
  return (
    <View>
      <TravelSectionHeader title={tr('discovery.hiddenGemsByTravelers')} onAction={() => router.push('/gems' as any)} />
      {gems.length === 0 ? (
        <TravelEmptyState title={tr('discovery.noHiddenGemsYet')} sub={tr('discovery.beFirstShareSpotTravelersShouldKnow')} />
      ) : (
        <EventMenuScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={g.strip}>
          {gems.slice(0, 5).map((gem) => <VisibleRecommendation key={gem.id} item={gem.id} token={gem.recommendationId}><HiddenGemCard gem={gem} onAddToRoute={onAddToRoute} /></VisibleRecommendation>)}
        </EventMenuScrollView>
      )}
    </View>
  );
}

/* ── Neighborhoods / Areas by Vibe ── */
export function NeighborhoodCard({ n }: { n: NeighborhoodVibe }) {
  return (
    <Pressable style={nb.card} onPress={() => router.push('/(tabs)/ai')}>
      <View style={nb.media} />
      <View style={nb.overlay}>
        <Text style={nb.vibe} numberOfLines={1}>{n.vibe}</Text>
        <Text style={nb.area} numberOfLines={1}>{n.area}</Text>
      </View>
    </Pressable>
  );
}

export function NeighborhoodsSection({ items }: { items: NeighborhoodVibe[] }) {
  return (
    <View>
      <TravelSectionHeader title={tr('discovery.neighborhoodsAreasByVibe')} onAction={() => router.push('/saved')} />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={nb.strip}>
        {items.slice(0, 5).map((n) => <NeighborhoodCard key={n.id} n={n} />)}
      </ScrollView>
      <View style={{ paddingHorizontal: space.lg }}><ProvNote text={tr('discovery.oftenAssociatedStarterCityNotesProvisional')} /></View>
    </View>
  );
}

/* ── Traveler Picks ── */
export function TravelerPickCard({ pick, onAddToRoute }: { pick: TravelerPick; onAddToRoute?: (draft: RouteStopDraft) => void }) {
  const planPicker = usePlanPicker();
  const { saved, saving, save, displayCount } = useCommunityBookmark(pick.id, pick.savedCount);
  const [reported, setReported] = useState(false);
  const liveOpenNow = useLiveOpenNow(pick.place, pick.lat, pick.lng);
  return (
    <View style={tpk.card}>
      <View style={tpk.head}>
        <DiscoveryUserAvatar userId={pick.user.id} avatarUrl={pick.user.avatarUrl} size={32} handle={pick.user.handle} />
        <View style={{ flex: 1 }}>
          <Pressable accessibilityRole={pick.user.handle ? "button" : "text"} disabled={!pick.user.handle}
            hitSlop={layout.hitSlop}
            onPress={pick.user.handle ? () => router.push(`/u/${encodeURIComponent(pick.user.handle!)}` as any) : undefined}
          >
            {/* C19 — the same one rule as the hidden-gem byline above. */}
            <Text style={tpk.user}>{communityBylineText(pick.user)}</Text>
          </Pressable>
          <Text style={tpk.time}>{pick.timeAgo}</Text>
        </View>
        <View style={tpk.tag}><Text style={tpk.tagText}>{pick.tagText ?? pick.tag}</Text></View>
      </View>
      <View style={tpk.placeRow}>
        <Text style={tpk.place} numberOfLines={1}>{pick.place}</Text>
        <LiveOpenPill openNow={liveOpenNow} testID={`pick-open-now-${pick.id}`} />
        {pick.rating != null && (
          <View style={tpk.rating}><Text style={tpk.ratingStar}>★</Text><Text style={tpk.ratingText}>{formatDecimal(pick.rating.toFixed(1))}</Text></View>
        )}
      </View>
      <Text style={tpk.note} numberOfLines={1}>{pick.note}</Text>
      {displayCount > 0 && (
        <View style={tpk.savedRow}>
          <Bookmark size={11} color={color.mute} />
          <Text style={tpk.savedNote}>{tr('discovery.savedByTravelers', { count: displayCount })}</Text>
        </View>
      )}
      <View style={tpk.btnRow}>
        <Pressable
          style={({ pressed }) => [tpk.saveBtn, pressed && { opacity: layout.pressedOpacity }]}
          hitSlop={layout.hitSlop}
          accessibilityRole="button"
          accessibilityLabel={saved ? tr('discovery.saved3', { place: pick.place }) : tr('discovery.save2', { place: pick.place })}
          accessibilityState={{ busy: saving, selected: saved, disabled: saving || saved }}
          disabled={saving || saved}
          onPress={save}
        >
          <Bookmark size={14} color={saved ? color.signal : color.mute} fill={saved ? color.signal : 'none'} />
          <Text style={[tpk.saveText, saved && { color: color.signal }]}>{saved ? tr('discovery.saved') : tr('common.save')}</Text>
        </Pressable>
        {onAddToRoute ? (
          <Pressable
            style={({ pressed }) => [tpk.routeBtn, pressed && { opacity: layout.pressedOpacity }]}
            onPress={() => onAddToRoute({ id: pick.id, title: pick.place, lat: null, lng: null, sourceType: 'place', sourceId: pick.id, category: pick.tag })}
          >
            <Route size={12} color={color.deep} />
            <Text style={tpk.routeText}>{tr('discovery.route')}</Text>
          </Pressable>
        ) : null}
        <Pressable style={({ pressed }) => [tpk.addBtn, pressed && { opacity: layout.pressedOpacity }]}
          onPress={() => planPicker.open({ id: pick.id, type: 'place', title: pick.place, city: pick.city, category: pick.tag, rankSurface: pick.recommendationId ? 'discovery' : null, rankRecommendationId: pick.recommendationId })}>
          <Text style={tpk.addText}>{tr('discovery.addToPlan')}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={reported ? tr('discovery.pickReported') : tr('discovery.reportPick')}
          style={({ pressed }) => [tpk.reportBtn, pressed && { opacity: layout.pressedOpacity }]}
          hitSlop={layout.hitSlop}
          disabled={reported}
          onPress={() => showReportSheet(pick.id, () => setReported(true))}
        >
          <Flag size={13} color={color.mute} />
        </Pressable><HideCardMenu card={pick.hideable ?? {}} label={tr('compass.hideOrMuteFrom', { name: pick.place })} style={tpk.reportBtn} />
      </View>
    </View>
  );
}

export function TravelerPicksSection({ picks, onAddToRoute }: { picks: TravelerPick[]; onAddToRoute?: (draft: RouteStopDraft) => void }) {
  return (
    <View>
      <TravelSectionHeader title={tr('discovery.travelerPicks')} />
      {picks.length === 0 ? (
        <TravelEmptyState title={tr('discovery.noTravelerPicksYet')} sub={tr('discovery.recommendationsFromTravelersWillShow')} />
      ) : (
        <View style={tpk.strip}>
          {picks.slice(0, 3).map((p) => <VisibleRecommendation key={p.id} item={p.id} token={p.recommendationId}><TravelerPickCard pick={p} onAddToRoute={onAddToRoute} /></VisibleRecommendation>)}
        </View>
      )}
    </View>
  );
}

/* ── Saved Ideas ── */
export function SavedIdeasSection({ items }: { items: SavedDiscoveryItem[] }) {
  const planPicker = usePlanPicker();
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const visible = items.filter((it) => !removed.has(it.id));
  return (
    <View>
      <TravelSectionHeader title={tr('discovery.savedIdeas')} onAction={() => router.push('/saved')} />
      {visible.length === 0 ? (
        <TravelEmptyState title={tr('discovery.nothingSavedYet')} sub={tr('discovery.savePlacesGemsExperiencesBuildTrip')} action={tr('discovery.exploreTheCity')} onAction={() => router.push('/(tabs)/discovery')} />
      ) : (
        <View style={sv.list}>
          {visible.map((it) => (
            <View key={it.id} style={sv.row}>
              <View style={sv.thumb} />
              <View style={{ flex: 1 }}>
                <Text style={sv.name} numberOfLines={1}>{it.name}</Text>
                <Text style={sv.meta} numberOfLines={1}>{codeText(it.type)} · {it.neighborhood}</Text>
              </View>
              <Pressable style={({ pressed }) => [sv.addBtn, pressed && { opacity: layout.pressedOpacity }]}
                onPress={() => planPicker.open({ id: it.id, type: 'place', title: it.name, city: it.neighborhood, category: it.type })}>
                <Plus size={13} color={color.signal} /><Text style={sv.addText}>{tr('discovery.addToPlan')}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={tr('discovery.removeFromSaved', { name: it.name })}
                hitSlop={layout.hitSlop}
                onPress={() => {
                  setRemoved((prev) => new Set([...prev, it.id]));
                  removeSaved(it.id).catch(() => {
                    setRemoved((prev) => { const s = new Set(prev); s.delete(it.id); return s; });
                  });
                }}
              >
                <Bookmark size={17} color={color.signal} fill={color.signal} />
              </Pressable>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

/* ── Ask Compass card ── */
export function AskCompassCard() {
  const prompts = [tr('discovery.promptBuildNight'), tr('discovery.promptFindMore'), tr('discovery.promptSavedIntoPlan'), tr('discovery.whatMatchesMyVibe')];
  return (
    <View style={ac.card}>
      <View style={ac.head}>
        <View style={ac.icon}><Sparkles size={18} color={color.onInk} /></View>
        <View style={{ flex: 1 }}>
          <Text style={ac.title}>{tr('discovery.askCompass')}</Text>
          <Text style={ac.sub}>{tr('discovery.turnDiscoveriesIntoPlanUsesSavedIdeas')}</Text>
        </View>
      </View>
      <View style={ac.prompts}>
        {prompts.map((p) => (
          <Pressable key={p} style={({ pressed }) => [ac.prompt, pressed && { opacity: layout.pressedOpacity }]} onPress={() => router.push('/(tabs)/ai')}>
            <Text style={ac.promptText}>{p}</Text>
            <ChevronRight size={14} color={color.signal} />
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/* ─── Styles ─────────────────────────────────────────────────────────────── */

const h = StyleSheet.create({
  wrap: { backgroundColor: color.paper, paddingHorizontal: space.lg, paddingBottom: space.md, borderBottomWidth: 1, borderBottomColor: color.haze },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  title: { ...t.hero, color: color.ink, fontSize: 28 },
  sub: { ...t.small, color: color.mute, marginTop: 1 },
  controls: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: space.md },
  iconBtn: { width: avatar.s42, height: avatar.s42, borderRadius: avatar.s42 / 2, borderWidth: 1, borderColor: color.haze, alignItems: 'center', justifyContent: 'center', backgroundColor: color.paperRaised },
  filterBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: space.md, height: 42, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  filterText: { ...t.bodyStrong, color: color.ink },
  badge: { minWidth: 20, height: 20, borderRadius: 10, backgroundColor: color.signal, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5 },
  badgeText: { ...t.stamp, color: color.onInk, fontFamily: 'Courier' },
  savedBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: space.md, height: 42, borderRadius: radius.pill, borderWidth: 1.5, borderColor: color.signal, backgroundColor: color.paperRaised },
  savedText: { ...t.bodyStrong, color: color.signal },
});

const prov = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
  text: { ...t.small, color: color.mute, fontSize: 11, fontStyle: 'italic' },
});

const cp = StyleSheet.create({
  wrap: { flexDirection: 'row', gap: space.md, paddingHorizontal: space.lg },
  hero: { flex: 1.3, borderRadius: radius.lg, overflow: 'hidden', backgroundColor: color.ink, ...shadow.card },
  heroMedia: { height: 90, backgroundColor: color.deep, padding: space.md },
  labelDark: { alignSelf: 'flex-start', backgroundColor: color.signal, paddingHorizontal: space.sm, paddingVertical: 3, borderRadius: radius.sm },
  labelDarkText: { ...t.stamp, color: color.onInk, fontFamily: 'Courier' },
  heroBody: { padding: space.md, gap: 5 },
  heroTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  heroTitle: { ...t.title, color: color.onInk, fontSize: 19 },
  heroSub: { ...t.small, color: color.haze },
  locRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  heroLoc: { ...t.small, color: color.onInk },
  matchRow: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: 'rgba(255,255,255,0.12)', alignSelf: 'flex-start', paddingHorizontal: space.sm, paddingVertical: 3, borderRadius: radius.sm, marginTop: 2 },
  matchText: { ...t.small, color: color.onInk, fontSize: 11 },
  heroBtns: { flexDirection: 'row', gap: space.sm, marginTop: space.sm },
  ghostBtn: { flex: 1, paddingHorizontal: space.xs, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, paddingVertical: space.sm, alignItems: 'center' },
  ghostText: { ...t.small, textAlign: 'center', fontWeight: '700', color: color.onInk },
  addBtn: { flex: 1, paddingHorizontal: space.xs, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 4, backgroundColor: color.signal, borderRadius: radius.md, paddingVertical: space.sm },
  addText: { ...t.small, fontWeight: '800', color: color.onInk, flexShrink: 1 },
  sideCol: { flex: 1, gap: space.md },
  sideCard: { flex: 1, flexDirection: 'row', backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, overflow: 'hidden' },
  sideBody: { flex: 1, padding: space.sm, gap: 3 },
  sideTag: { alignSelf: 'flex-start', paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.sm },
  tagGray: { backgroundColor: color.haze },
  tagGreen: { backgroundColor: '#E3F1EA' },
  sideTagText: { fontFamily: 'Courier', fontSize: 7.5, fontWeight: '700', letterSpacing: 0.5 },
  tagGrayText: { color: color.mute },
  tagGreenText: { color: color.success },
  sideTitle: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  sideBlurb: { ...t.small, color: color.mute, fontSize: 11 },
  savedRow: { flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 2 },
  savedNote: { ...t.small, color: color.mute, fontSize: 10 },
  sideThumb: { width: 60, backgroundColor: color.deep },
});

const cc = StyleSheet.create({
  row: { gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  chipOn: { backgroundColor: color.signal, borderColor: color.signal },
  chipText: { ...t.small, fontWeight: '700', color: color.ink },
  chipTextOn: { color: color.onInk },
});

const fc = StyleSheet.create({
  card: { width: 160, backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, overflow: 'hidden', ...shadow.card },
  media: { height: 110, backgroundColor: color.deep, padding: space.sm },
  sparkle: { width: icon.s26, height: icon.s26, borderRadius: icon.s26 / 2, backgroundColor: color.signal, alignItems: 'center', justifyContent: 'center' },
  body: { padding: space.md, gap: 3 },
  title: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  sub: { ...t.small, color: color.mute, fontSize: 11 },
  locRow: { flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 1 },
  loc: { ...t.small, color: color.mute, fontSize: 11 },
  btnRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: space.sm },
  addBtn: { flex: 1, paddingHorizontal: space.xs, borderWidth: 1.5, borderColor: color.signal, borderRadius: radius.sm, paddingVertical: 6, alignItems: 'center' },
  addText: { ...t.small, textAlign: 'center', fontWeight: '800', color: color.signal, fontSize: 12 },
  saveBtn: { padding: 4 },
});

const sh = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, marginTop: space.xl, marginBottom: space.md },
  title: { ...t.title, color: color.ink, fontSize: 20, flexShrink: 1 },
  viewAll: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  viewAllText: { ...t.small, color: color.signal, fontWeight: '700' },
});

const g = StyleSheet.create({
  strip: { gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.xs },
  card: { width: 200, backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, overflow: 'hidden', ...shadow.card },
  media: { height: 120, backgroundColor: color.deep, padding: space.sm, justifyContent: 'space-between', flexDirection: 'row' },
  gemBadge: { width: avatar.s28, height: avatar.s28, borderRadius: avatar.s28 / 2, backgroundColor: color.success, alignItems: 'center', justifyContent: 'center' },
  saveIcon: { width: avatar.s28, height: avatar.s28, borderRadius: avatar.s28 / 2, backgroundColor: 'rgba(17,17,15,0.4)', alignItems: 'center', justifyContent: 'center' },
  body: { padding: space.md, gap: 3 },
  name: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  locRow: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  loc: { ...t.small, color: color.mute, fontSize: 11 },
  blurb: { ...t.small, color: color.mute, fontSize: 12, marginTop: 2 },
  byRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4 },
  by: { ...t.small, color: color.mute, fontSize: 11 },
  btnRow: { marginTop: space.sm, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.xs },
  addBtn: { flex: 1, borderWidth: 1.5, borderColor: color.signal, borderRadius: radius.sm, paddingVertical: 6, alignItems: 'center' },
  addText: { ...t.small, fontWeight: '800', color: color.signal, fontSize: 12 },
  routeBtn: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: space.sm, paddingVertical: 6, borderRadius: radius.sm, borderWidth: 1, borderColor: color.deep },
  routeText: { ...t.small, fontWeight: '700', color: color.deep, fontSize: 11 },
  shareBtn: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm, borderWidth: 1, borderColor: color.haze },
  reportBtn: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm, borderWidth: 1, borderColor: color.haze },
  savedRow: { flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 2 },
  savedNote: { ...t.small, color: color.mute, fontSize: 10 },
  ratingRow: { flexDirection: 'row', alignItems: 'center', gap: 2, marginTop: 1 },
  ratingStar: { fontSize: 10, color: '#F59E0B', lineHeight: 13 },
  ratingValue: { fontSize: 10, color: color.ink, fontWeight: '600' },
  worthItRow: { flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 1 },
  worthItText: { fontSize: 10, color: '#047857', fontWeight: '600' },
});

const nb = StyleSheet.create({
  strip: { gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.xs },
  card: { width: 150, height: 96, borderRadius: radius.md, overflow: 'hidden', backgroundColor: color.ink, ...shadow.card },
  media: { ...StyleSheet.absoluteFillObject, backgroundColor: color.deep },
  overlay: { ...StyleSheet.absoluteFillObject, justifyContent: 'flex-end', padding: space.sm, backgroundColor: 'rgba(17,17,15,0.28)' },
  vibe: { ...t.bodyStrong, color: color.onInk, fontSize: 14 },
  area: { ...t.small, color: color.onInkMute, fontSize: 11 },
});

const tpk = StyleSheet.create({
  strip: { gap: space.md, paddingHorizontal: space.lg },
  card: { backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.md, gap: 6, ...shadow.card },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  user: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  time: { ...t.small, color: color.faint, fontSize: 11 },
  tag: { backgroundColor: color.haze, paddingHorizontal: space.sm, paddingVertical: 2, borderRadius: radius.sm },
  tagText: { ...t.small, color: color.mute, fontWeight: '700', fontSize: 11 },
  placeRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  place: { ...t.bodyStrong, color: color.ink, flex: 1 },
  rating: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  ratingStar: { fontSize: 10, color: '#F59E0B', lineHeight: 13 },
  ratingText: { ...t.small, color: color.ink, fontWeight: '700' },
  note: { ...t.small, color: color.mute },
  btnRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: 2 },
  saveBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: space.md, paddingVertical: 6, borderRadius: radius.sm, borderWidth: 1, borderColor: color.haze },
  saveText: { ...t.small, color: color.mute, fontWeight: '700' },
  addBtn: { flex: 1, paddingHorizontal: space.xs, borderWidth: 1.5, borderColor: color.signal, borderRadius: radius.sm, paddingVertical: 6, alignItems: 'center' },
  addText: { ...t.small, textAlign: 'center', fontWeight: '800', color: color.signal, fontSize: 12 },
  routeBtn: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: space.sm, paddingVertical: 6, borderRadius: radius.sm, borderWidth: 1, borderColor: color.deep },
  routeText: { ...t.small, fontWeight: '700', color: color.deep, fontSize: 11 },
  reportBtn: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm, borderWidth: 1, borderColor: color.haze },
  savedRow: { flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 1 },
  savedNote: { ...t.small, color: color.mute, fontSize: 10 },
});

const sv = StyleSheet.create({
  list: { gap: space.sm, paddingHorizontal: space.lg },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.sm },
  thumb: { width: 44, height: 44, borderRadius: radius.sm, backgroundColor: color.deep },
  name: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  meta: { ...t.small, color: color.mute, fontSize: 11 },
  addBtn: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: space.sm, paddingVertical: 6, borderRadius: radius.sm, borderWidth: 1, borderColor: color.haze },
  addText: { ...t.small, fontWeight: '700', color: color.signal, fontSize: 12, flexShrink: 1 },
});

const ac = StyleSheet.create({
  card: { marginHorizontal: space.lg, marginTop: space.xl, backgroundColor: color.ink, borderRadius: radius.lg, padding: space.lg, gap: space.md, ...shadow.card },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  icon: { width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, backgroundColor: color.signal, alignItems: 'center', justifyContent: 'center' },
  title: { ...t.title, color: color.onInk, fontSize: 18 },
  sub: { ...t.small, color: color.onInkMute, marginTop: 1 },
  prompts: { gap: space.sm },
  prompt: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: 'rgba(255,255,255,0.08)', borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.md },
  promptText: { ...t.bodyStrong, color: color.onInk, fontSize: 14 },
});

function useCommunityBookmark(id: string, count?: number | null) {
  // A stable snapshot avoids re-rendering unrelated cards on each save.
  const snapshot = () => `${savedGeneration}/${savedPlaceIds.has(id)}/${pendingSaves.has(id)}`;
  React.useSyncExternalStore(subscribeToSavedIds, snapshot, snapshot);
  const generation = savedGeneration;
  const [added, setAdded] = useState<{ id: string; generation: number } | null>(null);
  const save = async () => {
    if (generation !== savedGeneration || savedPlaceIds.has(id) || pendingSaves.has(id)) return;
    pendingSaves.add(id);
    notifyBookmarks();
    try {
      const result = await saveCommunityPlace(id);
      if (result.ok && generation === savedGeneration) {
        savedPlaceIds.add(id);
        setAdded({ id, generation });
      } else if (!result.ok && generation === savedGeneration) notDone('save this place', result.error);
    } finally {
      if (generation === savedGeneration) {
        pendingSaves.delete(id);
        notifyBookmarks();
      }
    }
  };
  const increment = added?.id === id && added.generation === generation ? 1 : 0;
  return { saved: savedPlaceIds.has(id), saving: pendingSaves.has(id), save, displayCount: (count ?? 0) + increment };
}

import React, { memo, useCallback, useState } from 'react';
import { Alert, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Bookmark, Ellipsis, Flag, Gem, Route, X } from 'lucide-react-native';
import type { DiscoveryItem } from '../../../data/discovery.ts';
import type { RouteStopDraft } from '../../RouteBuilderSheet.tsx';
import { EventMenuScrollView } from '../../../features/eventMenu/EventMenuScrollView.tsx';
import { useVisibleEvent } from '../../../features/eventMenu/useVisibleEvent.ts';
import { communityBylineText } from '../../../features/discovery/communityByline.ts';
import { placeLiveAnchorOf } from '../../../features/discovery/placeLiveAnchor.ts';
import { useHighlightRingState } from '../../../hooks/useHighlightRingState.ts';
import { notDone } from '../../../lib/notDone.ts';
import { getPlaceLiveStatusCached, reportCommunityPlace, saveCommunityPlace, type PlaceReportReason } from '../../../services/discovery.ts';
import { forThisAccount } from '../../../services/forThisAccount.ts';
import { brand, corner, displayText, voice } from '../../../theme/brand.ts';
import { avatar } from '../../../theme/tokens.ts';
import { CachedImage } from '../../CachedImage.tsx';
import { HideCardMenu } from '../../compass/HideCardMenu.tsx';
import { HighlightRing } from '../../HighlightRing.tsx';
import { HighlightViewer } from '../../HighlightViewer.tsx';
import { PlaceQuickActions } from '../../PlaceQuickActions.tsx';
import { Avatar } from '../../ui/Avatar.tsx';
import { TicketShape } from '../../ui/Ticket.tsx';
import { VisibleRecommendation } from '../VisibleRecommendation.tsx';
import { ShelfTitle } from './CityShelf.tsx';
import { WordShade } from './WordShade.tsx';
import { webState } from '../../../lib/spokenOnWeb.ts';

const WIDTH = 268, MOST = 10;

const REASONS: ReadonlyArray<{ label: string; value: PlaceReportReason }> = [
  { label: 'Spam', value: 'spam' }, { label: 'Offensive', value: 'offensive' }, { label: 'Inaccurate', value: 'inaccurate' },
  { label: 'Unsafe', value: 'unsafe' }, { label: 'Duplicate', value: 'duplicate' }, { label: 'Other', value: 'other' },
];

function askWhy(id: string, reported: () => void) {
  Alert.alert('Report this place', 'Why are you reporting this place?', [
    ...REASONS.map(({ label, value }) => ({
      text: label,
      onPress: forThisAccount(async () => {
        const result = await reportCommunityPlace(id, value);
        Alert.alert(result.ok ? 'Reported' : 'Could not report', result.ok ? 'Thanks for helping keep Discovery accurate.' : 'Please try again later.');
        if (result.ok) reported();
      }),
    })),
    { text: 'Cancel', style: 'cancel' as const },
  ]);
}

/** Open or closed as the live record of this very place says, asked when the poster comes into view. Null while nothing could be confirmed. */
function useLiveOpen({ id, name, lat, lng }: DiscoveryItem) {
  const [answer, setAnswer] = useState<{ about: string; open: boolean } | null>(null);
  const about = name?.trim() && placeLiveAnchorOf({ lat, lng }) ? [name, lat, lng].join('|') : undefined;
  const ask = useCallback(async () => {
    const anchor = placeLiveAnchorOf({ lat, lng });
    const live = anchor && about ? await getPlaceLiveStatusCached(name, anchor).catch(() => null) : null;
    if (about && live?.available && typeof live.openNow === 'boolean') setAnswer({ about, open: live.openNow });
  }, [about, name, lat, lng]);
  const card = useVisibleEvent(id, about, ask);
  return { card, live: answer && answer.about === about ? answer.open : null };
}

/** Who shared it: the portrait opens their highlights where there are some, and otherwise their profile, as the name does. */
function SharedBy({ by }: { by: NonNullable<DiscoveryItem['submittedBy']> }) {
  const ring = useHighlightRingState(by.id ?? null);
  const [watching, setWatching] = useState(false);
  const name = communityBylineText(by);
  const profile = by.handle ? () => router.push(`/u/${encodeURIComponent(by.handle!)}` as never) : undefined;
  return (
    <View style={s.by}>
      <HighlightRing hasActive={ring?.hasActive ?? false} allViewed={ring?.allViewed ?? false} size={avatar.s34} ringWidth={2} gap={1.5}
        onPress={ring?.hasActive ? () => setWatching(true) : profile} accessibilityLabel={`${ring?.hasActive ? 'Open highlights for' : 'Open profile of'} ${name}`}>
        <Avatar uri={by.avatarUrl} name={by.handle} size={avatar.s34} />
      </HighlightRing>
      <Pressable accessibilityRole={profile ? 'button' : 'text'} disabled={!profile} onPress={profile} hitSlop={12} style={s.byWords}>
        <Text style={s.byName} numberOfLines={2}>Shared by {name}</Text>
      </Pressable>
      {ring?.highlights && <HighlightViewer visible={watching} highlights={ring.highlights} onClose={() => setWatching(false)} />}
    </View>
  );
}

interface GemPosterProps {
  gem: DiscoveryItem;
  saved: boolean;
  onSaved: (id: string) => void;
  onOpen: (id: string) => void;
  onAddToRoute?: (draft: RouteStopDraft) => void;
}

/**
 * One gem as a poster. Everything that can be done with it lies behind one button, so that the photograph stays a
 * photograph. Without one of its own it lies on ink with the mark of a gem: the picture of its kind would pass for it.
 */
function GemPoster({ gem, saved, onSaved, onOpen, onAddToRoute }: GemPosterProps) {
  const [saving, setSaving] = useState(false);
  const [reported, setReported] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [tools, setTools] = useState(false);
  const { card, live } = useLiveOpen(gem);
  const photo = gem.imageUrl && failed !== gem.imageUrl ? gem.imageUrl : null;
  const worthIt = gem.worthItCount ?? 0;
  // The list is not read again after a save: the person's own is counted here until the server sends another number. Where the server gave no number there is none.
  const [before, setBefore] = useState<number | null>(null);
  const count = (gem.savedCount ?? 0) + (saved && before !== null && before === gem.savedCount ? 1 : 0);
  const facts = [gem.rating != null && `${gem.rating.toFixed(1)} out of 5`, worthIt > 0 && `${worthIt} say it is worth it`, count > 0 && `Saved by ${count} ${count === 1 ? 'traveler' : 'travelers'}`].filter(Boolean).slice(0, 2).join(' · ');
  const save = forThisAccount(async () => {
    if (saved || saving) return;
    setSaving(true);
    try {
      const result = await saveCommunityPlace(gem.id);
      if (result.ok) { setBefore(gem.savedCount ?? null); onSaved(gem.id); }
      else notDone('save this place', result.error);
    } finally { setSaving(false); }
  });
  return (
    <View ref={card} collapsable={false} style={s.poster}>
      {photo ? (
        <View style={StyleSheet.absoluteFill}>
          <CachedImage source={{ uri: photo }} thumbnailWidth={WIDTH * 2} style={StyleSheet.absoluteFill} resizeMode="cover" onError={() => setFailed(photo)} />
          <WordShade kind={tools ? 'all' : 'poster'} />
        </View>
      ) : null}
      <Pressable accessibilityRole="button" accessibilityLabel={[gem.name, gem.neighborhood].filter(Boolean).join(', ')} onPress={() => onOpen(gem.id)} onAccessibilityTap={() => onOpen(gem.id) /* VoiceOver: the tools can lie over the middle */}
        style={({ pressed }) => [StyleSheet.absoluteFill, s.ring, pressed && s.touched]} />
      <View style={s.top} pointerEvents="box-none">
        {live != null ? (
          <View testID={`gem-open-now-${gem.id}`} accessible accessibilityLabel={live ? 'Open now, checked live' : 'Closed now, checked live'} style={s.live}>
            <Text style={[s.liveText, { color: live ? '#047857' : '#B91C1C' }]}>{live ? 'Open now' : 'Closed now'}</Text>
          </View>
        ) : <View />}
        <View style={s.corner} pointerEvents="box-none">
          <Pressable accessibilityRole="button" accessibilityLabel={saved ? `Saved ${gem.name}` : `Save ${gem.name}`} accessibilityState={{ busy: saving, selected: saved, disabled: saving || saved }}
            disabled={saving || saved} onPress={() => void save()} style={({ pressed }) => [s.round, pressed && s.pressed]}>
            <Bookmark size={21} strokeWidth={2.2} color={saved ? brand.accent : brand.paper} fill={saved ? brand.accent : 'none'} />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={tools ? 'Close' : `More for ${gem.name}`} accessibilityState={{ expanded: tools }} {...webState({ expanded: tools })}
            onPress={() => setTools(open => !open)} style={({ pressed }) => [s.round, pressed && s.pressed]}>
            {tools ? <X size={21} strokeWidth={2.3} color={brand.paper} /> : <Ellipsis size={22} strokeWidth={2.4} color={brand.paper} />}
          </Pressable>
        </View>
      </View>
      {tools ? (
        <View style={s.tools}>
          <PlaceQuickActions place={{ id: gem.id, name: gem.name, city: gem.city ?? null }} sourceId={gem.id} recommendationId={gem.recommendationId} />
          <View style={s.toolRow}>
            {onAddToRoute ? (
              <Pressable accessibilityRole="button" style={({ pressed }) => [s.tool, pressed && s.pressed]}
                onPress={() => onAddToRoute({ id: gem.id, title: gem.name, lat: null, lng: null, sourceType: 'hidden_gem', sourceId: gem.id, category: gem.category as string })}>
                <Route size={18} strokeWidth={2.2} color={brand.paper} /><Text style={s.toolText}>Route</Text>
              </Pressable>
            ) : null}
            <Pressable accessibilityRole="button" accessibilityLabel={reported ? 'Gem reported' : 'Report gem'} disabled={reported}
              onPress={() => askWhy(gem.id, () => setReported(true))} style={({ pressed }) => [s.tool, pressed && s.pressed]}>
              <Flag size={18} strokeWidth={2.2} color={brand.paper} /><Text style={s.toolText}>{reported ? 'Reported' : 'Report'}</Text>
            </Pressable>
            <HideCardMenu card={gem.hideable ?? {}} label={`Hide or mute from ${gem.name}`} tint={brand.paper} style={s.toolRound} />
          </View>
        </View>
      ) : null}
      <View style={s.words} pointerEvents="box-none">
        <View pointerEvents="none">
          {photo || tools ? null : (
            <View style={s.mark}>
              <View style={StyleSheet.absoluteFill}><TicketShape width={78} height={56} tilted /></View>
              <View><Gem size={30} strokeWidth={2.1} color={brand.ink} /></View>
            </View>
          )}
          <Text style={[s.name, gem.name.length > 34 && s.longName]} numberOfLines={4}>{gem.name}</Text>
          {gem.neighborhood ? <Text style={s.where} numberOfLines={1}>{gem.neighborhood}</Text> : null}
          {gem.blurb ? <Text style={s.blurb} numberOfLines={2}>{gem.blurb}</Text> : null}
          {facts ? <Text style={s.facts} numberOfLines={2}>{facts}</Text> : null}
        </View>
        {gem.submittedBy ? <SharedBy by={gem.submittedBy} /> : null}
      </View>
    </View>
  );
}

interface CityGemsProps {
  gems: readonly DiscoveryItem[];
  /** The ids in the viewer's saves, as far as they are known. */
  savedIds: ReadonlySet<string>;
  onSaved: (id: string) => void;
  onOpen: (id: string) => void;
  onAddToRoute?: (draft: RouteStopDraft) => void;
}

/** The hidden gems of this city that travelers shared. */
export const CityGems = memo(function CityGems({ gems, savedIds, onSaved, onOpen, onAddToRoute }: CityGemsProps) {
  if (gems.length === 0) return null;
  return (
    <View testID="city-gems">
      <ShelfTitle title="Hidden gems" note="Shared by travelers." all={{ label: 'All hidden gems', onPress: () => router.push('/gems' as never) }} />
      <EventMenuScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.rail}>
        {gems.slice(0, MOST).map(gem => (
          <VisibleRecommendation key={gem.id} item={gem.id} token={gem.recommendationId}>
            <GemPoster gem={gem} saved={savedIds.has(gem.id)} onSaved={onSaved} onOpen={onOpen} onAddToRoute={onAddToRoute} />
          </VisibleRecommendation>
        ))}
      </EventMenuScrollView>
    </View>
  );
});

const s = StyleSheet.create({
  rail: { gap: 12, paddingHorizontal: 16 },
  poster: { width: WIDTH, minHeight: 396, flexGrow: 1, borderRadius: corner.card, overflow: 'hidden', justifyContent: 'space-between', backgroundColor: brand.ink },
  touched: { backgroundColor: 'rgba(20,20,22,0.25)' },
  // The poster cuts what lies outside it, so a browser draws the ring of the keyboard inside.
  ring: Platform.OS === 'web' ? { borderRadius: corner.card, outlineOffset: -4 } : {},
  top: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', padding: 12, minHeight: 68 },
  corner: { flexDirection: 'row', gap: 8 },
  round: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(20,20,22,0.62)' },
  live: { minHeight: 32, borderRadius: 16, paddingHorizontal: 13, justifyContent: 'center', backgroundColor: brand.paper, marginTop: 6 },
  liveText: { fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.2 },
  tools: { paddingHorizontal: 16, gap: 10 },
  toolRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  tool: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 44, borderRadius: 22, paddingHorizontal: 15, backgroundColor: 'rgba(255,255,255,0.12)' },
  toolRound: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.12)' },
  toolText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },
  words: { paddingHorizontal: 18, paddingBottom: 18, paddingTop: 24, gap: 14 },
  mark: { width: 78, height: 56, alignItems: 'center', justifyContent: 'center', marginBottom: 24 },
  name: { ...displayText(27), color: brand.paper },
  longName: displayText(23),
  where: { marginTop: 5, fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },
  blurb: { marginTop: 4, fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.paper },
  facts: { marginTop: 6, ...voice.print, fontSize: 14, lineHeight: 19, color: brand.paper },
  by: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  byWords: { flexShrink: 1, justifyContent: 'center' },
  byName: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },
  pressed: { transform: [{ scale: 0.95 }], opacity: 0.85 },
});

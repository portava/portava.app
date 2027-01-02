import { codeWords } from '../lib/codeWords.ts';
import { ImagePressable } from './ui/ImagePressable.tsx';
import { compassPlaceRoute } from '../hooks/compass/useCompassCards.ts'; import { showAlert } from '../lib/showAlert.ts'; import { forThisAccount } from '../services/forThisAccount.ts';
import React, { useState, useEffect, useCallback, useRef, Component, type ErrorInfo, type ReactNode } from 'react';
import { View, Text, Image, Pressable, ScrollView, StyleSheet, Alert, ActivityIndicator, Platform } from 'react-native';
import { Modal } from './ui/Modal.tsx'; import { SafeAreaView } from 'react-native-safe-area-context';
import { SavedPlacesMapView } from './SavedPlacesMapView';
import { openDirectionsTo } from '../lib/maps.ts';
import { Avatar } from './ui/Avatar.tsx';
import { DisplayMediaImage } from './ui/DisplayMediaImage.tsx';
import { postTileStill } from '../lib/media/videoPosterRef.ts';
import { router, useFocusEffect } from 'expo-router';
import {
  CalendarDays, Clock, MapPin, CheckCircle2, UserPlus, Sparkles, Bookmark, Plus, ChevronRight, Map as MapIcon,
  MessageCircle, ShieldCheck, ImagePlus, Info, Bell, Play, Gem, Stamp, type LucideIcon,
} from 'lucide-react-native';
import { useTripPosts } from '../hooks/usePosts.ts';
import { useTripSavedPlaces } from '../hooks/useTripSavedPlaces.ts'; import { isCrewSave } from '../features/trips/savedPlaces/tripSavedPlacesSync.ts'; import { SavedPlaceRemoveButton, useOwnsTripOfCrewSaves } from '../features/trips/savedPlaces/SavedPlaceRemoveButton.tsx';
import { fetchCompassTripBrief, reportCompassViewed, type CompassRecommendation, type CompassBriefAttention } from '../services/compass.ts';
import { resolveCompassTitle, formatCompassSubtitle } from '../utils/compassFormat.ts';
import { openTripChat } from '../services/messaging.ts';
import { createPlanItem } from '../features/trips/planning/tripPlan.ts';
import type { BookmarkedPlace } from '../services/discoveryBookmarks.ts';
import type { SavedIdea, TimelineDay, PassportStamp, User } from '../types/models.ts';
import type { TripPlan, TripPlanStatus } from '../__fixtures__/tripDetail.ts';
import { color, space, radius, type as t, shadow, avatar, icon, dot } from '../theme/tokens.ts';
import { brand, corner, displayText, TILT, voice } from '../theme/brand.ts';
import { CardWaiting, SIDE, tripCard } from '../features/trips/shared/tripLook.tsx';
import { PassportStampCard } from './PassportStampCard.tsx';
import { TravelSectionHeader, TravelEmptyState } from './primitives.tsx';
import { HighlightRing } from './HighlightRing.tsx';
import { HighlightViewer } from './HighlightViewer.tsx';
import { AddToPlanSheet } from './AddToPlanSheet.tsx';
import { useHighlightRingState } from '../hooks/useHighlightRingState.ts';


/* ── Trip hero header ── */
export { TripHero } from './trip/TripFront.tsx';

const firstLarge = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/* ── Today / Next Up ── */
export function TodayNextUp({ nextUp, planEmpty = true, tripId, action, onViewPlan }: {
  nextUp: any | null;
  /** False while the plan is read, could not be read, or has something in it: "Nothing planned yet" would be untrue. */
  planEmpty?: boolean;
  tripId?: string;
  /** Next-best-action payload from useNextBestAction (Trip Brain wave). */
  action?: {
    title: string;
    detail: string | null;
    category: string;
    severity: string;
    dueAt: string | null;
  } | null;
  /**
   * Brings this trip's plan into view. "View Plan" used to push the Trips tab,
   * which LEFT the trip the traveller was reading; the plan is a section of
   * this same page. Without it the button is not drawn.
   */
  onViewPlan?: () => void;
}) {
  if (!nextUp && !action && !planEmpty) return null;
  return (
    <View>
      {nextUp ? <SectionHead title="Next up" onViewAll={onViewPlan} /> : null}
      {!nextUp && action ? (
        // Next-best-action card (readiness-driven; server flag-gated: absent flag
        // means `action` is null and the empty state below renders as before).
        <View style={nx.card}>
          <Text style={nx.kind}>{[firstLarge(codeWords(action.category ?? 'next')), action.dueAt ? `by ${new Date(action.dueAt).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}` : null].filter(Boolean).join(', ')}</Text>
          <Text accessibilityRole="header" style={nx.title}>{action.title}</Text>
          {action.detail ? <Text style={nx.meta}>{action.detail}</Text> : null}
          <View style={nx.btns}>
            {onViewPlan ? <Pressable accessibilityRole="button" style={({ pressed }) => [nx.button, nx.primary, pressed && nx.pressed]} onPress={onViewPlan}><Text style={nx.primaryText}>View Plan</Text></Pressable> : null}
            <Pressable accessibilityRole="button" style={({ pressed }) => [nx.button, pressed && nx.pressed]} onPress={() => router.push('/(tabs)/ai')}><Text style={nx.buttonText}>Ask Compass</Text></Pressable>
          </View>
        </View>
      ) : !nextUp ? (
        <View style={nx.card}>
          <Text style={nx.title}>Nothing planned yet. Add a plan or ask Compass to build your first night.</Text>
          <View style={nx.btns}>
            <Pressable accessibilityRole="button" style={({ pressed }) => [nx.button, nx.primary, pressed && nx.pressed]} onPress={() => router.push('/(tabs)/ai')}><Text style={nx.primaryText}>Ask Compass</Text></Pressable>
          </View>
        </View>
      ) : (
        <View style={nx.card}>
          <Text style={nx.kind}>{firstLarge([nextUp.badge, nextUp.time].filter(Boolean).join(', '))}</Text>
          <Text style={nx.title}>{nextUp.title}</Text>
          <View style={nx.line}><MapPin size={19} strokeWidth={2.2} color={brand.ink} /><Text style={nx.lineText}>{nextUp.place}</Text></View>
          <View style={nx.line}>
            <Avatar uri={nextUp.host.avatarUrl} name={nextUp.host.name} size={28} />
            <Text style={nx.lineText}>Hosted by {nextUp.host.name.split(' ')[0]}</Text>
          </View>
          <View style={nx.line}>
            <AvatarRow people={nextUp.attendees} />
            <Text style={nx.lineText}>{nextUp.attendeeCount} going</Text>
          </View>
          <View style={nx.btns}>
            {onViewPlan ? <Pressable accessibilityRole="button" style={({ pressed }) => [nx.button, nx.primary, pressed && nx.pressed]} onPress={onViewPlan}><Text style={nx.primaryText}>View Plan</Text></Pressable> : null}
            <Pressable accessibilityRole="button"
              style={({ pressed }) => [nx.button, pressed && nx.pressed]}
              onPress={async () => {
                if (!tripId) { router.push('/(tabs)/messages' as any); return; }
                const res = await openTripChat(tripId);
                if (res.ok && res.data?.threadId) {
                  router.push(`/messages/${res.data.threadId}?threadType=trip&contextId=${encodeURIComponent(tripId)}` as any);
                } else {
                  router.push('/(tabs)/messages' as any);
                }
              }}
            >
              <Text style={nx.buttonText}>Message Group</Text>
            </Pressable>
          </View>
        </View>
      )}
    </View>
  );
}

function AvatarRow({ people }: { people: any[] }) {
  return (
    <View style={{ flexDirection: 'row' }}>
      {people.slice(0, 4).map((u, i) => (
        <Avatar key={u.id} uri={u.avatarUrl} name={u.name} size={22} style={[nx.attAvatarRing, { marginLeft: i === 0 ? 0 : -9, zIndex: 4 - i }]} />
      ))}
    </View>
  );
}

/* ── Trip Timeline ── */
export function TripTimeline({ days }: { days: TimelineDay[] }) {
  const [active, setActive] = useState(0);
  const day = days[active] ?? days[0];
  return (
    <View style={section.wrap}>
      <SectionHead title="Trip Timeline" />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={tl.dayRow}>
        {days.map((d, i) => (
          <Pressable accessibilityRole="tab" accessibilityState={{ selected: i === active }} aria-selected={i === active} key={d.iso} style={[tl.dayTab, i === active && tl.dayTabOn]} onPress={() => setActive(i)}>
            <Text style={[tl.dayLabel, i === active && tl.dayLabelOn]}>{d.dateLabel}</Text>
            <Text style={[tl.daySub, i === active && tl.dayLabelOn]}>{d.dateSub}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <View style={tl.items}>
        {day.items.length === 0 ? (
          <Text style={tl.empty}>No plans this day yet. Add one or ask Compass.</Text>
        ) : day.items.map((it) => (
          <View key={it.id} style={tl.item}>
            <View style={tl.timeCol}>
              <Text style={tl.itemTime}>{it.time}</Text>
              <View style={[tl.dot, it.kind === 'free' && tl.dotOpen]} />
            </View>
            <View style={[tl.itemCard, it.kind === 'free' && tl.itemFree]}>
              <Text style={tl.itemTitle}>{it.title}</Text>
              {it.place ? <Text style={tl.itemPlace}>{it.place}</Text> : null}
              {it.attendeeCount ? <Text style={tl.itemGoing}>{it.attendeeCount} going</Text> : null}
            </View>
          </View>
        ))}
      </View>
      <Pressable accessibilityRole="button" style={tl.viewFull} onPress={() => router.push('/(tabs)/trips')}>
        <Text style={tl.viewFullText}>View full itinerary</Text>
        <ChevronRight size={15} color={color.signal} />
      </Pressable>
    </View>
  );
}

/* ── Saved Ideas ── */
export function SavedIdeas({ ideas }: { ideas: SavedIdea[]; tripId: string }) {
  const CAT_TONE: Record<string, { bg: string; fg: string }> = {
    Food: { bg: '#FCE9E4', fg: color.signal },
    Nightlife: { bg: '#EFE7FA', fg: '#7A4DBF' },
    Nature: { bg: '#E3F1EA', fg: color.success },
    Beach: { bg: '#E2EDF0', fg: color.deep },
  };
  const hasAny = ideas.length > 0;
  return (
    <View style={section.wrap}>
      <SectionHead title="Saved Ideas" onViewAll={hasAny ? () => router.push('/saved') : undefined} />
      {!hasAny ? (
        <View style={si.empty}><Text style={si.emptyText}>Save places from the Discovery Wall to build this trip.</Text></View>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={si.strip}>
          {ideas.map((idea) => {
            const tone = CAT_TONE[idea.category] ?? { bg: color.haze, fg: color.mute };
            return (
              <View key={idea.id} style={si.card}>
                <View style={si.media}>
                  <View style={si.bookmark}><Bookmark size={15} color={color.onInk} fill={color.onInk} /></View>
                </View>
                <View style={si.body}>
                  <Text style={si.name} numberOfLines={1}>{idea.name}</Text>
                  <Text style={si.hood} numberOfLines={1}>{idea.neighborhood}</Text>
                  <View style={[si.cat, { backgroundColor: tone.bg }]}><Text style={[si.catText, { color: tone.fg }]}>{idea.category}</Text></View>
                </View>
              </View>
            );
          })}
        </ScrollView>
      )}
    </View>
  );
}

/* ── Trip Saved Places ──────────────────────────────────────────────────────
 * Shows bookmarked Discovery places in the context of a specific trip.
 * The X button uses remove() for an optimistic delete with rollback: the item
 * disappears instantly and reappears with an error alert if storage fails.
 * The full toggle is still available for add/remove via the TripWishlistPicker.
 * One card stands for all saves of a place, the member's own first. When only a
 * crewmate's is left the card says so, and only the trip owner has an X on it,
 * which asks first (SavedPlaceRemoveButton).
 * ─────────────────────────────────────────────────────────────────────────── */
export function TripSavedPlacesSection({ tripId }: { tripId: string }) {
  const { places, loading, error: placesError, remove, isRemoving, clearAll, syncLabel } = useTripSavedPlaces(tripId); const isOwner = useOwnsTripOfCrewSaves(tripId, places); // WP-10: syncLabel says when this is not the whole trip list

  const [showMap, setShowMap] = useState(false);
  const closeMap = () => setShowMap(false);
  const canMap = Platform.OS !== 'web' && places.some(p => p.lat != null && p.lng != null);

  const handleClearAll = () => {
    Alert.alert(
      'Clear all saved places?',
      'This removes every place you saved for this trip. Your other saved places and those of your crewmates stay. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear all',
          style: 'destructive',
          onPress: forThisAccount(() => {
            clearAll().catch(() => {
              showAlert('Something went wrong', "Couldn't clear your saved places. Please try again.");
            });
          }),
        },
      ],
    );
  };

  return (
    <View style={section.wrap}>
      <SectionHead
        title="Saved Places"
        note={syncLabel ? syncLabel.charAt(0).toUpperCase() + syncLabel.slice(1) : null}
        onViewAll={places.length > 0 ? () => router.push('/saved') : undefined}
        onClearAll={places.length > 0 ? handleClearAll : undefined}
      />
      {canMap && !loading && !placesError && (
        <Pressable accessibilityRole="button" style={tsp.mapButton} onPress={() => setShowMap(true)}>
          <MapIcon size={16} color={color.signal} />
          <Text style={tsp.mapLabel}>Wishlist Map</Text>
        </Pressable>
      )}
      {showMap && (
        <Modal visible onRequestClose={closeMap} animationType="slide">
          <SafeAreaView style={tsp.mapScreen}>
            <Pressable accessibilityRole="button" style={tsp.mapButton} onPress={closeMap}>
              <Text style={tsp.mapLabel}>Back</Text>
            </Pressable>
            <SavedPlacesMapView
              key={tripId}
              listId={tripId}
              places={places}
              onPlanRoute={place => {
                if (place.lat != null && place.lng != null) openDirectionsTo(place.lat, place.lng);
              }}
            />
          </SafeAreaView>
        </Modal>
      )}
      {loading ? (
        <CardWaiting label="Loading your saved places" />
      ) : placesError ? (
        // Distinct from the empty state below on purpose: "you have saved
        // nothing" and "we could not read what you saved" are different facts
        // and the second one used to be shown as the first.
        <View style={tsp.empty}>
          <Text style={tsp.emptyText}>{placesError}</Text>
        </View>
      ) : places.length === 0 ? (
        <View style={tsp.empty}>
          <Text style={tsp.emptyText}>
            No places saved yet. Explore Discovery to add some.
          </Text>
        </View>
      ) : (
        <ScrollView keyboardShouldPersistTaps="handled"
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={tsp.strip}
        >
          {places.map((place: BookmarkedPlace) => (
            <View key={place.id} style={tsp.card}>
              <View style={tsp.cardBody}>
                <Text style={tsp.name} numberOfLines={3}>{place.name}</Text>
                {place.category ? (
                  <Text style={tsp.category} numberOfLines={1}>{codeWords(place.category)}</Text>
                ) : null}
                {place.address ? (
                  <Text style={tsp.address} numberOfLines={2}>{place.address}</Text>
                ) : null}
                {isCrewSave(place) ? (
                  <Text style={tsp.crew} numberOfLines={2}>Saved by a crewmate</Text>
                ) : null}
              </View>
              <View style={tsp.tools}>
              <Pressable accessibilityRole="button"
                testID={`saved-place-remind-${place.id}`}
                style={tsp.removeBtn}
                onPress={() => {
                  router.push(
                    `/reminders/new?targetType=saved_place&targetId=${encodeURIComponent(place.id)}${place.type === 'hidden_gem' ? '&savedPlaceKind=hidden_gem' : place.type ? '&savedPlaceKind=place' : ''}&targetLabel=${encodeURIComponent(place.name)}` as any,
                  );
                }}
                accessibilityLabel={`Remind me about ${place.name}`}
              >
                <Bell size={20} strokeWidth={2.2} color={brand.ink} />
              </Pressable>
              <SavedPlaceRemoveButton
                place={place}
                isOwner={isOwner}
                isRemoving={isRemoving}
                remove={remove}
                style={tsp.removeBtn}
              />
              </View>
            </View>
          ))}
        </ScrollView>
      )}
    </View>
  );
}

const tsp = StyleSheet.create({
  mapScreen: { flex: 1, backgroundColor: color.paperRaised },
  mapButton: {
    flexDirection: 'row', alignSelf: 'flex-start', alignItems: 'center',
    gap: space.sm, minHeight: 44, paddingHorizontal: space.lg,
  },
  mapLabel: { ...t.bodyStrong, color: color.signal },
  center: {
    height: 60,
    alignItems: 'center',
    justifyContent: 'center',
  },
  empty: { paddingHorizontal: SIDE },
  emptyText: tripCard.body,
  strip: { gap: 10, paddingHorizontal: SIDE },
  card: { width: 210, minHeight: 190, padding: 18, paddingBottom: 14, borderRadius: corner.tile, backgroundColor: brand.soft },
  cardBody: { flexGrow: 1 },
  name: { ...voice.card, color: brand.ink },
  category: { ...tripCard.detail, marginTop: 6, textTransform: 'capitalize' },
  address: { ...tripCard.detail, marginTop: 1 },
  crew: { ...tripCard.detail, color: brand.ink, fontWeight: '600' },
  tools: { flexDirection: 'row', gap: 8, marginTop: 14 },
  removeBtn: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center' },
});

/* shared section header */
export function SectionHead({
  title,
  note,
  onViewAll,
  onClearAll,
}: {
  title: string;
  /** One quiet line under it. */
  note?: string | null;
  onViewAll?: () => void;
  onClearAll?: () => void;
}) {
  return (
    <View style={section.head}>
      <View style={section.words}>
        <Text accessibilityRole="header" style={section.title}>{title}</Text>
        {note ? <Text style={section.note}>{note}</Text> : null}
      </View>
      {onClearAll && (
        <Pressable accessibilityRole="button" style={section.link} onPress={onClearAll} hitSlop={6}>
          <Text style={section.linkText}>Clear all</Text>
        </Pressable>
      )}
      {onViewAll && (
        <Pressable accessibilityRole="button" style={section.link} onPress={onViewAll} hitSlop={6}>
          <Text style={section.linkText}>View all</Text>
          <ChevronRight size={18} strokeWidth={2.4} color={brand.ink} />
        </Pressable>
      )}
    </View>
  );
}

function cap(s: string) { return s.charAt(0).toUpperCase() + s.slice(1); }

/* ─────────────────────────────────────────────────────────────────────────────
   TripPage2 exports — merged here so TripPage is the single canonical file.
   ───────────────────────────────────────────────────────────────────────────── */

const PLAN_TABS: { key: TripPlanStatus; label: string }[] = [
  { key: 'joined', label: 'Joined' },
  { key: 'hosting', label: 'Hosting' },
  { key: 'requested', label: 'Requested' },
  { key: 'past', label: 'Past' },
  { key: 'saved', label: 'Saved' },
];

/* ── Plans ── */
export function TripPlans({ plans, tripId }: { plans: TripPlan[]; tripId?: string }) {
  const [tab, setTab] = useState<TripPlanStatus>('joined');
  const [addPlanOpen, setAddPlanOpen] = useState(false);
  const visible = plans.filter((p) => p.status === tab);
  return (
    <View>
      <TravelSectionHeader title="Plans" onAction={() => router.push('/(tabs)/trips')} actionLabel="View all" />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={pl.tabs}>
        {PLAN_TABS.map((tb) => (
          <Pressable accessibilityRole="tab" accessibilityState={{ selected: tab === tb.key }} aria-selected={tab === tb.key} key={tb.key} style={[pl.tab, tab === tb.key && pl.tabOn]} onPress={() => setTab(tb.key)}>
            <Text style={[pl.tabText, tab === tb.key && pl.tabTextOn]}>{tb.label}</Text>
          </Pressable>
        ))}
      </ScrollView>
      {visible.length === 0 ? (
        <>
          <TravelEmptyState
            title="No trip plans yet"
            sub="Add your first plan to start building your itinerary."
            action={tripId ? 'Add a Plan' : undefined}
            onAction={tripId ? () => setAddPlanOpen(true) : undefined}
          />
          {tripId ? (
            <AddToPlanSheet
              visible={addPlanOpen}
              tripId={tripId}
              onClose={() => setAddPlanOpen(false)}
              onAdded={() => setAddPlanOpen(false)}
            />
          ) : null}
        </>
      ) : (
        <View style={pl.list}>
          {visible.map((plan) => (
            <View key={plan.id} style={pl.card}>
              <View style={pl.media} />
              <View style={pl.body}>
                <Text style={pl.title} numberOfLines={1}>{plan.title}</Text>
                <View style={pl.line}><Clock size={12} color={color.mute} /><Text style={pl.lineText}>{plan.time}</Text></View>
                <View style={pl.line}><MapPin size={12} color={color.mute} /><Text style={pl.lineText} numberOfLines={1}>{plan.neighborhood}</Text></View>
                <Text style={pl.going}>{plan.attendeeCount} going</Text>
              </View>
              <View style={pl.actions}>
                <Pressable accessibilityRole="button" style={pl.viewBtn} onPress={() => router.push('/(tabs)/trips')}><Text style={pl.viewText}>View Plan</Text></Pressable>
                {plan.hasGroup ? (
                  <Pressable accessibilityRole="button" accessibilityLabel="Open chat"
                    style={pl.msgBtn}
                    hitSlop={{ top: 6, bottom: 8, left: 7, right: 7 }}
                    onPress={async () => {
                      if (!tripId) { router.push('/(tabs)/messages' as any); return; }
                      const res = await openTripChat(tripId);
                      if (res.ok && res.data?.threadId) {
                        router.push(`/messages/${res.data.threadId}?threadType=trip&contextId=${encodeURIComponent(tripId)}` as any);
                      } else {
                        router.push('/(tabs)/messages' as any);
                      }
                    }}
                  >
                    <MessageCircle size={15} color={color.mute} />
                  </Pressable>
                ) : null}
              </View>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

/* ── Member avatar with highlight ring ── */
function MemberAvatar({ u, currentUserId }: { u: User; currentUserId?: string | null }) {
  const ringState = useHighlightRingState(u.id);
  const [viewerOpen, setViewerOpen] = useState(false);

  const img = <Avatar uri={u.avatarUrl} name={u.name} size={48} />;

  if (!ringState?.hasActive) {
    return (
      <Pressable key={u.id} accessibilityRole="button" accessibilityLabel={`Open ${u.name}'s profile`} onPress={() => router.push(`/profile/${u.handle}`)} style={cr.avatarWrap}>
        {img}
      </Pressable>
    );
  }

  return (
    <>
      <Pressable accessible={false} tabIndex={-1} style={cr.avatarWrap} onPress={() => router.push(`/profile/${u.handle}`)}>
        <HighlightRing size={48} hasActive allViewed={ringState.allViewed} onPress={() => setViewerOpen(true)} accessibilityLabel={`Open highlights for ${u.name}`}>
          {img}
        </HighlightRing>
      </Pressable>
      <HighlightViewer
        visible={viewerOpen}
        highlights={ringState.highlights}
        currentUserId={currentUserId ?? undefined}
        onClose={() => setViewerOpen(false)}
      />
    </>
  );
}

/* ── Trip Circle ── */
export function TripCircle({ cityCount, inCity, suggested, currentUserId, tripId, city }: { cityCount: number; inCity: User[]; suggested: User[]; currentUserId?: string | null; tripId?: string; city?: string }) {
  // Object-form href (pathname + params), matching the pattern used elsewhere
  // in this file (e.g. circle-context-settings below) — a raw string href
  // with a hand-encoded query string is not guaranteed to resolve reliably
  // under Expo Router's typed-routes navigator, which expects params to be
  // passed separately from the pathname.
  const goToCircle = () =>
    router.push(tripId ? ({ pathname: '/circle', params: { tripId } } as any) : ('/circle' as any));
  return (
    <View>
      <TravelSectionHeader title="Trip Circle" onAction={goToCircle} actionLabel="View all" />
      <View style={cr.card}>
        <Text style={cr.count}>{cityCount} {cityCount === 1 ? 'buddy' : 'buddies'} near {city ?? 'your destination'}</Text>
        <View style={cr.avatars}>
          {inCity.map((u) => (
            <MemberAvatar key={u.id} u={u} currentUserId={currentUserId} />
          ))}
          <Pressable accessibilityRole="button" accessibilityLabel="Invite more buddies" style={cr.inviteBtn} onPress={goToCircle}>
            <UserPlus size={16} color={color.signal} />
          </Pressable>
        </View>
        <Pressable accessibilityRole="button" style={cr.inviteRow} onPress={goToCircle}>
          <Plus size={14} color={color.signal} /><Text style={cr.inviteText}>Invite more buddies</Text>
        </Pressable>
        <View style={cr.divider} />
        <Text style={cr.suggestLabel}>People you may want to connect with</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={cr.suggestRow}>
          {suggested.map((u) => (
            <Pressable accessibilityRole="button" key={u.id} onPress={() => router.push(`/profile/${u.handle}`)}>
              <Avatar uri={u.avatarUrl} name={u.name} size={40} />
            </Pressable>
          ))}
          <Pressable accessibilityRole="button" accessibilityLabel="View all" style={cr.suggestMore} hitSlop={2} onPress={goToCircle}><ChevronRight size={18} color={color.mute} /></Pressable>
        </ScrollView>
      </View>
    </View>
  );
}

/* ── Compass Trip Brief ── */

interface CompassTripBriefProps {
  tripId?: string;
  city?: string;
  startDate?: string;
  endDate?: string;
}

/** What a recommendation is, for the ones that are not simply a place. */
const TYPE_ICONS: Record<string, LucideIcon> = {
  event: CalendarDays,
  place: MapPin,
  hidden_gem: Gem,
  stamp: Stamp,
};

// ── Error boundary for Compass Trip Brief ────────────────────────────────────
// Prevents any unexpected render error inside the brief from crashing the whole
// trip detail screen.

export class CompassBriefErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError(_error: Error) {
    return { hasError: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Silently suppress — brief errors should never surface to the user
  }

  render() {
    if (this.state.hasError) return null;
    return this.props.children;
  }
}

function briefItemRoute(item: CompassRecommendation, tripId?: string): string {
  if (item.type === 'event') {
    // event.id is a raw UUID from the hydrator
    return `/event/${item.id}`;
  }
  if (item.type === 'hidden_gem') {
    // data.id is the raw UUID; the prefixed item.id is "gem:<uuid>"
    const rawId = (item.data?.id as string | undefined) ?? item.id.replace(/^gem:/, '');
    // With the trip: some gems show their exact place only on it.
    return tripId ? `/gems/${rawId}?tripId=${encodeURIComponent(tripId)}` : `/gems/${rawId}`;
  }
  if (item.type === 'place') {
    return compassPlaceRoute(item);
  }
  return '/(tabs)/discovery';
}

const CAN_ADD_TO_PLAN = new Set(['event', 'place', 'hidden_gem']);

function BriefItemCard({ item, tripId }: { item: CompassRecommendation; tripId?: string }) {
  const Icon = TYPE_ICONS[item.type] ?? Sparkles;
  const title = resolveCompassTitle(item);
  const [adding, setAdding] = useState(false);
  const [added, setAdded]   = useState(false);

  async function handleAddToPlan() {
    if (!tripId || added || adding) return;
    setAdding(true);
    try {
      await createPlanItem(tripId, {
        title,
        category:   item.type === 'event' ? 'activity' : 'activity',
        sourceType: item.type === 'event' ? 'meetup' : item.type === 'place' || item.type === 'hidden_gem' ? 'place' : undefined,
        sourceId:   item.id || undefined,
        locationName: item.city ?? undefined,
        notes:      item.reason ?? undefined,
      });
      setAdded(true);
    } catch {
      showAlert('Could not add', 'Try again in a moment.');
    } finally {
      setAdding(false);
    }
  }

  return (
    <View style={cb.itemCard}>
      <View style={cb.itemHead}>
        <Icon size={20} strokeWidth={2.2} color={brand.ink} />
        <Text style={cb.itemTypeText}>{item.type.replace('_', ' ')}</Text>
      </View>
      <Text style={cb.itemTitle} numberOfLines={3}>{title}</Text>
      {(() => {
        const subtitle = formatCompassSubtitle(item);
        return subtitle ? <Text style={cb.itemCity} numberOfLines={2}>{subtitle}</Text> : null;
      })()}
      <Text style={cb.itemReason} numberOfLines={3}>{item.reason}</Text>
      <View style={{ flexGrow: 1 }} />
      <View style={cb.itemBtnRow}>
        <Pressable accessibilityRole="button" accessibilityLabel={`View, ${title}`}
          style={({ pressed }) => [cb.itemBtn, cb.itemBtnView, pressed && nx.pressed]}
          onPress={() => {
            // Fire-and-forget "viewed" outcome — the recommendation was opened.
            reportCompassViewed(null, item.id);
            router.push(briefItemRoute(item, tripId) as any);
          }}
        >
          <Text style={[cb.itemBtnText, cb.itemBtnViewText]}>View</Text>
        </Pressable>
        {tripId && CAN_ADD_TO_PLAN.has(item.type) && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={added ? `Added to plan, ${title}` : `Add to plan, ${title}`}
            accessibilityState={{ busy: Boolean(adding) }}
            style={({ pressed }) => [cb.itemBtn, pressed && nx.pressed]}
            onPress={handleAddToPlan}
            disabled={adding || added}
          >
            {adding ? <ActivityIndicator size="small" color={brand.ink} />
              : added ? <CheckCircle2 size={18} strokeWidth={2.4} color={color.success} />
              : <Plus size={18} strokeWidth={2.4} color={brand.ink} />}
            <Text style={[cb.itemBtnText, added && { color: color.success }]}>{added ? 'Added' : 'Plan'}</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

export function CompassTripBrief({ tripId, city, startDate, endDate }: CompassTripBriefProps) {
  const [expanded, setExpanded]     = useState(true);
  const [items, setItems]           = useState<CompassRecommendation[]>([]);
  const [attention, setAttention]   = useState<CompassBriefAttention | null>(null);
  const [loading, setLoading]       = useState(false);
  const [fetched, setFetched]       = useState(false);

  useEffect(() => {
    if (!city && !tripId) { setFetched(true); return; }
    setLoading(true);
    fetchCompassTripBrief({ tripId: tripId ?? '', city, startDate, endDate, limit: 6 })
      .then((res) => {
        if (res.ok && res.data) {
          setItems(res.data.recommendations);
          // Trips §17.2 (TR319): the server's switch reading, shown as it was read.
          setAttention(res.data.attention ?? null);
        }
      })
      .catch(() => {})
      .finally(() => { setLoading(false); setFetched(true); });
  }, [tripId, city, startDate, endDate]);

  const suppressed = attention?.suppressed === true;

  // Hide entirely when loaded with no items (Compass disabled, no results, or
  // no city) — unless the switch withheld them, which is worth a line.
  if (fetched && items.length === 0 && !loading && !suppressed) return null;

  return (
    <View style={section.wrap}>
      <View style={section.head}>
        <Text accessibilityRole="header" style={[section.title, section.words]}>Compass Brief</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={expanded ? 'Collapse Compass Brief' : 'Expand Compass Brief'} accessibilityState={{ expanded }} aria-expanded={expanded} style={section.link} hitSlop={6} onPress={() => setExpanded((v) => !v)}>
          <Text style={section.linkText}>{expanded ? 'Collapse' : 'Expand'}</Text>
        </Pressable>
      </View>
      {loading && <CardWaiting label="Loading recommendations" style={{ marginTop: 0 }} />}
      {!loading && suppressed && (
        <Text style={cb.attentionNote} testID="compass-brief-attention">
          Commercial and entertainment suggestions are held back while this trip needs your attention
          {attention?.withheld ? ` (${attention.withheld} held back)` : ''}. Safety and logistics stay.
        </Text>
      )}
      {!loading && expanded && items.length > 0 && (
        <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={cb.strip}>
          {items.map((item) => <BriefItemCard key={item.id} item={item} tripId={tripId} />)}
        </ScrollView>
      )}
    </View>
  );
}

/* ── Trip Stamps ── */
export function TripStamps({ stamps }: { stamps: PassportStamp[] }) {
  const earned = stamps.filter((s) => !s.locked);
  const time = (s: typeof stamps[number]) => s.earnedAt && Number.isFinite(Date.parse(s.earnedAt)) ? Date.parse(s.earnedAt) : Infinity;
  const trail = [...earned].sort((a,b) => time(a)-time(b)).concat(stamps.filter(s=>s.locked));
  return (
    <View>
      <TravelSectionHeader title="Trip Stamps" onAction={() => router.push('/stamps')} actionLabel="View all" />
      {stamps.length === 0 ? (
        <TravelEmptyState title="No stamps yet. Start exploring!" sub="Earn stamps by joining plans, checking in, and sharing discoveries." />
      ) : (
        <View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={ts.strip}>
            {trail.map((s) => (
              <View key={s.id} style={{alignItems:'center', gap:6}}>
                <PassportStampCard stamp={s} rotate={TILT} onPress={() => s.locked ? router.push('/stamp-collections') : router.push({pathname:'/stamp/[stampId]',params:{stampId:s.id}})} />
                <Text style={ts.note}>{s.locked ? 'To collect' : Number.isFinite(time(s)) ? new Date(time(s)).toLocaleDateString(undefined,{day:'numeric',month:'short',year:'numeric'}) : 'Earned'}</Text>
              </View>
            ))}
          </ScrollView>
          <Text style={ts.note}>{earned.length} earned · {stamps.length - earned.length} to unlock</Text>
        </View>
      )}
    </View>
  );
}

/* ── Trip Map (entry point to the full map — no live location here) ── */
/**
 * `tripId` is the map's §11 Trip Map context.
 *
 * The /map shell reads `params.tripId` and gates three things on it — the trip
 * itinerary objects, the Optimize Today chip, and the Locate My Friends group
 * scope. This is the ONE entry point that legitimately knows which trip the
 * user is looking at; every other push to /map (gems, passport stamps, the
 * circle map, and the three Compass place/event links) is about a place or a
 * person and has no trip to name, so none of them gained the parameter.
 *
 * Optional rather than required: without a trip the header still opens the map,
 * it just opens it with no itinerary — which is the honest result, and better
 * than naming a trip that does not exist.
 *
 * The card is a tap target, not a preview. It used to draw three pins at
 * hardcoded percentages under a "Destination" label and a Plans/Saved/Hidden
 * Gems legend — none of which described the trip being viewed. The user's real
 * pins are on /map, one tap away, so the invented ones were dropped rather than
 * dressed up. Mounted by `app/trip/[id].tsx`, which is what makes `tripId`
 * reachable at all.
 */
export function TripMapPreview({ tripId }: { tripId?: string } = {}) {
  const mapHref = tripId
    ? `/map?entityTypes=trips&entry=trip&tripId=${encodeURIComponent(tripId)}`
    : '/map?entityTypes=trips&entry=trip';
  const openMap = () => router.push(mapHref as any);
  return (
    <Pressable
      style={({ pressed }) => [mp.card, pressed && nx.pressed]}
      onPress={openMap}
      accessibilityRole="button"
      accessibilityLabel="Open this trip on the map" accessibilityHint="Your stops, saved places, and hidden gems nearby. Approximate areas only. Exact locations stay private."
    >
      <MapIcon size={34} strokeWidth={2} color={brand.accent} />
      <Text style={mp.title}>See this trip on the map</Text>
      <Text style={mp.sub}>Your stops, saved places, and hidden gems nearby. Approximate areas only. Exact locations stay private.</Text>
      <View style={mp.go}><Text style={mp.goText}>View map</Text><ChevronRight size={20} strokeWidth={2.4} color={brand.ink} /></View>
    </Pressable>
  );
}

/* ── Trip Crew Map section ── */
export { CrewMapSection as TripCrewSection } from '../features/trips/crew/CrewMapSection.tsx';

/* ── Safety / Check-In (compact stub) ── */
export function TripSafety({ tripId }: { tripId?: string }) {
  return (
    <View>
      <TravelSectionHeader title="Safety & Check-In" />
      <View style={sf.card}>
        <View style={sf.head}>
          <View style={sf.icon}><ShieldCheck size={18} color={color.deep} /></View>
          <View style={{ flex: 1 }}>
            <Text style={sf.title}>Trip safety tools</Text>
            <Text style={sf.sub}>Share your location and emergency contacts with your Circle while travelling.</Text>
          </View>
        </View>
        <View style={sf.btns}>
          <Pressable accessibilityRole="button"
            style={sf.btn}
            onPress={() => router.push('/safety-history' as any)}
          >
            <Text style={sf.btnText}>Safe Return</Text>
          </Pressable>
          <Pressable accessibilityRole="button"
            style={sf.btn}
            onPress={() => router.push('/profile/edit/emergency-contacts' as any)}
          >
            <Text style={sf.btnText}>Emergency Contacts</Text>
          </Pressable>
        </View>
        <View style={sf.noteRow}><Info size={11} color={color.mute} /><Text style={sf.note}>Privacy first. You control what your Circle sees.</Text></View>
      </View>
    </View>
  );
}

/* ── Trip Posts ── */
/**
 * The trip's own feed, GET /trips/:tripId/posts. It used to be mounted with
 * `posts={[]}` (so it was always empty), drew a blank box where a picture
 * belonged, and its Add Post opened the composer with no trip — a post made
 * from here never reached this list. A post made from here is for the people on
 * the trip unless its author chooses otherwise (PulseCreate), so this strip is
 * where it is seen. Add Post is offered to accepted members only: the server
 * refuses anyone else's trip post.
 */
export function TripPostsSection({ tripId }: { tripId: string }) {
  const { data: posts, isMember, loading, error, reload } = useTripPosts(tripId);
  // Coming back from /create after posting must show the new post, so the list
  // is re-read when the page regains focus. The first focus is the mount, which
  // the hook has already loaded.
  const firstFocus = useRef(true);
  useFocusEffect(useCallback(() => {
    if (firstFocus.current) { firstFocus.current = false; return; }
    void reload();
  }, [reload]));
  const addPost = () => router.push(`/create?tripId=${encodeURIComponent(tripId)}` as any);
  return (
    <View testID="trip-posts-section" style={section.wrap}>
      <SectionHead title="Trip Posts" />
      {loading && posts.length === 0 ? (
        <CardWaiting label="Loading the posts of this trip" style={{ marginTop: 0 }} />
      ) : error ? (
        <View style={tp.note}>
          <Text style={tp.noteTitle}>Couldn't load this trip's posts</Text>
          <Pressable accessibilityRole="button" style={({ pressed }) => [tp.noteButton, pressed && nx.pressed]} onPress={() => { void reload(); }}><Text style={tp.noteButtonText}>Try again</Text></Pressable>
        </View>
      ) : posts.length === 0 ? (
        <View style={tp.note}>
          <Text style={tp.noteTitle}>No trip posts yet</Text>
          <Text style={tp.noteText}>{isMember ? 'Share a post to this trip. It shows here, on the trip page.' : 'Posts the crew shares to this trip show here.'}</Text>
          {isMember ? (
            <Pressable accessibilityRole="button" style={({ pressed }) => [tp.noteButton, pressed && nx.pressed]} onPress={addPost}>
              <ImagePlus size={19} strokeWidth={2.3} color={brand.paper} /><Text style={tp.noteButtonText}>Add Post</Text>
            </Pressable>
          ) : null}
        </View>
      ) : (
        <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={tp.strip}>
          {posts.map((post) => {
            const still = postTileStill(post);
            return (
              <ImagePressable accessibilityRole="button" key={post.id} style={tp.tile} onPress={() => router.push(`/post/${post.id}` as any)}>
                {still.uri ? (
                  <View>
                    <DisplayMediaImage uri={still.uri} width={220} height={260} style={tp.media} alt={post.content || 'Trip post'} />
                    {still.isVideo ? <View style={tp.play}><Play size={16} color={brand.paper} fill={brand.paper} /></View> : null}
                  </View>
                ) : (
                  <View style={[tp.media, tp.textOnly]}><Text style={tp.textOnlyText} numberOfLines={8}>{post.content}</Text></View>
                )}
                {still.uri && post.content ? <Text style={tp.caption} numberOfLines={2}>{post.content}</Text> : null}
              </ImagePressable>
            );
          })}
          {isMember ? (
            <Pressable accessibilityRole="button" style={({ pressed }) => [tp.addTile, pressed && nx.pressed]} onPress={addPost}>
              <ImagePlus size={28} strokeWidth={2.1} color={brand.ink} /><Text style={tp.addText}>Add Post</Text>
            </Pressable>
          ) : null}
        </ScrollView>
      )}
    </View>
  );
}

/* ─── Styles ─────────────────────────────────────────────────────────────── */


const section = StyleSheet.create({
  wrap: { marginTop: 34 },
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 16, paddingHorizontal: SIDE, marginBottom: 12 },
  words: { flexGrow: 1, flexShrink: 1 },
  title: { ...voice.section, color: brand.ink },
  note: { ...tripCard.detail, marginTop: 1 },
  link: { flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: 44 },
  linkText: { ...tripCard.link, color: brand.ink },
});

const nx = StyleSheet.create({
  card: { ...tripCard.wrap, marginTop: 14, paddingVertical: 22, paddingHorizontal: 22, backgroundColor: brand.tint },
  kind: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.strong, marginBottom: 6 },
  title: { ...voice.section, color: brand.ink },
  meta: { ...tripCard.body, marginTop: 6 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10 },
  lineText: { ...tripCard.title, flexShrink: 1 },
  // Sizing/shape come from <Avatar size>; this is the overlap ring only.
  attAvatarRing: { borderWidth: 2, borderColor: brand.tint },
  btns: { ...tripCard.buttons, marginTop: 18 },
  button: { ...tripCard.button, minHeight: 50, borderRadius: 25, paddingHorizontal: 20 },
  buttonText: { ...voice.button, color: brand.ink },
  primary: { backgroundColor: brand.ink },
  primaryText: { ...voice.button, color: brand.paper },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
});

const tl = StyleSheet.create({
  dayRow: { gap: space.sm, paddingHorizontal: space.lg, paddingBottom: space.md },
  dayTab: { alignItems: 'center', paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised, minWidth: 56 },
  dayTabOn: { backgroundColor: color.signal, borderColor: color.signal },
  dayLabel: { ...t.small, fontWeight: '800', color: color.ink, fontSize: 11 },
  daySub: { ...t.small, color: color.mute, fontSize: 11 },
  dayLabelOn: { color: color.onInk },
  items: { paddingHorizontal: space.lg, gap: space.md },
  item: { flexDirection: 'row', gap: space.md },
  timeCol: { width: 56, alignItems: 'flex-start' },
  itemTime: { ...t.small, color: color.mute, fontVariant: ['tabular-nums'], fontSize: 11 },
  dot: { width: dot.s10, height: dot.s10, borderRadius: dot.s10 / 2, backgroundColor: color.signal, marginTop: 4 },
  dotOpen: { backgroundColor: color.paper, borderWidth: 2, borderColor: color.faint },
  itemCard: { flex: 1, backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, padding: space.md, gap: 2 },
  itemFree: { borderStyle: 'dashed', backgroundColor: color.paper },
  itemTitle: { ...t.bodyStrong, color: color.ink },
  itemPlace: { ...t.small, color: color.mute },
  itemGoing: { ...t.small, color: color.mute, marginTop: 2 },
  empty: { ...t.body, color: color.mute, paddingHorizontal: space.lg },
  viewFull: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 2, marginTop: space.md },
  viewFullText: { ...t.small, color: color.signal, fontWeight: '700' },
});

const si = StyleSheet.create({
  strip: { gap: space.md, paddingHorizontal: space.lg, paddingBottom: space.sm },
  card: { width: 150, backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, overflow: 'hidden', ...shadow.card },
  media: { height: 100, backgroundColor: color.deep, alignItems: 'flex-end', padding: space.sm },
  bookmark: { width: icon.s26, height: icon.s26, borderRadius: icon.s26 / 2, backgroundColor: 'rgba(17,17,15,0.4)', alignItems: 'center', justifyContent: 'center' },
  body: { padding: space.md, gap: 4 },
  name: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  hood: { ...t.small, color: color.mute, fontSize: 11 },
  cat: { alignSelf: 'flex-start', paddingHorizontal: space.sm, paddingVertical: 2, borderRadius: radius.sm },
  catText: { ...t.small, fontWeight: '700', fontSize: 11 },
  empty: { marginHorizontal: space.lg, padding: space.lg, borderRadius: radius.md, borderWidth: 1, borderStyle: 'dashed', borderColor: color.haze },
  emptyText: { ...t.body, color: color.mute },
});

const pl = StyleSheet.create({
  tabs: { gap: space.sm, paddingHorizontal: space.lg, paddingBottom: space.md },
  tab: { paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  tabOn: { backgroundColor: color.signal, borderColor: color.signal },
  tabText: { ...t.small, fontWeight: '700', color: color.ink, fontSize: 13 },
  tabTextOn: { color: color.onInk },
  list: { gap: space.md, paddingHorizontal: space.lg },
  card: { flexDirection: 'row', backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, overflow: 'hidden', ...shadow.card },
  media: { width: 84, backgroundColor: color.deep },
  body: { flex: 1, padding: space.md, gap: 2 },
  title: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  lineText: { ...t.small, color: color.mute, fontSize: 11 },
  going: { ...t.small, color: color.mute, fontSize: 11, marginTop: 2 },
  actions: { justifyContent: 'center', alignItems: 'center', gap: space.sm, paddingRight: space.md },
  viewBtn: { borderWidth: 1.5, borderColor: color.signal, borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: 6 },
  viewText: { ...t.small, fontWeight: '800', color: color.signal, fontSize: 12 },
  msgBtn: { width: avatar.s30, height: avatar.s30, borderRadius: avatar.s30 / 2, borderWidth: 1, borderColor: color.haze, alignItems: 'center', justifyContent: 'center' },
});

const cr = StyleSheet.create({
  card: { marginHorizontal: space.lg, backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.lg, gap: space.md, ...shadow.card },
  count: { ...t.bodyStrong, color: color.ink },
  avatars: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm },
  avatarWrap: {},
  inviteBtn: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, borderWidth: 1.5, borderStyle: 'dashed', borderColor: color.signal, alignItems: 'center', justifyContent: 'center' },
  inviteRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  inviteText: { ...t.small, fontWeight: '700', color: color.signal },
  divider: { height: 1, backgroundColor: color.haze },
  suggestLabel: { ...t.small, color: color.mute, fontWeight: '600' },
  suggestRow: { gap: space.sm, alignItems: 'center', paddingVertical: 2, paddingRight: 2 },
  suggestMore: { width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, borderWidth: 1, borderColor: color.haze, alignItems: 'center', justifyContent: 'center' },
});

const cb = StyleSheet.create({
  attentionNote: { ...tripCard.body, paddingHorizontal: SIDE, paddingBottom: 12 },
  strip:       { gap: 10, paddingHorizontal: SIDE },
  itemCard:     { width: 256, minHeight: 236, padding: 20, paddingBottom: 16, borderRadius: corner.card, backgroundColor: brand.soft },
  itemHead:     { flexDirection: 'row', alignItems: 'center', gap: 8 },
  itemTypeText: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary, textTransform: 'capitalize' },
  itemTitle:    { ...voice.card, color: brand.ink, marginTop: 10 },
  itemCity:     tripCard.detail,
  itemReason:   { ...tripCard.body, fontSize: 15, lineHeight: 20, marginTop: 8 },
  itemBtnRow:   { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 16 },
  itemBtn:      tripCard.button,
  itemBtnView:  tripCard.buttonInk,
  itemBtnText:  tripCard.buttonText,
  itemBtnViewText: tripCard.buttonInkText,
});

const ts = StyleSheet.create({
  strip: { gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.xs },
  note: { ...t.small, color: color.mute, paddingHorizontal: space.lg, marginTop: space.sm },
});

const mp = StyleSheet.create({
  card: { marginHorizontal: SIDE, marginTop: 26, padding: 22, borderRadius: corner.card, backgroundColor: brand.ink },
  title: { ...displayText(34), color: brand.paper, marginTop: 26 },
  sub: { ...tripCard.body, color: brand.onInk, marginTop: 8 },
  go: { ...tripCard.button, minHeight: 50, borderRadius: 25, paddingLeft: 20, paddingRight: 14, marginTop: 18 },
  goText: { ...voice.button, color: brand.ink },
});

const sf = StyleSheet.create({
  card: { marginHorizontal: space.lg, backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.lg, gap: space.md, ...shadow.card },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  icon: { width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, backgroundColor: '#E3F1EA', alignItems: 'center', justifyContent: 'center' },
  title: { ...t.bodyStrong, color: color.ink, fontSize: 15 },
  sub: { ...t.small, color: color.mute, marginTop: 1 },
  btns: { flexDirection: 'row', gap: space.sm },
  btn: { flex: 1, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, paddingVertical: space.sm, alignItems: 'center' },
  btnText: { ...t.small, fontWeight: '700', color: color.ink, fontSize: 12 },
  noteRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  note: { ...t.small, color: color.mute, fontSize: 11 },
});

const tp = StyleSheet.create({
  strip: { gap: 10, paddingHorizontal: SIDE },
  tile: { width: 220, gap: 8 },
  media: { width: 220, height: 260, borderRadius: corner.tile, overflow: 'hidden' },
  play: { position: 'absolute', right: 12, bottom: 12, width: avatar.s32, height: avatar.s32, borderRadius: avatar.s32 / 2, backgroundColor: 'rgba(17,17,15,0.6)', alignItems: 'center', justifyContent: 'center' },
  textOnly: { backgroundColor: brand.soft, padding: 20 },
  textOnlyText: { ...voice.card, color: brand.ink },
  caption: { ...tripCard.body, fontSize: 15, lineHeight: 20 },
  addTile: { width: 160, height: 260, padding: 18, borderRadius: corner.tile, backgroundColor: brand.tint, justifyContent: 'space-between' },
  addText: { ...voice.card, color: brand.ink },
  note: { ...tripCard.wrap, marginTop: 0, paddingVertical: 20, paddingHorizontal: 20 },
  noteTitle: { ...voice.card, color: brand.ink },
  noteText: { ...tripCard.body, marginTop: 4 },
  noteButton: { ...tripCard.button, minHeight: 50, borderRadius: 25, paddingHorizontal: 20, marginTop: 16, backgroundColor: brand.ink },
  noteButtonText: { ...voice.button, color: brand.paper },
});

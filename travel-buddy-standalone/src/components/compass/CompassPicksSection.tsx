/**
 * CompassPicksSection — horizontal card strip of Compass picks.
 *
 * Appears inside ForYouTab above community sections. Fetches from the
 * `compass_picks` section of the Compass feed and renders a horizontal
 * ScrollView of cards. Self-hides when empty, Compass is disabled, or
 * the feed call fails. A loading skeleton is shown while fetching.
 *
 * Each card exposes:
 *   • Type label + title
 *   • Reason / explanation text
 *   • Source label + optional trust label
 *   • An action button that does what it says: a place's Save saves it; every
 *     other pick's button names where it opens (View event, View profile, View,
 *     Open Discovery, Open Compass) and opens exactly that
 *   • "Why this?" button → CompassWhySheet
 *   • Overflow menu → CompassFeedbackMenu (not now / hide / report …)
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet, ActivityIndicator, AccessibilityInfo,
} from 'react-native';
import { EventMenuScrollView } from '../../features/eventMenu/EventMenuScrollView.tsx';
import { VisibleRecommendation } from '../discovery/VisibleRecommendation.tsx';
import { compassCardKey, compassDestinationId, compassPlaceRoute, useCompassCards } from '../../hooks/compass/useCompassCards.ts';
import { useMediaSurfaceActivity } from '../../hooks/useMediaSurfaceActivity.ts';
import { CachedImage } from '../CachedImage.tsx';
import { Sparkles, CheckCircle, Navigation, Settings2, MapPin, Calendar, User, Map, Users } from 'lucide-react-native';
import { router } from 'expo-router';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
import { useCompassFeed } from '../../hooks/compass/useCompassFeed.ts';
import { CompassWhySheet } from './CompassWhySheet.tsx';
import { MenuFocusScope } from '../interaction/MenuFocusScope.tsx';
import { CompassFeedbackMenu } from './CompassFeedbackMenu.tsx'; import { fromCompass, isHiddenCard, useHiddenChoices } from '../../services/hiddenChoices.ts';
import { postCompassAnalyticsEvent, reportCompassViewed, reportCompassPlaceSaved, COMPASS_ENGINE_VERSION } from '../../services/compass.ts';
import type { CompassFeedItem } from '../../services/compass.ts';
import { resolveCompassTitle, formatCompassSubtitle, formatCompassContext, resolveCompassCategory, resolveCompassImageUrl } from '../../utils/compassFormat.ts';
import { getPlaceCategoryFallback } from '../../utils/placeCategoryFallback.ts';
import { checkSaved, checkSavedPlaces, saveItem, unsaveItem } from '../../services/collections.ts'; import { codeText, tr, labelled } from '../../i18n/index.ts';

// ── Where a pick opens, and what its button says ──────────────────────────────

/** A buddy pick's id is the buddy's user id (8-4-4-4-12 hex). */
const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Destination {
  path:   string;
  /** Said by a screen reader on the title and the button. */
  hint:   string;
  /** The button's words: they name what pressing it does. */
  action: string;
}

/**
 * Where opening a pick goes. The card, its title and its button all take this
 * one answer, so a button can no longer say Join, Follow or Connect and only
 * open a page. A place pick's button saves instead (PickSaveButton).
 */
function destinationOf(item: CompassFeedItem): Destination {
  const type = item.type ?? '';
  if (type === 'event') {
    // Joining happens on the event, where its capacity, approval, waitlist and
    // eligibility rules are shown and applied; the pick only opens it.
    return { path: `/event/${encodeURIComponent(item.id)}`, hint: tr('compass.opensTheEvent'), action: tr('compass.viewEvent2') };
  }
  if (type === 'hidden_gem') {
    return { path: `/gems/${encodeURIComponent(compassDestinationId(item))}`, hint: tr('compass.opensTheHiddenGem'), action: tr('compass.view') };
  }
  if (type === 'place') return { path: compassPlaceRoute(item), hint: tr('compass.opensPlaceDetails'), action: tr('compass.viewPlace2') };
  if (type === 'traveler' || type === 'user') {
    const handle = (item.data?.username as string | undefined) ?? (item.data?.handle as string | undefined);
    // No handle (a private profile not yet followed) keeps the old route: the
    // id is not turned into a handle the server chose to withhold.
    return handle
      ? { path: `/u/${encodeURIComponent(handle)}`, hint: tr('compass.opensTheirProfile'), action: tr('common.viewProfile') }
      : { path: '/(tabs)/discovery', hint: tr('compass.opensDiscovery'), action: tr('compass.openDiscovery') };
  }
  if (type === 'buddy' && USER_ID.test(item.id)) {
    // A buddy is a public Rent a Buddy listing. Their profile shows it, and
    // booking stays on those screens with their own rules.
    return { path: `/u/${encodeURIComponent(item.id)}`, hint: tr('compass.opensTheirProfile'), action: tr('common.viewProfile') };
  }
  if (type === 'post') return { path: `/post/${encodeURIComponent(item.id)}`, hint: tr('compass.opensThePost'), action: tr('compass.view') };
  return { path: '/(tabs)/ai', hint: tr('compass.opensCompass'), action: tr('compass.openCompass') };
}

function announce(message: string) {
  try { AccessibilityInfo.announceForAccessibility(message); } catch { /* not available */ }
}

// ── Presses across a refresh ──────────────────────────────────────────────────

/**
 * A refresh keeps the cards, so a finger can go down on one response and come up
 * on the next. That press was not made on the pick now shown: it does nothing.
 * An activation without a press-in (a screen reader, a keyboard) acts at once.
 */
function usePressOnPage(page: object) {
  const began = useRef<object | null>(null);
  return (act: () => void) => ({
    onPressIn: () => { began.current = page; },
    // A press can still be reported right after its release.
    onPressOut: () => { setTimeout(() => { began.current = null; }, 0); },
    onPress: () => {
      const from = began.current;
      began.current = null;
      if (!from || from === page) act();
    },
  });
}

// ── A place pick's Save ───────────────────────────────────────────────────────

// Only coalesce mounts within the same page and render. Retain no saved-state
// cache across later mounts, account changes, or a reconciliation after a write.
function placeReader(page: ReturnType<typeof useCompassCards>) {
  const waiting = new Set<string>();
  let pending: Promise<ReadonlySet<string> | null> | undefined;
  return async (id: string) => {
    waiting.add(id);
    pending ??= Promise.resolve().then(async () => {
      const ids = [...waiting];
      waiting.clear();
      pending = undefined;
      if (!page.session?.isCurrent()) return null;
      if (ids.length > 1) return checkSavedPlaces(ids);
      const result = await checkSaved('place', ids[0]);
      return result.ok === false ? null : new Set(result.saved ? ids : []);
    });
    const saved = await pending;
    return page.current() && saved ? saved.has(id) : null;
  };
}

interface SaveProps {
  readPlace: ReturnType<typeof placeReader>;
  page:    ReturnType<typeof useCompassCards>;
  placeId: string;
  title:   string;
  /** Viewer whose saves are shown; a change starts the button over. */
  viewer:  string | null;
  /** A press may act: mounted, current page, visible surface. */
  canAct:  () => boolean;
  /** A reply may still be shown: mounted and current page. */
  live:    () => boolean;
  onTap:   () => void;
  saveCredit: () => (() => void) | undefined;
}

/**
 * Saves the place, as the button says, through the service Discovery's place
 * card uses. Saved shows only after the server acknowledged the save, and a
 * second press removes it. It never opens anything.
 */
function PickSaveButton({ page, placeId, title, viewer, readPlace, canAct, live, onTap, saveCredit }: SaveProps) {
  const pressed = usePressOnPage(page);
  const [saved, setSaved] = useState(false);
  const [pending, setPending] = useState<'save' | 'remove' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const busy = useRef(false);
  const revision = useRef(0);
  const current = useRef({ live, readPlace });
  useLayoutEffect(() => { current.current = { live, readPlace }; }, [live, readPlace]);

  const read = useCallback(async (ticket: number, desired?: boolean) => {
    try {
      const confirmed = await current.current.readPlace(placeId);
      if (ticket !== revision.current || !current.current.live() || confirmed === null) return;
      setSaved(confirmed);
      if (confirmed === desired) {
        setFailure(null);
        announce(confirmed ? tr('compass.saved', { title }) : tr('compass.removedFromSaved', { title }));
      }
    } catch { /* An unreadable answer cannot replace the last known state. */ }
  }, [placeId, title]);

  // A refresh can retain a card, including its in-flight write. A different
  // viewer or place gets a new button instance and cannot inherit this state.
  useEffect(() => {
    if (viewer && !busy.current) void read(++revision.current);
  }, [viewer, readPlace, read]);

  async function press() {
    if (!viewer || busy.current || !canAct()) return;
    busy.current = true;
    const ticket = ++revision.current;
    const adding = !saved;
    const credit = adding ? saveCredit() : undefined;
    setPending(adding ? 'save' : 'remove'); setFailure(null);
    onTap();
    let acknowledged = false;
    try {
      acknowledged = await (adding ? saveItem('place', placeId) : unsaveItem('place', placeId));
    } catch { acknowledged = false; }
    if (ticket !== revision.current || !current.current.live()) return;
    busy.current = false;
    setPending(null);
    if (acknowledged) {
      setSaved(adding);
      credit?.();
      announce(adding ? tr('compass.saved', { title }) : tr('compass.removedFromSaved', { title }));
      return;
    }
    const message = adding ? tr('common.couldNotSaveTryAgain') : tr('compass.couldNotRemoveTryAgain');
    setFailure(message);
    announce(labelled(title, message));
    // A lost reply may still have been applied: ask again rather than guess.
    void read(ticket, adding);
  }

  const words = pending === 'save' ? tr('common.saving') : pending === 'remove' ? tr('common.removing') : saved ? tr('compass.saved2') : tr('common.save');
  return (
    <>
      <Pressable
        style={[s.actionBtn, saved && !pending ? s.actionBtnSaved : null]}
        {...pressed(() => { void press(); })}
        accessibilityRole="button"
        accessibilityLabel={saved ? tr('compass.saved', { title }) : tr('compass.saveTitle', { title })}
        accessibilityHint={saved ? tr('compass.removesFromSavedPlaces') : tr('compass.addsSavedPlaces')}
        accessibilityState={{ selected: saved, busy: pending !== null }}
      >
        <Text style={[s.actionText, saved && !pending ? s.actionTextSaved : null]}>{words}</Text>
      </Pressable>
      {failure ? <Text style={s.saveFailure} numberOfLines={2}>{failure}</Text> : null}
    </>
  );
}

// ── Skeleton placeholder card ─────────────────────────────────────────────────

function CardSkeleton() {
  return (
    <View style={[s.card, s.skeletonCard]}>
      <View style={[s.skeletonBar, { width: '100%', height: 90, borderRadius: radius.sm, marginBottom: space.xs }]} />
      <View style={[s.skeletonBar, { width: 54, height: 9, marginBottom: 6 }]} />
      <View style={[s.skeletonBar, { width: 110, height: 12, marginBottom: space.sm }]} />
      <View style={[s.skeletonBar, { width: 90, height: 9, marginBottom: space.sm }]} />
      <View style={[s.skeletonBar, { width: 70, height: 28, borderRadius: radius.md }]} />
    </View>
  );
}

// ── Generic hero fallback (non-place types, no image or broken image) ─────────

const GENERIC_FALLBACK_ICONS: Record<string, React.ComponentType<{ size: number; color: string }>> = {
  event:    Calendar,
  traveler: User,
  user:     User,
  trip:     Map,
  buddy:    Users,
};

interface GenericFallbackProps { type: string; itemId: string }

function GenericHeroFallback({ type, itemId }: GenericFallbackProps) {
  const Icon = GENERIC_FALLBACK_ICONS[type] ?? Sparkles;
  return (
    <View
      style={[s.emojiHeader, s.genericFallback]}
      testID={`compass-pick-generic-fallback-${itemId}`}
    >
      <Icon size={28} color={color.mute} />
    </View>
  );
}

function resolveCompassFallbackCategory(item: CompassFeedItem): string {
  const cat  = (item.category ?? '').trim();
  if (cat) return cat;
  const type = item.type ?? '';
  if (type === 'event')                                        return 'events';
  if (type === 'traveler' || type === 'user' || type === 'buddy') return 'for_you';
  if (type === 'hidden_gem')                                   return 'places';
  if (type === 'trip')                                         return 'outdoors';
  return 'places';
}

// ── Individual compass pick card ──────────────────────────────────────────────

interface CardProps {
  readPlace: ReturnType<typeof placeReader>;
  page:        ReturnType<typeof useCompassCards>;
  item:        CompassFeedItem;
  sectionName: string;
  onWhyPress:  (opener: RefObject<View | null>) => void;
  onDismiss:   () => void;
  onRestore:   (message: string) => void;
  onAccepted:  () => void;
  /** Why the last choice on this card was refused. */
  failure?:    string;
}

function CompassPickCard({ page, readPlace, item, sectionName, onWhyPress, onDismiss, onRestore, onAccepted, failure }: CardProps) {
  const reason = useRef<View>(null);
  const bodyPress = usePressOnPage(page), whyPress = usePressOnPage(page), actionPress = usePressOnPage(page);
  const { isCurrent } = useMediaSurfaceActivity(() => {});
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const canAct = () => mounted.current && page.current() && isCurrent();
  const source     = (item.data?.source as string) ?? null;
  const trustLabel = (item.data?.trustLabel as string) ?? null;
  const title      = resolveCompassTitle(item);
  const subtitle   = formatCompassSubtitle(item);
  const city       = (item.data?.city as string) ?? null;

  // Place-specific enrichment
  const isPlace      = (item.type ?? '') === 'place';
  const placeAddress = isPlace
    ? ((item.data?.neighborhood as string | undefined) ?? (item.data?.address as string | undefined) ?? null)
    : null;
  const imageUrl = resolveCompassImageUrl(item);
  // Category fallback applies to ALL item types — every card gets a header.
  const categoryFallback = getPlaceCategoryFallback(resolveCompassFallbackCategory(item));

  // Track hero image load errors so we can fall back to the emoji/color strip
  const [failedImage, setFailedImage] = useState<string | null>(null);

  const destination = destinationOf(item);
  const live = () => mounted.current && page.current();

  function navigateToItem() {
    if (!canAct()) return;
    // Fire-and-forget "viewed" outcome — the user actually opened the card.
    if (item.recommendationToken && page.session) {
      reportCompassViewed(item.recommendationToken, item.id, page.session);
    }
    router.push(destination.path as any);
  }

  function recordTap() {
    postCompassAnalyticsEvent({
      event_name:             'compass_card_tapped',
      compass_engine_version: COMPASS_ENGINE_VERSION,
      item_id:                item.id,
      item_type:              item.type ?? 'place',
      section_name:           sectionName,
      city:                   city ?? undefined,
    }, page.session);
  }

  function handleActionTap() {
    if (!canAct()) return;
    recordTap();
    navigateToItem();
  }

  return (
    // The card keeps its whole-card touch target, but is not one accessibility
    // stop: the title opens the pick, and More options, Why and the action
    // button are reached separately.
    <Pressable style={({ pressed }) => [s.card, pressed && { opacity: 0.85 }]} {...bodyPress(navigateToItem)} accessible={false}>
      {/* Hero image when the server provides one; emoji+colour header for all items */}
      {imageUrl && imageUrl !== failedImage ? (
        <CachedImage
          source={{ uri: imageUrl }}
          style={s.heroImage}
          resizeMode="cover"
          accessibilityLabel={title}
          testID={`compass-pick-image-${encodeURIComponent(item.id)}`}
          onError={() => setFailedImage(imageUrl)}
        />
      ) : isPlace ? (
        // Place items always fall back to the emoji/colour header.
        <View
          style={[s.emojiHeader, { backgroundColor: categoryFallback.color + '22' }]}
          testID={`compass-pick-emoji-${encodeURIComponent(item.id)}`}
        >
          <Text style={s.emojiText}>{categoryFallback.emoji}</Text>
        </View>
      ) : (
        // Non-place items (event, traveler, trip, buddy): show a type-keyed
        // icon on a neutral tinted background — never a blank gap.
        <GenericHeroFallback type={item.type ?? ''} itemId={item.id} />
      )}

      {/* Row 1: type chip + overflow menu */}
      <View style={s.typeRow}>
        <View style={s.typeChip}>
          <Text style={s.typeText}>{resolveCompassCategory(item) || (item.type ? codeText(item.type) : tr('compass.pick'))}</Text>
        </View>
        <View style={{ flex: 1 }} />
        <CompassFeedbackMenu
          recommendationId={item.recommendationToken ?? item.id}
          focusKey={compassCardKey(item, page.session)}
          servedItemId={item.id}
          itemId={compassDestinationId(item)}
          session={page.session}
          canAct={canAct}
          itemType={item.type ?? 'place'}
          category={item.category ?? undefined} hideable={fromCompass(item)}
          city={city ?? undefined}
          sectionName={sectionName}
          onWhyPress={(opener) => { if (canAct()) onWhyPress(opener); }}
          onDismiss={onDismiss}
          onRestore={onRestore}
          onAccepted={onAccepted}
        />
      </View>
      {failure ? <Text style={s.notice}>{failure}</Text> : null}

      {/* Title */}
      <Text
        style={s.cardTitle}
        numberOfLines={2}
        accessible
        accessibilityRole="button"
        accessibilityHint={destination.hint}
        accessibilityActions={[{ name: 'activate' }]}
        onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === 'activate') navigateToItem(); }}
      >{title}</Text>

      {/* Real metadata line (date/time + status + city + category) */}
      {subtitle ? (
        <View style={s.cityRow}>
          <Navigation size={9} color={color.faint} />
          <Text style={s.cityText} numberOfLines={1}>{subtitle}</Text>
        </View>
      ) : null}

      {/* Address / neighborhood for place picks */}
      {placeAddress ? (
        <View style={s.cityRow}>
          <MapPin size={9} color={color.faint} />
          <Text style={s.cityText} numberOfLines={1} testID="compass-pick-address">{placeAddress}</Text>
        </View>
      ) : null}

      {/* Reason / context */}
      <Pressable
        ref={reason}
        style={s.reasonPill}
        {...whyPress(() => { if (canAct()) onWhyPress(reason); })}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel={tr('compass.whyAmISeeing2', { title, compassContext: formatCompassContext(item) })}
      >
        <Sparkles size={9} color={color.signal} />
        <Text style={s.reasonText} numberOfLines={2}>{formatCompassContext(item)}</Text>
      </Pressable>

      {/* Source + trust */}
      {(source || trustLabel) ? (
        <View style={s.metaRow}>
          {source ? <Text style={s.sourceText} numberOfLines={1}>{source}</Text> : null}
          {trustLabel ? (
            <View style={s.trustPill}>
              <CheckCircle size={9} color={color.success} />
              <Text style={s.trustText}>{trustLabel}</Text>
            </View>
          ) : null}
        </View>
      ) : null}

      {/* Action button: a place's saves it; any other opens what it names. */}
      {isPlace ? (
        <PickSaveButton
          page={page}
          placeId={compassDestinationId(item)}
          title={title}
          key={compassCardKey(item, page.session)}
          viewer={page.session?.sessionId ?? null}
          readPlace={readPlace}
          canAct={canAct}
          live={live}
          onTap={recordTap}
          saveCredit={() => {
            const token = item.recommendationToken, session = page.session;
            if (token && session && page.seen.has(item.id)) {
              return () => reportCompassPlaceSaved(token, item.id, session);
            }
            return undefined;
          }}
        />
      ) : (
        <Pressable
          style={s.actionBtn}
          {...actionPress(handleActionTap)}
          accessibilityRole="button"
          accessibilityLabel={tr('compass.actionOn', { action: destination.action, title })}
          accessibilityHint={destination.hint}
        >
          <Text style={s.actionText}>{destination.action}</Text>
        </Pressable>
      )}
    </Pressable>
  );
}

// ── Section header with optional city display ─────────────────────────────────

interface SectionHeaderProps {
  city: string | null;
  onSwitchCity?: () => void;
  titleRef?: RefObject<Text | null>;
}

function SectionHeader({ city, onSwitchCity, titleRef }: SectionHeaderProps) {
  return (
    <View style={s.header}>
      <Sparkles size={12} color={color.signal} />
      <Text ref={titleRef} style={s.sectionTitle}>{tr('compass.compassPicks')}</Text>
      {city && onSwitchCity ? (
        <Pressable style={s.cityTarget} onPress={onSwitchCity}
          accessibilityRole="button" accessibilityLabel={tr('compass.changeCity', { city })}>
          <View style={s.cityPill}>
            <Navigation size={9} color={color.signal} />
            <Text style={s.cityPillText} numberOfLines={1}>{city}</Text>
          </View>
        </Pressable>
      ) : city ? <Text style={s.cityPillText} numberOfLines={1}>{city}</Text> : null}
      <Pressable
        style={s.gearBtn}
        onPress={() => router.push('/compass-preferences' as any)}
        accessibilityRole="button"
        accessibilityLabel={tr('compass.compassSettings2')}
      >
        <Settings2 size={14} color={color.mute} />
      </Pressable>
    </View>
  );
}

// ── Public component ──────────────────────────────────────────────────────────

interface CompassPicksSectionProps {
  city: string | null;
  compassCity?: string | null;
  enabled?: boolean;
  onSwitchCity?: () => void;
}

export function CompassPicksSection({
  city,
  compassCity,
  enabled = true,
  onSwitchCity,
}: CompassPicksSectionProps) {
  const effectiveCity = compassCity ?? city;

  const compass = useCompassFeed({
    section: 'compass_picks',
    city: effectiveCity ?? undefined,
    enabled,
  });

  const page = useCompassCards(compass, enabled);
  const readPlace = useMemo(() => placeReader(page), [page]);
  const chosen = useHiddenChoices(); const [hidden, setHidden] = useState<Set<CompassFeedItem>>(new Set());
  const [failure, setFailure] = useState<{ item: CompassFeedItem; message: string } | null>(null);
  const clearFailure = (item: CompassFeedItem) => setFailure(last => last?.item === item ? null : last);
  const [explaining, setExplaining] = useState<CompassFeedItem | null>(null);
  const whyOpener = useRef<RefObject<View | null> | null>(null);
  const heading = useRef<Text>(null);
  const displayItems = page.items.filter(item => !hidden.has(item) && !isHiddenCard(chosen, fromCompass(item))).slice(0, 8);
  const why = explaining && displayItems.includes(explaining) ? explaining.recommendationToken : undefined;

  function dismiss(item: CompassFeedItem, remove: boolean) {
    if (!page.current()) return;
    setHidden(previous => {
      const next = new Set(page.items.filter(row => previous.has(row)));
      if (remove) next.add(item);
      else next.delete(item);
      return next;
    });
  }

  function confirmed(item: CompassFeedItem) {
    if (!page.session || !page.current() || page.seen.has(item.id)) return;
    page.seen.add(item.id);
    void postCompassAnalyticsEvent({
      event_name: 'compass_card_viewed',
      compass_engine_version: COMPASS_ENGINE_VERSION,
      item_id: item.id,
      item_type: item.type,
      section_name: 'compass_picks',
      city: effectiveCity ?? undefined,
      metadata: { count: 1 },
    }, page.session);
  }

  // Never render if Compass is disabled
  if (!enabled) return null;
  if (!compass.compassEnabled && !compass.loading) return null;

  // Loading skeleton — show while initial load is in progress
  if (compass.loading && !compass.data) {
    return (
      <View style={s.container}>
        <SectionHeader city={effectiveCity} onSwitchCity={onSwitchCity} />
        <ScrollView keyboardShouldPersistTaps="handled"
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={s.row}
        >
          <CardSkeleton />
          <CardSkeleton />
          <CardSkeleton />
        </ScrollView>
      </View>
    );
  }

  // Nothing to show — hide silently (no error state). Once the traveler has hidden the
  // last pick, the heading stays: screen reader focus moves there.
  if (page.items.length === 0) return null;

  return (
    <>
      <View style={s.container}>
        <SectionHeader city={effectiveCity} onSwitchCity={onSwitchCity} titleRef={heading} />
        <EventMenuScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={s.row}
        >
          <MenuFocusScope order={displayItems.map(item => compassCardKey(item, page.session))} fallback={heading}>
          {displayItems.map(item => (
            <VisibleRecommendation key={compassCardKey(item, page.session)} surface="compass"
              item={item.id} token={item.recommendationToken} page={page}
              onConfirmed={() => confirmed(item)}>
              <CompassPickCard
                readPlace={readPlace}
                page={page}
                item={item}
                sectionName="compass_picks"
                onWhyPress={(opener) => { whyOpener.current = opener; setExplaining(item); }}
                failure={failure?.item === item ? failure.message : undefined}
                onAccepted={() => clearFailure(item)}
                onDismiss={() => { clearFailure(item); dismiss(item, true); }}
                onRestore={message => { setFailure({ item, message }); dismiss(item, false); }}
              />
            </VisibleRecommendation>
          ))}
          {displayItems.length === 0 ? <Text style={s.notice}>{tr('compass.noMorePicks')}</Text> : null}
          </MenuFocusScope>
        </EventMenuScrollView>
      </View>
      <CompassWhySheet visible={!!why} session={page.session} recommendationId={why ?? null}
        onClose={() => setExplaining(null)} returnFocusRef={whyOpener.current} />
    </>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  notice: { ...t.small, color: color.ink },
  container: {
    marginTop: space.xl,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    paddingHorizontal: space.lg,
    paddingBottom: space.sm,
  },
  sectionTitle: {
    ...t.stamp,
    color: color.ink,
    fontSize: 12,
    fontWeight: '700' as const,
    letterSpacing: 0.3,
    textTransform: 'uppercase' as const,
    flex: 1,
  },
  cityTarget: {
    minWidth: 44,
    minHeight: 44,
    maxWidth: '50%',
    justifyContent: 'center',
    alignItems: 'center',
  },
  cityPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: color.signal + '12',
    borderRadius: radius.pill,
    paddingHorizontal: space.sm,
    paddingVertical: 3,
  },
  cityPillText: {
    ...t.small,
    flexShrink: 1,
    color: color.signal,
    fontSize: 10,
    fontWeight: '600' as const,
  },
  gearBtn: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    marginStart: space.xs,
  },
  row: {
    paddingHorizontal: space.lg,
    gap: space.sm,
    paddingEnd: space.xl,
  },
  // Hero image — shown when the server sends an imageUrl
  heroImage: {
    width: '100%' as const,
    height: 90,
    borderRadius: radius.sm,
    marginBottom: 2,
  },
  // Full-width emoji+colour header — shown for place cards when no real image
  emojiHeader: {
    width: '100%' as const,
    height: 90,
    borderRadius: radius.sm,
    marginBottom: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Generic icon fallback — shown for non-place cards (event/traveler/trip/buddy)
  // when imageUrl is absent or fires onError; neutral tint keeps the card tidy.
  genericFallback: {
    backgroundColor: color.haze,
  },
  emojiText: {
    fontSize: 34,
  },
  // Card
  card: {
    width: 168,
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.haze,
    padding: space.md,
    gap: space.xs,
  },
  skeletonCard: {
    opacity: 0.55,
  },
  skeletonBar: {
    backgroundColor: color.haze,
    borderRadius: 4,
  },
  typeRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  typeChip: {
    backgroundColor: color.signal + '15',
    borderRadius: radius.pill,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  typeText: {
    ...t.small,
    color: color.signal,
    fontSize: 9,
    fontWeight: '700' as const,
    textTransform: 'uppercase' as const,
    letterSpacing: 0.4,
  },
  cardTitle: {
    ...t.bodyStrong,
    color: color.ink,
    fontSize: 13,
    lineHeight: 17,
  },
  cityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  cityText: {
    ...t.small,
    color: color.faint,
    fontSize: 10, flexShrink: 1,
  },
  reasonPill: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 3,
    backgroundColor: color.signal + '08',
    borderRadius: radius.sm,
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  reasonText: {
    ...t.small,
    color: color.signal,
    fontSize: 10,
    fontStyle: 'italic',
    lineHeight: 13,
    flex: 1,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: space.xs,
  },
  sourceText: {
    ...t.small,
    color: color.mute,
    fontSize: 10,
    flex: 1,
  },
  trustPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: color.success + '15',
    borderRadius: radius.pill,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  trustText: {
    ...t.small,
    color: color.success,
    fontSize: 9,
    fontWeight: '600' as const,
  },
  actionBtn: {
    marginTop: 2,
    backgroundColor: color.ink,
    borderRadius: radius.sm,
    paddingVertical: 7,
    alignItems: 'center',
  },
  actionText: {
    ...t.small,
    color: color.onInk,
    fontWeight: '700' as const,
    fontSize: 11,
  },
  actionBtnSaved: {
    backgroundColor: color.paperRaised,
    borderWidth: 1,
    borderColor: color.ink,
  },
  actionTextSaved: {
    color: color.ink,
  },
  saveFailure: {
    ...t.small,
    // ink, not signalStrong: a new-token use must be a pair the shared-sheet
    // contrast guard measures (sharedSheetContrast.consumers.test.ts), and ink
    // clears AA on the card; the words already say the save failed.
    color: color.ink,
    fontSize: 10,
  },
});

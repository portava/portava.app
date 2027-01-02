/**
 * CompassPicksSection — horizontal card strip of Compass picks.
 *
 * Appears inside ForYouTab above community sections. Fetches from the
 * `compass_picks` section of the Compass feed and renders a horizontal
 * ScrollView of cards. Self-hides when empty, Compass is disabled, or
 * the feed call fails. A loading skeleton is shown while fetching.
 *
 * Each card exposes:
 *   • A photograph (or the ticket of its kind), its kind and its title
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
  View, Text, ScrollView, Pressable, StyleSheet, AccessibilityInfo,
} from 'react-native';
import { EventMenuScrollView } from '../../features/eventMenu/EventMenuScrollView.tsx';
import { listPartialNotice } from '../../services/discoveryCoverageNotice.ts'; import { VisibleRecommendation } from '../discovery/VisibleRecommendation.tsx'; import { CardsInViewContext, useCardsInView } from '../../hooks/useCardRecheck.ts';
import { compassCardKey, compassDestinationId, compassPlaceRoute, useCompassCards } from '../../hooks/compass/useCompassCards.ts';
import { useMediaSurfaceActivity } from '../../hooks/useMediaSurfaceActivity.ts';
import { CachedImage } from '../CachedImage.tsx';
import { Sparkles, CheckCircle, ChevronDown, Settings2, MapPin, Calendar, User, Map, Users, type LucideIcon } from 'lucide-react-native';
import { router } from 'expo-router';
import { space } from '../../theme/tokens.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { TicketShape } from '../ui/Ticket.tsx';
import { ShimmerBox } from '../ui/ShimmerBox.tsx';
import { kindIcon } from '../discovery/PlaceCard.tsx';
import { useCompassFeed } from '../../hooks/compass/useCompassFeed.ts';
import { CompassWhySheet } from './CompassWhySheet.tsx';
import { MenuFocusScope } from '../interaction/MenuFocusScope.tsx';
import { CompassFeedbackMenu } from './CompassFeedbackMenu.tsx'; import { fromCompass, isHiddenCard, useHiddenChoices } from '../../services/hiddenChoices.ts';
import { postCompassAnalyticsEvent, reportCompassViewed, reportCompassPlaceSaved, COMPASS_ENGINE_VERSION } from '../../services/compass.ts';
import type { CompassFeedItem } from '../../services/compass.ts';
import { resolveCompassTitle, formatCompassSubtitle, formatCompassContext, resolveCompassCategory, resolveCompassImageUrl } from '../../utils/compassFormat.ts';
import { getPlaceCategoryFallback } from '../../utils/placeCategoryFallback.ts';
import { checkSaved, checkSavedPlaces, saveItem, unsaveItem } from '../../services/collections.ts';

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
    return { path: `/event/${encodeURIComponent(item.id)}`, hint: 'Opens the event', action: 'View event' };
  }
  if (type === 'hidden_gem') {
    return { path: `/gems/${encodeURIComponent(compassDestinationId(item))}`, hint: 'Opens the hidden gem', action: 'View' };
  }
  if (type === 'place') return { path: compassPlaceRoute(item), hint: 'Opens place details', action: 'View place' };
  if (type === 'traveler' || type === 'user') {
    const handle = (item.data?.username as string | undefined) ?? (item.data?.handle as string | undefined);
    // No handle (a private profile not yet followed) keeps the old route: the
    // id is not turned into a handle the server chose to withhold.
    return handle
      ? { path: `/u/${encodeURIComponent(handle)}`, hint: 'Opens their profile', action: 'View profile' }
      : { path: '/(tabs)/discovery', hint: 'Opens Discovery', action: 'Open Discovery' };
  }
  if (type === 'buddy' && USER_ID.test(item.id)) {
    // A buddy is a public Rent a Buddy listing. Their profile shows it, and
    // booking stays on those screens with their own rules.
    return { path: `/u/${encodeURIComponent(item.id)}`, hint: 'Opens their profile', action: 'View profile' };
  }
  if (type === 'post') return { path: `/post/${encodeURIComponent(item.id)}`, hint: 'Opens the post', action: 'View' };
  return { path: '/(tabs)/ai', hint: 'Opens Compass', action: 'Open Compass' };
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
        announce(confirmed ? `Saved ${title}` : `Removed ${title} from saved`);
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
      announce(adding ? `Saved ${title}` : `Removed ${title} from saved`);
      return;
    }
    const message = adding ? 'Could not save. Try again.' : 'Could not remove. Try again.';
    setFailure(message);
    announce(`${title}: ${message}`);
    // A lost reply may still have been applied: ask again rather than guess.
    void read(ticket, adding);
  }

  const words = pending === 'save' ? 'Saving…' : pending === 'remove' ? 'Removing…' : saved ? 'Saved' : 'Save';
  return (
    <>
      <Pressable
        style={({ pressed: down }) => [s.actionBtn, saved && !pending ? s.actionBtnSaved : null, down && s.pressed]}
        {...pressed(() => { void press(); })}
        accessibilityRole="button"
        accessibilityLabel={`${saved ? 'Saved' : 'Save'} ${title}`}
        accessibilityHint={saved ? 'Removes it from your saved places' : 'Adds it to your saved places'}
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
    <View style={s.card}>
      <ShimmerBox width={CARD_WIDTH} height={PHOTO_HEIGHT} borderRadius={corner.tile} />
      <ShimmerBox width={190} height={24} borderRadius={8} />
      <ShimmerBox width={140} height={18} borderRadius={8} />
      <ShimmerBox width={CARD_WIDTH} height={48} borderRadius={24} />
    </View>
  );
}

// ── Generic hero fallback (non-place types, no image or broken image) ─────────

const GENERIC_FALLBACK_ICONS: Record<string, LucideIcon> = {
  event:    Calendar,
  traveler: User,
  user:     User,
  trip:     Map,
  buddy:    Users,
};

/** A pick without a photograph: its kind on the ticket of the logo. */
function KindFace({ Icon, testID }: { Icon: LucideIcon; testID: string }) {
  return (
    <View style={[s.heroImage, s.face]} testID={testID}>
      <TicketShape width={104} height={70} fill={brand.orange} tilted />
      <View style={s.faceIcon}><Icon size={32} strokeWidth={2.1} color={brand.ink} /></View>
    </View>
  );
}

interface GenericFallbackProps { type: string; itemId: string }

function GenericHeroFallback({ type, itemId }: GenericFallbackProps) {
  const Icon = GENERIC_FALLBACK_ICONS[type] ?? Sparkles;
  return <KindFace Icon={Icon} testID={`compass-pick-generic-fallback-${itemId}`} />;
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
  // Category fallback applies to ALL item types: every card gets a header.
  const categoryFallback = getPlaceCategoryFallback(resolveCompassFallbackCategory(item));

  // Track hero image load errors so we can fall back to the ticket of the kind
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
    <Pressable style={({ pressed }) => [s.card, pressed && s.pressed]} {...bodyPress(navigateToItem)} accessible={false}>
      {/* Hero image when the server provides one; the ticket of its kind otherwise */}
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
        // A place says its category.
        <KindFace Icon={kindIcon(categoryFallback.label)} testID={`compass-pick-emoji-${encodeURIComponent(item.id)}`} />
      ) : (
        // Non-place items (event, traveler, trip, buddy): show a type-keyed
        // icon on the same ticket, never a blank gap.
        <GenericHeroFallback type={item.type ?? ''} itemId={item.id} />
      )}

      {/* Row 1: its kind + overflow menu */}
      <View style={s.typeRow}>
        <Text style={s.typeText} numberOfLines={1}>{resolveCompassCategory(item) || (item.type ?? 'pick')}</Text>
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
          <Text style={s.cityText} numberOfLines={2}>{subtitle}</Text>
        </View>
      ) : null}

      {/* Address / neighborhood for place picks */}
      {placeAddress ? (
        <View style={s.cityRow}>
          <MapPin size={16} strokeWidth={2.2} color={brand.secondary} />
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
        accessibilityLabel={`Why am I seeing ${title}? ${formatCompassContext(item)}`}
      >
        <Sparkles size={16} strokeWidth={2.2} color={brand.ink} />
        <Text style={s.reasonText} numberOfLines={3}>{formatCompassContext(item)}</Text>
      </Pressable>

      {/* Source + trust */}
      {(source || trustLabel) ? (
        <View style={s.metaRow}>
          {source ? <Text style={s.sourceText} numberOfLines={1}>{source}</Text> : null}
          {trustLabel ? (
            <View style={s.trustPill}>
              <CheckCircle size={16} strokeWidth={2.2} color={brand.ink} />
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
          style={({ pressed }) => [s.actionBtn, pressed && s.pressed]}
          {...actionPress(handleActionTap)}
          accessibilityRole="button"
          accessibilityLabel={`${destination.action} ${title}`}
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
      <Text ref={titleRef} accessibilityRole="header" style={s.sectionTitle}>Compass Picks</Text>
      {/* One part, so that the settings never stand on a line of their own. */}
      <View style={s.tools}>
      {city && onSwitchCity ? (
        <Pressable style={s.cityTarget} onPress={onSwitchCity}
          accessibilityRole="button" accessibilityLabel={`Change city, ${city}`}>
          <View style={s.cityPill}>
            <Text style={s.cityPillText} numberOfLines={1}>{city}</Text>
            <ChevronDown size={16} strokeWidth={2.4} color={brand.ink} />
          </View>
        </Pressable>
      ) : city ? <Text style={[s.cityPillText, s.cityAlone]} numberOfLines={1}>{city}</Text> : null}
      <Pressable
        style={s.gearBtn}
        onPress={() => router.push('/compass-preferences' as any)}
        accessibilityRole="button"
        accessibilityLabel="Compass settings"
      >
        <Settings2 size={22} strokeWidth={2.2} color={brand.ink} />
      </Pressable>
      </View>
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
  const cards = useCardsInView();
  const compass = useCompassFeed({
    section: 'compass_picks',
    city: effectiveCity ?? undefined,
    enabled, cards,
  });

  const page = useCompassCards(compass, enabled);
  const readPlace = useMemo(() => placeReader(page), [page]);
  const chosen = useHiddenChoices(); const [hidden, setHidden] = useState<Set<CompassFeedItem>>(new Set());
  const [failure, setFailure] = useState<{ item: CompassFeedItem; message: string } | null>(null);
  const clearFailure = (item: CompassFeedItem) => setFailure(last => last?.item === item ? null : last);
  const [explaining, setExplaining] = useState<CompassFeedItem | null>(null);
  const whyOpener = useRef<RefObject<View | null> | null>(null);
  const heading = useRef<Text>(null);
  const displayItems = page.items.filter(item => !hidden.has(item) && !compass.withdrawn?.has(item.id) && !isHiddenCard(chosen, fromCompass(item))).slice(0, 8);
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
        <SectionHeader city={effectiveCity} onSwitchCity={onSwitchCity} titleRef={heading} />{compass.data?.unreadSources?.length ? <Text style={[s.notice, s.partial]} testID="compass-picks-partial">{listPartialNotice('picks')}</Text> : null}
        <CardsInViewContext.Provider value={cards}><EventMenuScrollView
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
          {displayItems.length === 0 ? <Text style={s.notice}>No more picks</Text> : null}
          </MenuFocusScope>
        </EventMenuScrollView></CardsInViewContext.Provider>
      </View>
      <CompassWhySheet visible={!!why} session={page.session} recommendationId={why ?? null}
        onClose={() => setExplaining(null)} returnFocusRef={whyOpener.current} />
    </>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const CARD_WIDTH = 256, PHOTO_HEIGHT = 200;

const s = StyleSheet.create({
  notice: { ...voice.print, fontWeight: '700', color: brand.ink, fontSize: 15, lineHeight: 21 }, partial: { paddingHorizontal: space.lg, paddingBottom: space.md },
  container: { marginTop: 36 },
  // Wraps at large text sizes instead of pushing the city off the page.
  header: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: space.sm, paddingHorizontal: space.lg, paddingBottom: space.md },
  sectionTitle: { ...voice.section, color: brand.ink, flexGrow: 1 },
  tools: { flexDirection: 'row', alignItems: 'center', gap: space.xs, maxWidth: '100%', flexShrink: 1 },
  cityTarget: { minWidth: 44, minHeight: 44, flexShrink: 1, justifyContent: 'center', alignItems: 'center' },
  cityPill: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: brand.soft, borderRadius: 22, paddingHorizontal: 14 },
  cityPillText: { ...voice.button, fontSize: 15, lineHeight: 20, flexShrink: 1, color: brand.ink },
  cityAlone: { color: brand.secondary },
  gearBtn: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  row: { paddingLeft: space.lg, paddingRight: space.xl, gap: space.lg },

  card: { width: CARD_WIDTH, gap: space.sm },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  heroImage: { width: '100%', height: PHOTO_HEIGHT, borderRadius: corner.tile },
  // Without a photograph, shown for every kind when imageUrl is absent or fires onError.
  face: { backgroundColor: brand.ink, alignItems: 'center', justifyContent: 'center' },
  faceIcon: { position: 'absolute' },

  typeRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: -space.sm },
  typeText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, color: brand.secondary, textTransform: 'capitalize', flexShrink: 1 },
  cardTitle: { ...voice.card, color: brand.ink },
  cityRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  cityText: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary, flexShrink: 1 },
  reasonPill: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.xs },
  reasonText: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: brand.ink, flex: 1 },
  metaRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.sm },
  sourceText: { fontSize: 15, lineHeight: 21, color: brand.secondary, flexShrink: 1 },
  trustPill: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  trustText: { fontSize: 15, lineHeight: 21, fontWeight: '700', letterSpacing: -0.2, color: brand.ink, flexShrink: 1 },

  // The buttons of a row of cards stand on one line, whatever the cards above them say.
  actionBtn: { marginTop: 'auto', minHeight: 48, borderRadius: 24, backgroundColor: brand.ink, paddingHorizontal: space.lg, paddingVertical: 12, alignItems: 'center', justifyContent: 'center' },
  actionText: { ...voice.button, color: brand.paper },
  actionBtnSaved: { backgroundColor: brand.soft },
  actionTextSaved: { color: brand.ink },
  // ink, not a red: the words already say the save failed.
  saveFailure: { fontSize: 15, lineHeight: 21, fontWeight: '600', color: brand.ink },
});

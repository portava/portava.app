/**
 * PassportStory: "The story so far". The passport read from top to bottom: what comes next, where the traveler is now,
 * and then back city by city to the day they joined. Its chapters come from `travelStory.ts`; this file draws them.
 *
 * Every thing in it opens what it opens elsewhere on the passport. It is told from what the page has loaded and asks
 * for nothing itself, and it does not report its stamps as viewed: the collection does, and one stamp is one view.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { router } from 'expo-router';
import { ArrowDown, ArrowRight, ArrowUpRight, Camera, Play, Plus, Ticket } from 'lucide-react-native';
import type { PassportPostcard, PassportStamp } from '../../types/models.ts';
import { brand, corner, displayText, displayWidth, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { cityPhotoUri, type SceneName } from '../../lib/visuals/cityPhotos.ts';
import { spokenValue } from '../../lib/spokenValue.ts'; import { moveAccessibilityFocusTo } from '../../platform/input-assistance/components/a11yFocus.ts'; import { webName, webState } from '../../lib/spokenOnWeb.ts'; import { keyboardInStory } from './focusInSight.ts';
import { postcardStill } from '../../lib/media/videoPosterRef.ts';
import { memoryCoverStill } from '../../lib/media/memoryCover.ts';
import { VERIFICATION_META, stampVerification } from '../../features/passport/stampVerificationPresentation.ts';
import { TripPass } from '../trips/TripPass.tsx';
import { PhotoShade } from '../events/PhotoShade.tsx';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { DisplayMediaImage } from '../ui/DisplayMediaImage.tsx';
import { ShimmerBox } from '../ui/ShimmerBox.tsx';
import { TicketTear } from '../ui/Ticket.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { StruckStamp, useStampArt } from './PassportStampCollection.tsx';
import { InkFoot } from './InkFoot.tsx';
import { passCover } from './passCover.ts';
import { RouteLeg } from './RouteLeg.tsx';
import {
  chapterMonths, daysUntil, timeBetween, tripDays,
  type StoryChapter, type StoryMemory, type StoryStamp, type StoryTrip, type TravelStory,
} from './travelStory.ts';

/** The chapters that are drawn at first. A long journey opens a few more at a time. */
const FIRST_CHAPTERS = 4;
const MORE_CHAPTERS = 6;
/** In one chapter: enough to tell it. The rest is one tap away, in the collections. */
const STAMPS = 4, CARDS = 6, MEMORIES = 3;

/**
 * The rest of a chapter, after "2 more memories". That button is gone once it was pressed, and a browser would start at the
 * top of the page with the next Tab, a screen reader wherever it likes. So both go on at the first thing that appeared.
 */
function useTheRest() {
  const [all, setAll] = useState(false), firstNew = useRef<View>(null);
  useEffect(() => {
    if (!all) return;
    if (Platform.OS === 'web') { firstNew.current?.focus(); return; }
    // The new rows have to be on the screen first.
    const timer = setTimeout(() => moveAccessibilityFocusTo(firstNew.current), 350);
    return () => clearTimeout(timer);
  }, [all]);
  return { all, showAll: () => setAll(true), firstNew };
}

/**
 * The same for "Read on" and "Try again", whose button is gone too, or stands behind everything that is new. An answer can
 * be late: whoever has moved on meanwhile is left where they are.
 */
function goOnAt(target: View | Text | null, pressedAt: number): void {
  if (Platform.OS !== 'web') {
    if (Date.now() - pressedAt < 4000) setTimeout(() => moveAccessibilityFocusTo(target), 350);
    return;
  }
  const element = target as unknown as HTMLElement | null, at = document.activeElement;
  if (!element || (at && at !== document.body && at.getAttribute('data-testid') !== 'passport-story-more')) return;
  element.setAttribute('tabindex', '-1');
  element.focus({ preventScroll: true });
}

/** Older stamps were asked for and did not come: nothing is on its way, there are more of them, and the story is still the one it was. */
export const olderDidNotCome = (askedAt: TravelStory | null, story: TravelStory, loadingMore: boolean, hasMore: boolean) => hasMore && !loadingMore && askedAt === story;

export interface PassportStoryProps {
  story: TravelStory;
  now: number;
  /** Null on the owner's own passport. */
  name: string | null;
  loading?: boolean;
  /** One of the reads failed, so a missing chapter is "we could not find out". */
  unreadable?: boolean;
  onRetry?: () => void;
  /** Older stamps are still on the server: the story goes further back than it can show yet. */
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  /** Earlier stamps that this page was not sent. They are in the collection, and the story says so. */
  olderStamps?: number;
  onOpenStamp?: (stamp: StoryStamp) => void;
  onOpenMemory?: (memory: StoryMemory) => void;
  onOpenPostcards?: () => void;
  onOpenTrips?: () => void;
  /** The first steps of a new traveler. Only on their own passport. */
  onAddPostcard?: () => void;
  onPlanTrip?: () => void;
}

const openPost = (card: PassportPostcard) => { if (card.postId) router.push(`/post/${card.postId}` as never); };
const openTrip = (trip: StoryTrip) => router.push(`/trip/${trip.id}` as never);
const cardPlace = (card: PassportPostcard) => [card.locationName ?? card.locationCity, card.locationName ? card.locationCity : card.locationCountry].filter(Boolean).join(', ');

/** The largest size at which the longest word of a name stays whole. */
function nameSize(name: string, width: number, max: number, fontScale: number): number {
  const longest = Math.max(...name.split(/\s+/).map(displayWidth));
  return Math.max(28, Math.floor(Math.min(max, width / (longest * Math.min(fontScale, 1.3)))));
}

// ── The things in a chapter ──────────────────────────────────────────────────

function Stamp({ ref, stamp, size, onOpen, onInk }: { ref?: React.Ref<View>; stamp: StoryStamp; size: number; onOpen?: (stamp: StoryStamp) => void; onInk?: boolean }) {
  const { fontScale } = useWindowDimensions();
  const art = useStampArt(stamp as PassportStamp, !!onOpen);
  const label = `${stamp.label} stamp, ${VERIFICATION_META[stampVerification(stamp as PassportStamp)].label}`;
  const body = (
    <>
      <StruckStamp art={art} size={size} />
      {art.picture || fontScale > 1.3 ? <Text style={[s.stampName, onInk && s.onInk]} numberOfLines={2}>{stamp.label}</Text> : null}
    </>
  );
  // A visitor sees the stamp. It has no page they may open from here.
  return onOpen ? (
    <Pressable ref={ref} accessibilityRole="button" accessibilityLabel={label} onPress={() => onOpen(stamp)}
      style={({ pressed }) => [{ width: size, marginRight: -10 }, pressed && s.pressed]}>{body}</Pressable>
  ) : <View accessible accessibilityRole="image" accessibilityLabel={label} style={{ width: size, marginRight: -10 }}>{body}</View>;
}

function Stamps({ stamps, size, onOpen, onInk }: { stamps: StoryStamp[]; size: number; onOpen?: (stamp: StoryStamp) => void; onInk?: boolean }) {
  const { all, showAll, firstNew } = useTheRest(), shown = all ? stamps : stamps.slice(0, STAMPS), rest = stamps.length - shown.length;
  return (
    <View style={s.stamps}>
      {shown.map((stamp, i) => <Stamp key={stamp.id} ref={i === STAMPS ? firstNew : undefined} stamp={stamp} size={size} onOpen={onOpen} onInk={onInk} />)}
      {rest > 0 ? (
        onOpen ? (
          <Pressable accessibilityRole="button" accessibilityLabel={`${rest} more stamp${rest === 1 ? '' : 's'}`} onPress={showAll}
            style={({ pressed }) => [s.moreStamps, pressed && s.pressed]}>
            <Text style={s.moreStampsText} maxFontSizeMultiplier={1.3}>+{rest}</Text>
          </Pressable>
        ) : <View style={s.moreStamps}><Text style={s.moreStampsText} maxFontSizeMultiplier={1.3}>+{rest}</Text></View>
      ) : null}
    </View>
  );
}

/** The trip that a chapter belongs to: the stub of its boarding pass. */
function TripStub({ trip, onInk }: { trip: StoryTrip; onInk?: boolean }) {
  const days = tripDays(trip);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`Trip: ${trip.title}`} accessibilityValue={spokenValue(days)} {...webName(`Trip: ${trip.title}`, days)} onPress={() => openTrip(trip)}
      style={({ pressed }) => [s.trip, onInk && s.tripOnInk, pressed && s.pressed]}>
      <View style={s.tripMark}><Ticket size={24} strokeWidth={2.2} color={brand.orange} /></View>
      <View style={s.tripText}>
        <Text style={s.tripTitle}>{trip.title}</Text>
        {days ? <Text style={s.tripDays}>{days}</Text> : null}
      </View>
      <TicketTear vertical ground={onInk ? brand.ink : brand.paper} line="#77777F" size={18} />
      <View style={s.tripGo}><ArrowUpRight size={22} strokeWidth={2.3} color={brand.paper} /></View>
    </Pressable>
  );
}

function Memory({ ref, memory, onOpen, onInk }: { ref?: React.Ref<View>; memory: StoryMemory; onOpen?: (memory: StoryMemory) => void; onInk?: boolean }) {
  const still = memoryCoverStill(memory.photoUrl, memory.mediaType);
  const title = memory.title?.trim() || 'Memory';
  return (
    <Pressable ref={ref} accessibilityRole="button" accessibilityLabel={`Memory: ${title}`} accessibilityValue={spokenValue(memory.description?.trim())} {...webName(`Memory: ${title}`, memory.description?.trim())} onPress={() => onOpen?.(memory)}
      style={({ pressed }) => [s.memory, pressed && s.pressed]}>
      <View style={s.memoryPhoto}>
        {still.uri ? (
          <DisplayMediaImage uri={still.uri} width={84} height={104} style={StyleSheet.absoluteFill} resizeMode="cover" fallback={<MemoryMark />} />
        ) : <MemoryMark />}
        {still.isVideo ? <PlayMark /> : null}
      </View>
      <View style={s.memoryText}>
        <Text style={[s.memoryTitle, onInk && s.onInk]}>{title}</Text>
        {memory.description?.trim() ? <Text style={[s.memoryWords, onInk && s.quietOnInk]} numberOfLines={3}>{memory.description.trim()}</Text> : null}
      </View>
    </Pressable>
  );
}
const MemoryMark = () => <View style={[StyleSheet.absoluteFill, s.mark]}><Camera size={26} strokeWidth={2} color={brand.orange} /></View>;
const PlayMark = () => <View style={s.play}><Play size={16} strokeWidth={2.4} color={brand.ink} fill={brand.ink} /></View>;

/** The other postcards from the same place, each with its white edge. */
function Cards({ cards, onMore }: { cards: PassportPostcard[]; onMore?: () => void }) {
  const shown = cards.slice(0, CARDS), rest = cards.length - shown.length;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.rail} contentContainerStyle={s.railContent}>
      {shown.map(card => {
        const still = postcardStill(card), words = card.caption?.trim();
        const place = cardPlace(card), called = words ? `Postcard: ${words}` : place ? `Postcard from ${place}` : 'Postcard', facts = [words && place, still.isVideo && 'Video'].filter(Boolean).join(', ');
        return (
          <Pressable key={card.id} accessibilityRole="button" accessibilityLabel={called}
            accessibilityValue={spokenValue(facts)} {...webName(called, facts)}
            onPress={() => openPost(card)} style={({ pressed }) => [s.card, pressed && s.pressed]}>
            <View style={s.cardPhoto}>
              <CityPhoto city={card.locationCity} width={420} height={300} shade="none" style={StyleSheet.absoluteFill} />
              {still.uri ? <DisplayMediaImage uri={still.uri} width={182} height={128} style={StyleSheet.absoluteFill} resizeMode="cover" fallback={null} /> : null}
              {still.isVideo ? <PlayMark /> : null}
            </View>
            <Text style={s.cardWords} numberOfLines={3}>{words || place}</Text>
          </Pressable>
        );
      })}
      {rest > 0 && onMore ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`${rest} more postcard${rest === 1 ? '' : 's'}`} onPress={onMore} style={({ pressed }) => [s.moreCards, pressed && s.pressed]}>
          <Text style={s.moreStampsText} maxFontSizeMultiplier={1.3}>+{rest}</Text>
        </Pressable>
      ) : null}
    </ScrollView>
  );
}

/** Getting there. None of these shows a place, so none stands under the wrong name. */
const ON_THE_WAY: readonly SceneName[] = ['wing', 'trail', 'sunset'];

/** The picture of a chapter: the traveler's own, else the photograph of the city, else one of the way there. */
function Picture({ chapter, at, width, height, shade }: { chapter: StoryChapter; at: number; width: number; height: number; shade: 'foot' | 'hero' | 'none' }) {
  const scenery = cityPhotoUri(chapter.city) ? { city: chapter.city } : { scene: ON_THE_WAY[at % ON_THE_WAY.length] };
  return (
    <>
      <CityPhoto {...scenery} width={Math.min(1200, width * 2)} height={Math.min(1400, height * 2)} shade="none" style={StyleSheet.absoluteFill} />
      {chapter.photo ? (
        <DisplayMediaImage uri={chapter.photo.uri} width={width} height={height} style={StyleSheet.absoluteFill} resizeMode="cover" fallback={null} />
      ) : null}
      {shade !== 'none' ? <PhotoShade shade={shade} /> : null}
      {shade === 'foot' ? <InkFoot /> : null}
      {chapter.photo?.isVideo ? <PlayMark /> : null}
    </>
  );
}

/** Around a picture that is a postcard: it opens the postcard. A photograph of the city opens nothing. */
function PhotoBox({ chapter, style, children }: { chapter: StoryChapter; style: object; children: React.ReactNode }) {
  const card = chapter.photo?.postcard;
  if (!card) return <View style={style}>{children}</View>;
  const words = card.caption?.trim(), called = words ? `Postcard: ${words}` : `Postcard from ${cardPlace(card) || chapter.city}`;
  const facts = [words && cardPlace(card), chapter.photo?.isVideo && 'Video'].filter(Boolean).join(', ');
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={called} accessibilityValue={spokenValue(facts)} {...webName(called, facts)}
      onPress={() => openPost(card)} style={({ pressed }) => [style, pressed && s.pressed]}>
      {children}
    </Pressable>
  );
}

/** What the traveler wrote on the postcard, in their own words. */
function Words({ chapter, style }: { chapter: StoryChapter; style?: object }) {
  const card = chapter.words;
  if (!card) return null;
  const words = <Text style={[s.words, style]}>{`“${card.caption!.trim()}”`}</Text>;
  // The picture above is this postcard and opens it already.
  if (chapter.photo?.postcard?.id === card.id) return words;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`Postcard: ${card.caption!.trim()}`} onPress={() => openPost(card)} style={({ pressed }) => pressed && s.pressed}>
      {words}
    </Pressable>
  );
}

// ── The pages ────────────────────────────────────────────────────────────────

interface PageProps extends Pick<PassportStoryProps, 'onOpenStamp' | 'onOpenMemory' | 'onOpenPostcards' | 'onAddPostcard'> {
  chapter: StoryChapter;
  /** Its place in the story: two chapters in a row never share a scene. */
  at: number; /** Its name, for whoever reads on there. */ titleRef?: React.Ref<Text>;
  width: number;
  owner: boolean;
}

function Rest({ chapter, onOpenMemory, onOpenPostcards, onInk }: PageProps & { onInk?: boolean }) {
  const told = new Set([chapter.words?.id, chapter.photo?.postcard?.id]);
  const cards = chapter.postcards.filter(card => !told.has(card.id));
  const { all, showAll, firstNew } = useTheRest(), memories = all ? chapter.memories : chapter.memories.slice(0, MEMORIES), rest = chapter.memories.length - memories.length;
  return (
    <>
      {cards.length > 0 ? <Cards cards={cards} onMore={onOpenPostcards} /> : null}
      {memories.map((memory, i) => <Memory key={memory.id} ref={i === MEMORIES ? firstNew : undefined} memory={memory} onOpen={onOpenMemory} onInk={onInk} />)}
      {rest > 0 ? (
        <Pressable accessibilityRole="button" onPress={showAll} style={({ pressed }) => [s.moreMemories, onInk && s.moreMemoriesOnInk, pressed && s.pressed]}>
          <Text style={[s.moreMemoriesText, onInk && s.onInk]}>{`${rest} more ${rest === 1 ? 'memory' : 'memories'}`}</Text>
          <ArrowDown size={19} strokeWidth={2.4} color={onInk ? brand.paper : brand.ink} />
        </Pressable>
      ) : null}
      {chapter.trips.map(trip => <TripStub key={trip.id} trip={trip} onInk={onInk} />)}
    </>
  );
}

const where = (chapter: StoryChapter) => [chapter.country !== chapter.city && chapter.country, chapterMonths(chapter.from, chapter.to)].filter(Boolean).join(', ');

/** Where the traveler is now: the photograph from edge to edge, the name of the city as large as it goes. */
function NowPage(props: PageProps) {
  const { chapter, at, titleRef, width, owner, onOpenStamp, onAddPostcard } = props;
  const { fontScale } = useWindowDimensions();
  const wide = width >= 600;
  const height = Math.round(Math.min(560, width * 1.24));
  const empty = chapter.stamps.length + chapter.postcards.length + chapter.memories.length + chapter.trips.length === 0;
  const size = nameSize(chapter.city, width - 48 - (wide ? 32 : 0), 96, fontScale);
  const stamped = chapter.stamps.length > 0;
  return (
    <View>
      <PhotoBox chapter={chapter} style={[s.nowPhoto, { minHeight: height }, wide && s.nowWide, stamped && s.nowStamped]}>
        <Picture chapter={chapter} at={at} width={width} height={height} shade="hero" />
        <View style={s.here}><Text style={s.hereText}>Here now</Text></View>
        <Text ref={titleRef} style={[displayText(size), s.onPhoto]} accessibilityRole="header" maxFontSizeMultiplier={1.3}>{chapter.city}</Text>
        {where(chapter) ? <Text style={s.whereOnPhoto}>{where(chapter)}</Text> : null}
      </PhotoBox>
      <View style={s.body}>
        {stamped ? <View style={s.stampsOver}><Stamps stamps={chapter.stamps} size={118} onOpen={onOpenStamp} /></View> : null}
        <Words chapter={chapter} />
        <Rest {...props} />
        {empty && owner ? (
          <View style={s.start}>
            <Text style={s.startText}>Nothing from {chapter.city} yet. Send a postcard and it becomes part of your story.</Text>
            {onAddPostcard ? <Action label="Send a postcard" onPress={onAddPostcard} /> : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** A chapter with words of the traveler's own: the postcard itself, with its stamp on the corner. */
function PostcardPage(props: PageProps) {
  const { chapter, at, titleRef, width, onOpenStamp } = props;
  const { fontScale } = useWindowDimensions();
  const inner = width - 32;
  const [first, ...others] = chapter.stamps;
  return (
    <View style={s.page}>
      <Title ref={titleRef} chapter={chapter} width={inner} fontScale={fontScale} />
      <View>
        <View style={s.sent}>
          <PhotoBox chapter={chapter} style={[s.sentPhoto, { height: Math.round(Math.min(420, inner * 0.78)) }]}>
            <Picture chapter={chapter} at={at} width={inner} height={inner * 0.78} shade="none" />
          </PhotoBox>
          <View style={s.sentBack}><Words chapter={chapter} /></View>
        </View>
        {first ? <View style={s.sentStamp}><Stamp stamp={first} size={116} onOpen={onOpenStamp} /></View> : null}
      </View>
      {others.length > 0 ? <Stamps stamps={others} size={104} onOpen={onOpenStamp} /> : null}
      <Rest {...props} />
    </View>
  );
}

/** A chapter on ink: the photograph above, the stamps below. */
function InkPage(props: PageProps) {
  const { chapter, at, titleRef, width, onOpenStamp } = props;
  const { fontScale } = useWindowDimensions();
  const inner = width - 32;
  const size = nameSize(chapter.city, inner - 40, 64, fontScale);
  return (
    <View style={[s.page, s.ink]}>
      <PhotoBox chapter={chapter} style={s.inkPhoto}>
        <Picture chapter={chapter} at={at} width={inner} height={300} shade="foot" />
        <Text ref={titleRef} style={[displayText(size), s.onPhoto]} accessibilityRole="header" maxFontSizeMultiplier={1.3}>{chapter.city}</Text>
        {where(chapter) ? <Text style={s.whereOnPhoto}>{where(chapter)}</Text> : null}
      </PhotoBox>
      <View style={s.inkBody}>
        {chapter.stamps.length > 0 ? <View style={s.stampsOver}><Stamps stamps={chapter.stamps} size={132} onOpen={onOpenStamp} onInk /></View> : null}
        <Rest {...props} onInk />
      </View>
    </View>
  );
}

/** A chapter on paper: the name of the city in large type, and the stamp over the edge of the photograph. */
function PaperPage(props: PageProps) {
  const { chapter, at, titleRef, width, onOpenStamp } = props;
  const { fontScale } = useWindowDimensions();
  const inner = width - 32;
  return (
    <View style={s.page}>
      <Title ref={titleRef} chapter={chapter} width={inner} fontScale={fontScale} />
      <View style={chapter.stamps.length > 0 && s.roomForStamp}>
        <PhotoBox chapter={chapter} style={[s.paperPhoto, { height: Math.round(Math.min(360, inner * 0.62)) }]}>
          <Picture chapter={chapter} at={at} width={inner} height={inner * 0.62} shade="none" />
        </PhotoBox>
        {chapter.stamps.length > 0 ? <View style={s.stampsCorner}><Stamps stamps={chapter.stamps} size={128} onOpen={onOpenStamp} /></View> : null}
      </View>
      <Rest {...props} />
    </View>
  );
}

function Title({ ref, chapter, width, fontScale }: { ref?: React.Ref<Text>; chapter: StoryChapter; width: number; fontScale: number }) {
  return (
    <View style={s.title}>
      <Text ref={ref} style={[displayText(nameSize(chapter.city, width, 76, fontScale)), s.titleText]} accessibilityRole="header" maxFontSizeMultiplier={1.3}>{chapter.city}</Text>
      {where(chapter) ? <Text style={s.where}>{where(chapter)}</Text> : null}
    </View>
  );
}

// ── Around the pages ─────────────────────────────────────────────────────────

function Action({ label, onPress, quiet }: { label: string; onPress: () => void; quiet?: boolean }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [s.action, quiet && s.actionQuiet, pressed && s.pressed]}>
      {quiet ? <Plus size={20} strokeWidth={2.5} color={brand.ink} /> : null}
      <Text style={s.actionText}>{label}</Text>
      {quiet ? null : <ArrowRight size={20} strokeWidth={2.5} color={brand.ink} />}
    </Pressable>
  );
}

/** The day for the traveler themselves. Others read the month, as on every other page about a person. */
const joinedWords = (joinedAt: string | null, own: boolean) => {
  const at = joinedAt ? Date.parse(joinedAt) : NaN;
  return Number.isFinite(at) ? new Date(at).toLocaleDateString('en-US', { month: 'long', day: own ? 'numeric' : undefined, year: 'numeric' }) : null;
};

/** The last page: the day it began. */
function Joined({ joinedAt, name }: { joinedAt: string | null; name: string | null }) {
  const day = joinedWords(joinedAt, name === null);
  if (!day) return null;
  return (
    <View style={s.joined} accessible accessibilityLabel={`${day}. ${name ? `${name} joined Rumazi` : 'You joined Rumazi'}`}>
      <View style={s.joinedBody}>
        <Text style={s.joinedTitle}>{name ? `${name} joined Rumazi` : 'You joined Rumazi'}</Text>
      </View>
      <TicketTear ground={brand.paper} line={brand.ink} />
      <View style={s.joinedStub}><Text style={s.joinedDay} maxFontSizeMultiplier={1.4}>{day}</Text></View>
    </View>
  );
}

/** Chapter one, before anything is in it. */
function FirstPage({ story, name, city, width, onAddPostcard, onPlanTrip }: Pick<PassportStoryProps, 'story' | 'name' | 'onAddPostcard' | 'onPlanTrip'> & { city: string | null; width: number }) {
  const { fontScale } = useWindowDimensions();
  const wide = width >= 600, day = joinedWords(story.joinedAt, name === null);
  const lead = name ? 'Nothing to read yet' : 'Page one is yours';
  const size = nameSize(lead, width - 48, 58, fontScale);
  return (
    <CityPhoto {...(city && cityPhotoUri(city) ? { city } : { scene: 'wing' as const })} shade="hero" width={1000} height={1200} style={[s.first, { minHeight: Math.min(600, width * 1.4) }, wide && s.nowWide]}>
      <Text style={[displayText(size), s.onPhoto]} accessibilityRole="header" maxFontSizeMultiplier={1.3}>{lead}</Text>
      <Text style={s.firstWords}>
        {name ? `${name} has not shared a stamp, a postcard or a trip with you.`
          : city ? `Start with ${city}. Send a postcard from where you are, or plan a trip.`
            : 'Plan a trip, or send a postcard from where you are.'}
      </Text>
      {name ? null : (
        <View style={s.firstActions}>
          {onPlanTrip ? <Action label="Plan your first trip" onPress={onPlanTrip} /> : null}
          {onAddPostcard ? <Action quiet label="Send a postcard" onPress={onAddPostcard} /> : null}
        </View>
      )}
      {day ? <Text style={s.firstDay}>{name ? `On Rumazi since ${day}` : `You joined on ${day}`}</Text> : null}
    </CityPhoto>
  );
}

function nextWords(trip: StoryTrip, now: number): string {
  const days = daysUntil(trip, now);
  if (days === null) return 'Next stop';
  return days === 1 ? 'Next stop, tomorrow' : `Next stop in ${days} days`;
}

export function PassportStory(props: PassportStoryProps) {
  const { story, now, name, loading, unreadable, onRetry, hasMore, loadingMore, onLoadMore, olderStamps = 0, onOpenTrips } = props;
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(windowWidth, 720));
  const [shown, setShown] = useState(FIRST_CHAPTERS);
  const owner = name === null;
  const chapters = story.chapters.slice(0, shown);
  const earlier = story.chapters.length - chapters.length, readsOn = earlier > 0 || !!hasMore;
  // "Read on": from which chapter, and for which story older stamps were asked for.
  const [readOn, setReadOn] = useState<{ from: number; at: number } | null>(null), [askedOlder, setAskedOlder] = useState<TravelStory | null>(null);
  const firstNew = useRef<Text>(null), top = useRef<View>(null), readOnDone = useRef<object | null>(null), last = Math.min(readOn?.from ?? 0, chapters.length - 1);
  useEffect(() => {
    if (!readOn || readOnDone.current === readOn || (chapters.length <= readOn.from && readsOn)) return;
    readOnDone.current = readOn;
    goOnAt(firstNew.current, readOn.at);
  }, [readOn, chapters.length, readsOn]);
  // "Try again": the parts are answered one after the other, and nobody says when all of them are.
  const [again, setAgain] = useState<TravelStory | null>(null), triedAt = useRef<number | null>(null), trying = !!unreadable && again !== null;
  useEffect(() => {
    if (!again) return;
    const timer = setTimeout(() => setAgain(null), !unreadable ? 0 : story === again ? 10000 : 4000);
    return () => clearTimeout(timer);
  }, [again, story, unreadable]);
  useEffect(() => {
    if (unreadable || triedAt.current === null) return;
    goOnAt(top.current, triedAt.current);
    triedAt.current = null;
  }, [unreadable]);
  const olderFailed = earlier === 0 && olderDidNotCome(askedOlder, story, !!loadingMore, !!hasMore);
  const further = loadingMore ? 'Looking further back' : olderFailed ? 'Try again' : 'Read on';
  const fromBefore = olderFailed ? 'Older stamps did not load.' : earlier > 0 ? `${earlier} earlier ${earlier === 1 ? 'chapter' : 'chapters'}, back to ${story.chapters[story.chapters.length - 1].city}` : 'There is more from before';
  const heading = Math.round(Math.min(62, (width - 40) / 5.1) / Math.max(1, Math.min(fontScale, 1.35)));

  return (
    <View style={s.root} testID="passport-story" {...keyboardInStory} onLayout={({ nativeEvent }) => { if (nativeEvent.layout.width > 0) setWidth(Math.round(nativeEvent.layout.width)); }}>
      <View ref={top} collapsable={false}><TiltHeading lead="The story" accent="so far" size={heading} accentColor={brand.strong} style={s.heading} /></View>

      {unreadable ? (
        <View style={s.unreadable} testID="passport-story-unreadable">
          <Text style={s.unreadableText}>Part of {owner ? 'your' : 'the'} story did not load.</Text>
          {onRetry ? (
            <Pressable accessibilityRole="button" accessibilityLabel={trying ? 'Trying again, load the story' : 'Try again, load the story'} accessibilityState={{ busy: trying }} {...webState({ busy: trying })} onPress={() => { setAgain(story); triedAt.current = Date.now(); onRetry(); }} style={({ pressed }) => [s.retry, pressed && s.pressed]}>
              <Text style={s.retryText}>{trying ? 'Trying again' : 'Try again'}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {loading ? (
        <View accessible accessibilityLabel="Loading the story" accessibilityState={{ busy: true }} testID="passport-story-loading">
          <ShimmerBox height={Math.min(560, width * 1.24)} borderRadius={0} />
        </View>
      ) : story.blank ? (
        // "We could not find out" is never drawn as "there is nothing".
        unreadable ? null : <FirstPage story={story} name={name} city={story.chapters[0]?.city ?? null} width={width} onAddPostcard={props.onAddPostcard} onPlanTrip={props.onPlanTrip} />
      ) : (
        <>
          {story.next ? (
            <View style={s.next}>
              <View style={s.nextHead}>
                <Text style={s.nextTitle} accessibilityRole="header">{nextWords(story.next, now)}</Text>
                {story.laterTrips > 0 && onOpenTrips ? (
                  <Pressable accessibilityRole="button" onPress={onOpenTrips} hitSlop={8} style={({ pressed }) => [s.later, pressed && s.pressed]}>
                    <Text style={s.laterText}>{`${story.laterTrips} more planned`}</Text>
                  </Pressable>
                ) : null}
              </View>
              <TripPass id={story.next.id} title={story.next.title} destinationCity={story.next.destinationCity} destinationCountry={story.next.destinationCountry}
                startDate={story.next.startDate} endDate={story.next.endDate} timezone={story.next.timezone}
                coverUrl={passCover(story.next)} onPress={() => openTrip(story.next!)} />
            </View>
          ) : null}

          {chapters.map((chapter, i) => {
            const above = chapters[i - 1];
            const page = { chapter, at: i, titleRef: readOn && i === last ? firstNew : undefined, width, owner, onOpenStamp: props.onOpenStamp, onOpenMemory: props.onOpenMemory, onOpenPostcards: props.onOpenPostcards, onAddPostcard: props.onAddPostcard };
            // Without words of their own, chapters take turns between ink and paper.
            const plain = chapters.slice(0, i).filter(c => !c.now && !c.words).length;
            return (
              <View key={chapter.key} testID={`passport-story-chapter-${i}`}>
                {above ? <RouteLeg from={above.city} to={chapter.city} mirrored={i % 2 === 0} words={timeBetween(above, chapter)} />
                  : story.next ? <RouteLeg ahead from={story.next.destinationCity} to={chapter.city} mirrored /> : null}
                {chapter.now ? <NowPage {...page} /> : chapter.words ? <PostcardPage {...page} /> : plain % 2 === 0 ? <InkPage {...page} /> : <PaperPage {...page} />}
              </View>
            );
          })}

          {readsOn ? (
            <Pressable accessibilityRole="button" accessibilityLabel={further} accessibilityValue={spokenValue(fromBefore)} accessibilityState={{ busy: !!loadingMore }} {...webName(further, fromBefore)} {...webState({ busy: !!loadingMore })} testID="passport-story-more"
              onPress={() => { setReadOn({ from: chapters.length, at: Date.now() }); setShown(count => count + MORE_CHAPTERS); if (hasMore) { setAskedOlder(story); onLoadMore?.(); } }}
              style={({ pressed }) => [s.further, pressed && s.pressed]}>
              <Text style={s.furtherTitle}>{further}</Text>
              <Text style={s.furtherWords}>{fromBefore}</Text>
              <View style={s.furtherGo}><ArrowDown size={22} strokeWidth={2.4} color={brand.ink} /></View>
            </Pressable>
          ) : (
            <>
              {owner && story.unplaced > 0 ? (
                <Text style={s.unplaced}>{story.unplaced === 1 ? '1 thing names no city, so it is not in the story. It is in your collections below.' : `${story.unplaced} things name no city, so they are not in the story. They are in your collections below.`}</Text>
              ) : null}
              {olderStamps > 0 ? (
                <Text style={s.unplaced}>{olderStamps === 1 ? '1 earlier stamp is in the collection below.' : `${olderStamps} earlier stamps are in the collection below.`}</Text>
              ) : null}
              <Joined joinedAt={story.joinedAt} name={name} />
            </>
          )}
        </>
      )}
    </View>
  );
}

/** A postcard is white on a white page: it lies on it. */
const LIFT = { shadowColor: brand.ink, shadowOpacity: 0.2, shadowRadius: 18, shadowOffset: { width: 0, height: 9 }, elevation: 7 } as const;

const s = StyleSheet.create({
  root: { marginTop: 52 },
  heading: { marginHorizontal: 20, marginBottom: 14 },
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },
  onInk: { color: brand.paper },
  quietOnInk: { color: brand.onInk },

  // What comes next
  next: { marginHorizontal: 16, gap: 14 },
  nextHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12, rowGap: 4, marginHorizontal: 4 },
  nextTitle: { ...voice.section, color: brand.ink, flexShrink: 1 },
  later: { minHeight: 44, justifyContent: 'center' },
  laterText: { ...voice.button, color: brand.ink, textDecorationLine: 'underline' },

  // Here now
  nowPhoto: { overflow: 'hidden', justifyContent: 'flex-end', backgroundColor: brand.ink, paddingHorizontal: 20, paddingTop: 84, paddingBottom: 24 },
  nowWide: { marginHorizontal: 16, borderRadius: corner.card },
  nowStamped: { paddingBottom: 84 },
  here: { position: 'absolute', top: 20, left: 20, borderRadius: 20, paddingHorizontal: 16, paddingVertical: 9, backgroundColor: brand.orange },
  hereText: { ...voice.button, color: brand.ink },
  onPhoto: { color: brand.paper },
  whereOnPhoto: { fontSize: 17, lineHeight: 23, fontWeight: '600', letterSpacing: -0.3, color: brand.paper, marginTop: 2 },
  body: { paddingHorizontal: 20, paddingBottom: 18, gap: 20 },
  stampsOver: { marginTop: -66, marginLeft: -8 },

  // A chapter
  page: { marginHorizontal: 16, gap: 18 },
  title: { gap: 2, marginHorizontal: 4 },
  titleText: { color: brand.ink },
  where: { fontSize: 17, lineHeight: 23, fontWeight: '600', letterSpacing: -0.3, color: brand.secondary },
  words: { ...voice.section, fontSize: 25, lineHeight: 31, color: brand.ink },

  // The postcard that was sent
  sent: { backgroundColor: brand.paper, borderRadius: 10, padding: 11, ...LIFT },
  sentPhoto: { overflow: 'hidden', borderRadius: 4, backgroundColor: brand.ink },
  sentBack: { paddingHorizontal: 11, paddingTop: 18, paddingBottom: 16 },
  sentStamp: { position: 'absolute', top: -34, right: 2 },

  ink: { backgroundColor: brand.ink, borderRadius: corner.card, overflow: 'hidden', gap: 0 },
  inkPhoto: { minHeight: 300, justifyContent: 'flex-end', padding: 20, paddingBottom: 80 },
  inkBody: { paddingHorizontal: 20, paddingBottom: 24, gap: 20 },

  paperPhoto: { overflow: 'hidden', borderRadius: corner.card, backgroundColor: brand.ink },
  roomForStamp: { paddingBottom: 34 },
  stampsCorner: { position: 'absolute', bottom: -4, right: 18 },

  // Stamps
  stamps: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', rowGap: 8 },
  stampName: { ...voice.button, fontSize: 14, lineHeight: 17, color: brand.ink, marginTop: 4, marginLeft: 8, marginRight: 12 },
  moreStamps: { minWidth: 72, minHeight: 72, marginTop: 20, marginLeft: 20, paddingHorizontal: 14, borderRadius: corner.tile, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.tint },
  moreStampsText: { ...voice.section, color: brand.ink },
  moreMemories: { alignSelf: 'flex-start', minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 24, paddingHorizontal: 18, paddingVertical: 10, backgroundColor: brand.soft },
  moreMemoriesOnInk: { backgroundColor: brand.inkLine },
  moreMemoriesText: { ...voice.button, color: brand.ink },

  // Other postcards
  /** It cuts at its own edge, so it reaches as far down as the shadow of its cards (LIFT) and takes that from the gap below. */
  rail: { marginHorizontal: -20, marginBottom: -18 },
  railContent: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 30, gap: 14 },
  card: { width: 200, padding: 9, borderRadius: 8, backgroundColor: brand.paper, ...LIFT },
  cardPhoto: { height: 128, borderRadius: 3, overflow: 'hidden', backgroundColor: brand.ink },
  cardWords: { ...voice.button, fontSize: 15, lineHeight: 19, color: brand.ink, paddingHorizontal: 5, paddingTop: 11, paddingBottom: 6 },
  moreCards: { width: 104, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.tint },

  // A memory
  memory: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  memoryPhoto: { width: 84, height: 104, borderRadius: 18, overflow: 'hidden', backgroundColor: brand.ink },
  mark: { alignItems: 'center', justifyContent: 'center', backgroundColor: brand.dark },
  memoryText: { flex: 1, gap: 3 },
  memoryTitle: { ...voice.card, color: brand.ink },
  memoryWords: { fontSize: 16, lineHeight: 22, letterSpacing: -0.25, color: brand.secondary },
  play: { position: 'absolute', top: 10, right: 10, width: avatar.s32, height: avatar.s32, borderRadius: avatar.s32 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },

  // The trip it belongs to
  trip: { flexDirection: 'row', alignItems: 'stretch', borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.ink },
  tripOnInk: { backgroundColor: brand.inkLine },
  tripMark: { justifyContent: 'center', paddingLeft: 18 },
  tripText: { flex: 1, paddingVertical: 17, paddingLeft: 14, paddingRight: 4, gap: 1 },
  tripTitle: { ...voice.card, fontSize: 19, lineHeight: 23, color: brand.paper },
  tripDays: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: '#C9C9CF' },
  tripGo: { width: 58, alignItems: 'center', justifyContent: 'center', paddingRight: 4 },

  // Further back
  further: { marginHorizontal: 16, marginTop: 40, borderRadius: corner.card, backgroundColor: brand.tint, padding: 22, paddingRight: 88, gap: 2 },
  furtherTitle: { ...voice.section, color: brand.ink },
  furtherWords: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  furtherGo: { position: 'absolute', right: 20, top: 24, width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange },

  // The day it began
  unplaced: { fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: brand.secondary, marginHorizontal: 20, marginTop: 34 },
  joined: { marginHorizontal: 16, marginTop: 40, borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.orange },
  joinedBody: { paddingHorizontal: 22, paddingTop: 24, paddingBottom: 6 },
  joinedTitle: { ...displayText(38), color: brand.ink },
  joinedStub: { paddingHorizontal: 22, paddingTop: 4, paddingBottom: 22 },
  joinedDay: { ...voice.card, color: brand.ink },

  // Chapter one
  first: { justifyContent: 'flex-end', paddingHorizontal: 20, paddingTop: 80, paddingBottom: 26 },
  firstWords: { fontSize: 18, lineHeight: 25, fontWeight: '600', letterSpacing: -0.35, color: brand.paper, marginTop: 12, maxWidth: 420 },
  firstActions: { gap: 10, marginTop: 22, maxWidth: 420, width: '100%' },
  firstDay: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.paper, marginTop: 18 },
  start: { gap: 16, paddingTop: 20 },
  startText: { ...voice.card, color: brand.ink },
  action: { minHeight: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, borderRadius: 28, paddingHorizontal: 24, paddingVertical: 14, backgroundColor: brand.orange },
  actionQuiet: { backgroundColor: brand.paper },
  actionText: { ...voice.button, fontSize: 18, lineHeight: 22, color: brand.ink, flexShrink: 1 },

  unreadable: { marginHorizontal: 16, marginBottom: 20, padding: 22, gap: 14, alignItems: 'flex-start', borderRadius: corner.tile, backgroundColor: brand.soft },
  unreadableText: { ...voice.card, color: brand.ink },
  retry: { minHeight: 50, paddingHorizontal: 22, borderRadius: 25, justifyContent: 'center', backgroundColor: brand.ink },
  retryText: { ...voice.button, color: brand.paper },
});

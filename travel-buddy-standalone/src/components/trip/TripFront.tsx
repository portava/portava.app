/**
 * The front of a trip: the photograph of the place under the clock with the name of the trip on it, its boarding pass with
 * the days and the crew, and the four or five things a traveler comes here to do.
 */
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import { router } from 'expo-router';
import { CalendarPlus, Check, Clock, Eye, HandHeart, Lock, Plane, Settings, Sparkles, UserPlus, type LucideIcon } from 'lucide-react-native';
import { brand, corner, displayText, displayWidth, voice } from '../../theme/brand.ts';
import { avatar, dot } from '../../theme/tokens.ts';
import type { TripDetail } from '../../types/models.ts';
import { cityCode, cityPhotoUri, type SceneName } from '../../lib/visuals/cityPhotos.ts';
import { formatISODay, fromISODate } from '../../lib/dateTime/formatters.ts';
import { deriveTripDisplayStatus, tripStatusLabel } from '../../lib/tripStatus.ts';
import { tripDayCount } from '../../lib/tripDayCount.ts';
import { AddToPlanSheet } from '../AddToPlanSheet.tsx';
import { CachedImage } from '../CachedImage.tsx';
import { PhotoShade } from '../events/PhotoShade.tsx';
import { sceneFor } from '../trips/TripPass.tsx';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { SharedVideoPlayer } from '../ui/SharedVideoPlayer.tsx';
import { TicketTear } from '../ui/Ticket.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';

/** Same words trip edit uses for each visibility (app/trip/edit.tsx). */
const TRIP_VISIBILITY_LABEL: Record<string, string> = {
  public: 'Public trip',
  buddies: 'Buddies only',
  private: 'Private trip',
  invite: 'Invite only',
};

/** The name of a trip as a headline: the last word hangs, and a name of one word hangs as a whole. */
export function titleParts(title: string): { lead: string; accent: string } {
  const words = title.trim().split(/\s+/);
  const accent = words.pop() ?? '';
  return { lead: words.join(' '), accent };
}

/** The largest size, up to `max`, at which no word of it breaks. */
function titleSize(title: string, width: number, max: number): number {
  const widest = Math.max(...title.trim().split(/\s+/).map(displayWidth));
  const long = title.length > 34 ? 0.82 : title.length > 22 ? 0.92 : 1;
  return Math.max(28, Math.min(max * long, Math.floor(width / (widest * 1.02))));
}

export interface TripHeroProps {
  trip: TripDetail;
  timezone?: string | null;
  /** what the page's own clock says: the head and the page change together */
  shownStatus?: string | null;
  /** What is true right now, between the head and the buttons. */
  underHead?: React.ReactNode;
  /** The day it is where the trip is, "2026-12-30". */
  todayDate?: string | null;
  /** The faces of the crew. */
  crew?: React.ReactNode;
  /** Set for who may invite. */
  onInvite?: () => void;
  /** Set while Rent a Buddy is offered. */
  onRentBuddy?: () => void;
  /** False where the page has the checks in a chapter of their own. */
  readiness?: boolean;
  /** The trip is over: a new plan is no longer the first thing one comes for. */
  past?: boolean;
  /** Where the photograph ends, from the top of the page. */
  onPhotoLayout?: (event: LayoutChangeEvent) => void;
  /** Room for the clock and the buttons over the photograph. */
  topRoom?: number;
}

export function TripHero({ trip, timezone, shownStatus, underHead, todayDate, crew, onInvite, onRentBuddy, readiness = true, past = false, onPhotoLayout, topRoom = 0 }: TripHeroProps) {
  'use no memo';
  const { width: windowWidth, height: windowHeight, fontScale } = useWindowDimensions();
  const [addPlanOpen, setAddPlanOpen] = useState(false);
  const [width, setWidth] = useState(Math.min(windowWidth, 720));
  // The pass lies over the lower edge of the photograph, unless something about this moment stands between the two.
  const [between, setBetween] = useState(false);
  const [broken, setBroken] = useState<string | null>(null);
  // Derive from end date rather than trusting the stored status column, which
  // is only recomputed on writes and can go stale once a trip's dates pass.
  const displayStatus = shownStatus ?? deriveTripDisplayStatus(trip.status, trip.endDate, timezone);
  const { lead, accent } = titleParts(trip.title || trip.destinationCity || 'Trip');
  const size = Math.round(titleSize(trip.title || 'Trip', width - 48, width > 500 ? 84 : 66) / Math.max(1, Math.min(fontScale, 1.35)));
  const cover = trip.coverUrl && broken !== trip.coverUrl ? trip.coverUrl : null;
  // Under a cover of its own no second photograph is fetched.
  const scenery = cover ? {} : cityPhotoUri(trip.destinationCity) ? { city: trip.destinationCity } : { scene: sceneFor(trip.id) };
  const place = [trip.destinationCity, trip.destinationCountry].filter(Boolean).join(', ');
  const visibility = TRIP_VISIBILITY_LABEL[trip.visibility];
  const VisibilityIcon = trip.visibility === 'public' ? Eye : Lock;

  return (
    <View>
      <CityPhoto {...scenery} width={1000} height={1100} shade={cover ? 'none' : 'hero'}
        style={[s.photo, { minHeight: Math.max(400, Math.min(560, windowHeight * 0.58)), paddingTop: topRoom + 92 }, !between && s.photoUnderPass]}>
        <View style={StyleSheet.absoluteFill} pointerEvents="none" onLayout={(event) => { setWidth(event.nativeEvent.layout.width); onPhotoLayout?.(event); }} />
        {cover ? (
          <>
            {trip.coverMediaType === 'video'
              ? <SharedVideoPlayer uri={cover} autoplay muted loop style={StyleSheet.absoluteFill} />
              : <CachedImage source={{ uri: cover }} style={StyleSheet.absoluteFill} resizeMode="cover" onError={() => setBroken(cover)} />}
            <PhotoShade shade="hero" />
          </>
        ) : null}
        <View style={[s.status, displayStatus === 'active' && s.statusOn]}><Text style={s.statusText}>{tripStatusLabel(displayStatus)}</Text></View>
        <TiltHeading key={accent} lead={lead || undefined} accent={accent} size={size} color={brand.paper} label={trip.title} />
        {place ? <Text style={s.place}>{place}</Text> : null}
        {trip.availabilityLabel ? (
          <View style={s.line}><Clock size={18} strokeWidth={2.2} color={brand.paper} /><Text style={s.lineText}>{trip.availabilityLabel}</Text></View>
        ) : null}
        {/* This line read `{travelStyle} · Open to Meet/Private` from two trip
            fields nothing in the app sets, so every trip said " · Private"
            whatever its real visibility. It shows the trip's visibility now. */}
        {visibility ? (
          <View style={s.line} testID="trip-hero-visibility">
            <VisibilityIcon size={18} strokeWidth={2.2} color={brand.paper} />
            <Text style={s.lineText}>{visibility}</Text>
          </View>
        ) : null}
      </CityPhoto>

      <View onLayout={(event) => setBetween(event.nativeEvent.layout.height > 1)}>{underHead}</View>
      <TripBoardingPass trip={trip} todayDate={todayDate} over={past} crew={crew} onInvite={onInvite} style={between ? s.passAfter : s.passOver} />

      <View style={s.tiles}>
        <Tile look={past ? 'soft' : 'main'} wide={!past} icon={CalendarPlus} label="Add Plan" onPress={() => setAddPlanOpen(true)} />
        <Tile look="ink" wide={past} icon={Sparkles} label="Ask Compass" onPress={() => router.push('/(tabs)/ai')} />
        <Tile look="soft" icon={Settings} label="Trip Settings" onPress={() => router.push({ pathname: '/trip/edit', params: { id: trip.id } } as any)} />
        <Tile wide scene="dinner" icon={UserPlus} label="Invite Buddy" onPress={() => router.push(`/circle?tripId=${encodeURIComponent(trip.id)}` as any)} />
        {onRentBuddy ? <Tile look="tint" full icon={HandHeart} label="Rent a Buddy" onPress={onRentBuddy} /> : null}
      </View>

      {readiness ? <ReadinessStrip trip={trip} /> : null}
      {/* Plan composer sheet — Modal renders as an overlay, safe inside the page */}
      <AddToPlanSheet
        visible={addPlanOpen}
        tripId={trip.id}
        onClose={() => setAddPlanOpen(false)}
        onAdded={() => setAddPlanOpen(false)}
      />
    </View>
  );
}

/* ── The boarding pass ── */

const dayWords = (date: string) => formatISODay(date, undefined, { month: 'short', day: 'numeric' });
const weekday = (date: string) => formatISODay(date, undefined, { weekday: 'long' });
const shortWeekday = (date: string) => formatISODay(date, undefined, { weekday: 'short' });

function TripBoardingPass({ trip, todayDate, over, crew, onInvite, style }: Pick<TripHeroProps, 'trip' | 'todayDate' | 'crew' | 'onInvite'> & { over: boolean; style: object }) {
  const [width, setWidth] = useState(310);
  const { fontScale } = useWindowDimensions();
  // On a small phone, or with large letters, the days are named in short, so that both ends of the trip stay on one line.
  const named = width / fontScale < 285 ? shortWeekday : weekday;
  const start = trip.startDate && fromISODate(trip.startDate) ? trip.startDate : null;
  const end = start && trip.endDate && fromISODate(trip.endDate) ? trip.endDate : null;
  const { words: count, gone } = tripDayCount(start, end, todayDate);
  // Nobody counts the days to a trip that was called off, or the days of one that was ended early.
  const words = over ? null : count;
  const nights = end ? `${trip.nights} ${trip.nights === 1 ? 'night' : 'nights'}` : null;
  const print = words ?? nights ?? (start ? dayWords(start) : 'No dates yet');
  const airport = trip.destinationCity ? cityCode(trip.destinationCity) : null;
  const room = width - (airport ? 96 : 0);
  const size = Math.max(28, Math.min(48, Math.floor(room / (displayWidth(print) * 1.0))));
  const line = (part: number, on: boolean) => <View style={[s.track, { flex: Math.max(0.001, part) }, on ? s.trackGone : null]} />;
  return (
    <View style={[s.pass, style]}>
      <View style={s.body}>
        <View style={s.top} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
          <Text style={[displayText(size), s.print]}>{print}</Text>
          {airport ? <Text style={s.code} aria-hidden maxFontSizeMultiplier={1.3}>{airport}</Text> : null}
        </View>
        {start ? (
          <View style={s.days} accessible accessibilityLabel={[dayWords(start), end && end !== start ? `to ${dayWords(end)}, ${end.slice(0, 4)}` : start.slice(0, 4)].join(' ') + (nights ? `, ${nights}` : '')}>
            <View style={s.from}>
              <Text style={s.day}>{dayWords(start)}</Text>
              <Text style={s.small}>{end?.slice(0, 4) === start.slice(0, 4) ? named(start) : `${named(start)}, ${start.slice(0, 4)}`}</Text>
            </View>
            {end && end !== start ? (
              <>
                <View style={s.way}>
                  <View style={s.flight}>
                    {line(gone, true)}
                    <View style={s.plane}><Plane size={19} strokeWidth={2.2} color={gone > 0 ? brand.accent : brand.paper} fill={gone > 0 ? brand.accent : brand.paper} /></View>
                    {line(1 - gone, false)}
                  </View>
                  {words && nights ? <Text style={[s.small, s.middle]}>{nights}</Text> : null}
                </View>
                <View style={[s.to, fontScale > 1.3 && s.toBelow]}>
                  <Text style={s.day}>{dayWords(end)}</Text>
                  <Text style={s.small}>{`${named(end)}, ${end.slice(0, 4)}`}</Text>
                </View>
              </>
            ) : null}
          </View>
        ) : null}
      </View>
      {crew || onInvite ? (
        <>
          <TicketTear ground={brand.paper} line="#5A5A62" />
          <View style={s.stub}>
            <View style={s.crew}>{crew}</View>
            {onInvite ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Invite someone to this trip" onPress={onInvite} style={({ pressed }) => [s.add, pressed && s.pressed]}>
                <UserPlus size={21} strokeWidth={2.3} color={brand.ink} />
              </Pressable>
            ) : null}
          </View>
        </>
      ) : null}
    </View>
  );
}

/* ── What one comes here to do ── */

const TILE_LOOKS = {
  main: { ground: brand.orange, words: brand.ink },
  ink: { ground: brand.ink, words: brand.paper },
  soft: { ground: brand.soft, words: brand.ink },
  tint: { ground: brand.tint, words: brand.ink },
} as const;

function Tile({ look = 'ink', wide, full, scene, icon: Icon, label, onPress }: {
  look?: keyof typeof TILE_LOOKS; wide?: boolean; full?: boolean; scene?: SceneName; icon: LucideIcon; label: string; onPress: () => void;
}) {
  const { fontScale } = useWindowDimensions();
  const { ground, words } = scene ? { ground: brand.ink, words: brand.paper } : TILE_LOOKS[look];
  // Large letters take a line of their own instead of breaking inside a word.
  const basis = (wide ? 150 : 104) * Math.max(1, fontScale);
  return (
    <Pressable accessibilityRole="button" onPress={onPress}
      style={({ pressed }) => [s.tile, { backgroundColor: ground, flexGrow: wide ? 1.7 : 1, flexBasis: full ? '100%' : basis }, full && s.tileFull, pressed && s.pressed]}>
      {scene ? <CityPhoto scene={scene} shade="even" width={600} height={360} style={StyleSheet.absoluteFill} /> : null}
      <Icon size={full ? 24 : wide ? 30 : 24} strokeWidth={2.2} color={words} />
      <Text style={[wide ? s.tileWide : s.tileText, { color: words }]}>{label}</Text>
    </Pressable>
  );
}

/* ── How ready it is ── */

/**
 * Trips spec §8 (census-trips TR142): readiness is an explanatory projection, not a gamified truth score. This card was a
 * semicircle ring with a percentage in it — "Trip Progress 14%" — fed by the same number TripReadinessCard showed. It now
 * says what the server said: the headline, then the seven checks. No ring, no percentage.
 */
export function ReadinessStrip({ trip }: { trip: TripDetail }) {
  return (
    <View style={s.ready} testID="trip-hero-readiness">
      <Text style={s.readyTitle} accessibilityRole="header">Trip readiness</Text>
      <Text style={s.readyLine} testID="trip-hero-readiness-line">
        {trip.readinessHeadline
          ?? (trip.progress === null
            ? "We couldn't check this trip's readiness just now."
            : 'What is ready, and what is not:')}
      </Text>
      {trip.progressSteps.length > 0 ? (
        <View style={s.steps}>
          {trip.progressSteps.map((step) => (
            <View key={step.label} style={[s.step, step.done && s.stepDone]} accessible accessibilityLabel={`${step.label}, ${step.done ? 'ready' : 'not ready yet'}`}>
              {step.done ? <Check size={16} strokeWidth={2.8} color={brand.paper} /> : <View style={s.open} />}
              <Text style={[s.stepText, step.done && s.stepTextDone]}>{step.label}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  photo: { justifyContent: 'flex-end', paddingHorizontal: 24, paddingBottom: 28, borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8 },
  photoUnderPass: { paddingBottom: 74 },
  status: { alignSelf: 'flex-start', borderRadius: 16, paddingHorizontal: 14, paddingVertical: 6, marginBottom: 14, backgroundColor: brand.paper },
  statusOn: { backgroundColor: brand.orange },
  statusText: { fontSize: 14, lineHeight: 19, fontWeight: '800', letterSpacing: -0.2, color: brand.ink },
  place: { fontSize: 19, lineHeight: 25, fontWeight: '700', letterSpacing: -0.4, color: brand.paper, marginTop: 6 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 },
  lineText: { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: brand.paper, flexShrink: 1 },

  /** At the same margin as the buttons over the photograph and the photographs of the chapters. */
  pass: { marginHorizontal: 12, borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.ink },
  passOver: { marginTop: -46 },
  passAfter: { marginTop: 16 },
  body: { paddingHorizontal: 22, paddingTop: 22, paddingBottom: 18 },
  top: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between', columnGap: 16, rowGap: 4 },
  print: { color: brand.paper, flexShrink: 1 },
  code: { ...voice.section, fontWeight: '900', color: brand.onInk },
  days: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', columnGap: 12, rowGap: 10, marginTop: 20 },
  from: { flexShrink: 1 },
  to: { flexShrink: 1, alignItems: 'flex-end' },
  toBelow: { alignItems: 'flex-start' },
  day: { ...voice.card, color: brand.paper },
  small: { fontSize: 13.5, lineHeight: 18, fontWeight: '600', letterSpacing: -0.15, color: brand.onInk, marginTop: 1 },
  middle: { textAlign: 'center' },
  way: { flexGrow: 1, flexShrink: 1, flexBasis: 64 },
  flight: { flexDirection: 'row', alignItems: 'center', height: 25, gap: 6 },
  track: { height: 2, borderRadius: 1, backgroundColor: '#5A5A62' },
  trackGone: { backgroundColor: brand.accent },
  plane: { transform: [{ rotate: '45deg' }] },
  stub: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 19, paddingRight: 16, paddingBottom: 16, paddingTop: 2 },
  crew: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minHeight: 48, justifyContent: 'center' },
  add: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.92 },

  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 12, marginTop: 8 },
  tile: { minHeight: 116, flexShrink: 1, borderRadius: corner.tile, overflow: 'hidden', padding: 16, justifyContent: 'space-between', gap: 18 },
  tileFull: { minHeight: 60, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-start', gap: 12, paddingVertical: 14, paddingHorizontal: 18 },
  tileText: { fontSize: 17, lineHeight: 20, fontWeight: '800', letterSpacing: -0.4 },
  tileWide: { fontSize: 24, lineHeight: 27, fontWeight: '900', letterSpacing: -0.85 },

  ready: { paddingHorizontal: 20, marginTop: 34 },
  readyTitle: { ...voice.section, color: brand.ink },
  readyLine: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary, marginTop: 4 },
  steps: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 14 },
  step: { flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 18, minHeight: 36, paddingHorizontal: 13, paddingVertical: 7, backgroundColor: brand.soft },
  stepDone: { backgroundColor: brand.ink },
  open: { width: dot.s12, height: dot.s12, borderRadius: dot.s12 / 2, borderWidth: 2, borderColor: brand.secondary },
  stepText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  stepTextDone: { color: brand.paper },
});

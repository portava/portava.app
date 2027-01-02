import { HideCardMenu } from './HideCardMenu.tsx';
import { fromCompass, fromEvent, isHiddenCard, leaveHidden, useHiddenChoices, type HiddenSets } from '../../services/hiddenChoices.ts';
import { compassPlaceRoute } from '../../hooks/compass/useCompassCards.ts';
import { CompassRoamOutings } from "../../features/roam/CompassRoamOutings.tsx";
/**
 * CompassHome — Phase 10 context-aware home surface for the Compass tab.
 *
 * Replaces the blank-chat empty state with a real-data card stack:
 *   • Best next move   — top pipeline pick; taps navigate to the real entity
 *   • Circle activity  — who's around (privacy-guarded, approximate only)
 *   • Starting soon    — public events beginning within hours → event screens
 *   • Tonight's vibe   — evening/night only, real events tonight
 *   • Weather window   — tomorrow's forecast for the current city
 * plus the six core actions, each prefilling a grounded intent into chat.
 *
 * Honesty rules: every section is backed by server data; sections with no
 * real data (null/empty) render nothing. No template cards, no placeholders.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet, AppState } from 'react-native';
import {
  ChevronRight, CloudSun, Sun,
  Zap, Martini, UserPlus, Map as MapIcon, Shuffle, Plane, MapPin, Quote, Sparkles, UserRound, type LucideIcon,
} from 'lucide-react-native';
import { router } from 'expo-router';
import { brand, corner, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import type { SceneName } from '../../lib/visuals/cityPhotos.ts';
import { resolveCompassImageUrl } from '../../utils/compassFormat.ts';
import { CachedImage } from '../CachedImage.tsx';
import { EventPhoto } from '../events/EventPhoto.tsx';
import { PhotoShade } from '../events/PhotoShade.tsx';
import { Avatar } from '../ui/Avatar.tsx';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { useWordGrowth } from '../../theme/textRoom.ts';
import { ShimmerBox } from '../ui/ShimmerBox.tsx';
import { EDGE, PartTitle, Pill, PlaceTicket } from './compassLook.tsx';
import { eventClock } from '../../lib/eventDateTime.ts';
import {
  fetchCompassHome,
  type CompassHomeResponse,
  type CompassHomeEvent,
  type CompassHomePerson,
} from '../../services/compass.ts';
import { CompassRediscover } from './CompassRediscover.tsx'; import { spokenValue } from '../../lib/spokenValue.ts'; import { webName } from '../../lib/spokenOnWeb.ts'; import { listPartialNotice } from '../../services/discoveryCoverageNotice.ts';

// ── Six core actions — each prefills a grounded intent into the chat flow ─────

export const CORE_ACTIONS: Array<{ key: string; label: string; prompt: string }> = [
  { key: 'right_now',  label: 'What should I do right now', prompt: 'What should I do right now?' },
  { key: 'tonight',    label: 'Tonight',                    prompt: 'What should I do tonight?' },
  { key: 'meet',       label: 'Meet People',                prompt: 'Help me meet people nearby. Who\'s around and what\'s social right now?' },
  { key: 'build_day',  label: 'Build My Day',               prompt: 'Build my day: plan out the rest of today for me.' },
  { key: 'surprise',   label: 'Surprise Me',                prompt: 'Surprise me with something I wouldn\'t have thought of.' },
  { key: 'my_trip',    label: 'My Trip',                    prompt: 'What\'s the status of my trip and what should I do next on it?' },
];

const ACTION_ICONS: Record<string, LucideIcon> = {
  right_now: Zap,
  tonight:   Martini,
  meet:      UserPlus,
  build_day: MapIcon,
  surprise:  Shuffle,
  my_trip:   Plane,
};
/** The strong ways to begin have a picture of what they lead to. The first is the orange one, and the rest are plain buttons. */
const ACTION_SCENES: Partial<Record<string, SceneName>> = { tonight: 'nightlife', meet: 'friends', build_day: 'trail' };

function timeGreeting(timeOfDay?: string): string {
  switch (timeOfDay) {
    case 'morning':   return 'Good morning';
    case 'afternoon': return 'Good afternoon';
    case 'evening':   return 'Good evening';
    case 'night':     return 'Late night';
    default:          return 'Welcome back';
  }
}

// ── Section shells ────────────────────────────────────────────────────────────

function ActionTile({ action, onAsk }: { action: (typeof CORE_ACTIONS)[number]; onAsk: (prompt: string) => void }) {
  const Icon = ACTION_ICONS[action.key], scene = ACTION_SCENES[action.key];
  const most = useWordGrowth()(CORE_ACTIONS.map(one => one.label).join(' '), 20, 118, 0.5); // the same for all of them
  return (
    <Pressable
      style={({ pressed }) => [s.tile, !scene && s.tileNow, pressed && s.pressed]}
      onPress={() => onAsk(action.prompt)}
      accessibilityRole="button" accessibilityLabel={action.label}
    >
      {scene ? <CityPhoto scene={scene} shade="hero" width={420} height={380} style={StyleSheet.absoluteFill} /> : null}
      <Icon size={24} strokeWidth={2.2} color={scene ? brand.paper : brand.ink} style={s.tileIcon} />
      <Text maxFontSizeMultiplier={most} style={[s.tileText, scene && s.onPhoto]}>{action.label}</Text>
    </Pressable>
  );
}

function EventRow({ ev }: { ev: CompassHomeEvent }) {
  const time = eventClock(ev.startsAt, ev.timezone);
  return (
    <View style={s.withMenu}>
    <Pressable
      style={({ pressed }) => [s.eventRow, pressed && s.pressed]}
      onPress={() => router.push(`/event/${ev.id}` as any)}
      accessibilityRole="button" accessibilityLabel={`Event ${ev.title}`} accessibilityValue={spokenValue([time, ev.city, ev.category].filter(Boolean).join(', '))} {...webName(`Event ${ev.title}`, [time, ev.city, ev.category].filter(Boolean).join(', '))}
    >
      <EventPhoto category={ev.category} shade="none" width={72} style={s.eventPhoto} />
      <View style={s.fill}>
        <Text style={s.rowTitle} numberOfLines={2}>{ev.title}</Text>
        <Text style={s.rowMeta} numberOfLines={2}>
          {[time, ev.city, ev.category].filter(Boolean).join(' · ')}
        </Text>
      </View>
    </Pressable>
    <HideCardMenu card={fromEvent(ev)} label={`Hide or mute from ${ev.title}`} />
    </View>
  );
}

/** What a best next move is, on its ticket. A name nobody foresaw has the sign of a suggestion. */
const MOVE_SIGNS: Partial<Record<string, LucideIcon>> = { place: MapPin, hidden_gem: MapPin, traveler: UserRound, user: UserRound, buddy: UserRound, post: Quote, trip: Plane };

/**
 * The ground of the best next move: its own picture. Without one an event has the scene of its kind, and everything else
 * its ticket on ink: strangers in a stock picture would pass for the Buddy it suggests, or for what somebody posted.
 */
function MovePhoto({ move, children }: { move: NonNullable<CompassHomeResponse['bestNextMove']>; children: React.ReactNode }) {
  const given = resolveCompassImageUrl(move), [failed, setFailed] = useState<string | null>(null);
  if (move.type === 'event') {
    return <EventPhoto coverUrl={given} category={move.category} width={360} shade="foot" style={s.move}>{children}</EventPhoto>;
  }
  // Drawn by a computer: here it would pass for a photograph of the place. This answer does not say who made a picture, only its address does.
  const own = given?.includes('/generated-visuals/') ? null : given;
  return (
    <View style={[s.move, s.movePlace]}>
      {own && own !== failed ? (
        <>
          <CachedImage source={{ uri: own }} thumbnailWidth={720} style={StyleSheet.absoluteFill} resizeMode="cover" onError={() => setFailed(own)} />
          <PhotoShade shade="foot" />
        </>
      ) : <><PlaceTicket icon={MOVE_SIGNS[move.type] ?? Sparkles} style={s.moveTicket} testID="compass-home-move-ticket" /><View style={s.moveRoom} /></>}
      {children}
    </View>
  );
}

/** The headline of tonight counts its events: it goes with the first of them. */
function withoutHidden(home: CompassHomeResponse | null, hidden: HiddenSets): CompassHomeResponse | null {
  if (!home || hidden.category.size + hidden.topic.size === 0) return home;
  const tonight = home.tonightVibe && leaveHidden(home.tonightVibe.events, fromEvent, hidden);
  return {
    ...home,
    bestNextMove: home.bestNextMove && isHiddenCard(hidden, fromCompass(home.bestNextMove)) ? null : home.bestNextMove,
    startingSoon: home.startingSoon && leaveHidden(home.startingSoon, fromEvent, hidden),
    tonightVibe: home.tonightVibe && tonight?.length ? { headline: tonight === home.tonightVibe.events ? home.tonightVibe.headline : '', events: tonight } : null,
  };
}

// ── Public component ──────────────────────────────────────────────────────────

/** Content older than this refetches automatically when the app foregrounds. */
export const HOME_STALE_MS = 5 * 60 * 1000; const SUGGESTIONS = ['bestNextMove', 'circleActivity', 'startingSoon', 'tonightVibe'] as const; // the forecast suggests nothing

export function CompassHome({
  onAsk,
  refreshNonce = 0,
  onRefreshed,
  onTimeOfDay,
}: {
  onAsk: (prompt: string) => void;
  /** Bump to trigger a silent refetch (pull-to-refresh). Existing cards stay visible. */
  refreshNonce?: number;
  /** Called when a nonce-triggered refetch settles (success or failure). */
  onRefreshed?: () => void;
  /** The part of the day the greeting goes by, with every answer: the question above it goes by the same one. */
  onTimeOfDay?: (timeOfDay: CompassHomeResponse['timeOfDay']) => void;
}) {
  const [read, setHome] = useState<CompassHomeResponse | null>(null);
  const hidden = useHiddenChoices();
  const home = useMemo(() => withoutHidden(read, hidden), [read, hidden]);
  const [loading, setLoading] = useState(true);
  const loadedAt = useRef(0);
  const inFlight = useRef(false);
  const onRefreshedRef = useRef(onRefreshed);
  onRefreshedRef.current = onRefreshed;
  const onTimeOfDayRef = useRef(onTimeOfDay);
  onTimeOfDayRef.current = onTimeOfDay;

  // Silent refetch: existing cards stay visible — only the initial load shows a spinner.
  const load = useCallback((done?: () => void) => {
    if (inFlight.current) { done?.(); return; }
    inFlight.current = true;
    fetchCompassHome()
      .then((r) => {
        if (r.ok && r.data) {
          setHome(r.data);
          onTimeOfDayRef.current?.(r.data.timeOfDay);
          loadedAt.current = Date.now();
        }
      })
      .catch(() => {})
      .finally(() => {
        inFlight.current = false;
        setLoading(false);
        done?.();
      });
  }, []);

  useEffect(() => { load(); }, [load]);

  // Pull-to-refresh from the parent scroll view.
  useEffect(() => {
    if (refreshNonce > 0) load(() => onRefreshedRef.current?.());
  }, [refreshNonce, load]);

  // Foreground staleness refetch: returning to the app after a while refreshes quietly.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && loadedAt.current > 0 && Date.now() - loadedAt.current > HOME_STALE_MS) {
        load();
      }
    });
    return () => sub.remove();
  }, [load]);

  function bestMoveTap() {
    const move = home?.bestNextMove;
    if (!move) return;
    if (move.type === 'event')                          router.push(`/event/${move.id}` as any);
    else if (move.type === 'hidden_gem')                router.push(`/gems/${move.id.replace(/^gem:/, '')}` as any);
    else if (move.type === 'place')                     router.push(compassPlaceRoute(move) as any);
    else if (move.type === 'traveler' || move.type === 'user') router.push('/(tabs)/discovery' as any);
    else if (move.type === 'post')                      router.push(`/post/${move.id}` as any);
    else onAsk(`Tell me more about ${move.title ?? 'your top pick for me'}.`);
  }

  const showData = !!home && home.compassEnabled && !home.fallback;

  const strong = CORE_ACTIONS.filter((a) => a.key === 'right_now' || ACTION_SCENES[a.key]);
  const more = CORE_ACTIONS.filter((a) => !strong.includes(a));
  const move = showData ? home?.bestNextMove : null, weather = showData ? home?.weatherWindow : null, around = showData ? home?.circleActivity?.people?.slice(0, 3) ?? [] : [];

  return (
    <View style={s.wrap}>
      {/* Header */}
      <View style={s.greeting}>
        <Text style={s.greetingTitle}>
          {timeGreeting(home?.timeOfDay)}{home?.city ? ` in ${home.city}` : ''}
        </Text>
        <Text style={s.greetingSub}>Ask Compass, or start from where you are.</Text>
      </View>

      <CompassRoamOutings />
      {/* Six core actions */}
      <View style={s.actions}>
        <View style={s.tiles}>
          {strong.map((a) => <ActionTile key={a.key} action={a} onAsk={onAsk} />)}
        </View>
        <View style={s.more}>
          {more.map((a) => <Pill key={a.key} label={a.label} icon={ACTION_ICONS[a.key]} large style={s.moreButton} onPress={() => onAsk(a.prompt)} />)}
        </View>
      </View>

      {loading ? (
        <View accessible accessibilityRole="progressbar" accessibilityLabel="Loading suggestions" style={s.part}>
          <ShimmerBox width="58%" height={28} borderRadius={10} />
          <ShimmerBox width="100%" height={230} borderRadius={corner.card} />
        </View>
      ) : null}
      {showData && SUGGESTIONS.some((one) => home?.sources?.[one] === 'unavailable') ? <Text style={s.partial} testID="compass-home-partial">{listPartialNotice('suggestions')}</Text> : null}
      {/* Best next move */}
      {move ? (
        <View style={s.part}>
          <PartTitle>Best next move</PartTitle>
          <View>
            <Pressable accessibilityRole="button" accessibilityLabel={`Best next move, ${move.title ?? 'Your top pick'}`} accessibilityValue={spokenValue([move.category, move.city].filter(Boolean).join(', '))} {...webName(`Best next move, ${move.title ?? 'Your top pick'}`, [move.category, move.city].filter(Boolean).join(', '))}
              style={({ pressed }) => pressed && s.pressed} onPress={bestMoveTap}>
              <MovePhoto move={move}>
                <Text style={s.moveTitle} numberOfLines={3}>
                  {move.title ?? 'Your top pick'}
                </Text>
                {move.category || move.city ? (
                  <Text style={s.moveMeta} numberOfLines={1}>
                    {[move.category, move.city].filter(Boolean).join(' · ')}
                  </Text>
                ) : null}
              </MovePhoto>
            </Pressable>
            <HideCardMenu card={fromCompass(move)} label={`Hide or mute from ${move.title ?? 'your top pick'}`} style={s.moveMenu} tint={brand.ink} />
          </View>
        </View>
      ) : null}

      {/* Rediscovery (§8) — memory resurfaced on returning to this city.
          Collapses to nothing until the memory_projection flag is on. */}
      {showData && home?.city ? (
        <CompassRediscover city={home.city} collapseWhenEmpty />
      ) : null}

      {/* Circle activity */}
      {around.length ? (
        <View style={s.part}>
          <PartTitle>Your circle</PartTitle>
          <Pressable accessibilityRole="button" accessibilityLabel={`Your circle, ${around.map((p) => [p.label, personMeta(p)].filter(Boolean).join(' ')).join(', ')}`}
            style={({ pressed }) => [s.people, pressed && s.pressed]}
            onPress={() => onAsk("Who's around from my circles right now, and what could we do together?")}
          >
            {around.map((p, i) => (
              <View key={`${p.handle ?? p.label}_${i}`} style={s.person}>
                <Avatar name={p.label} size={avatar.s48} />
                <View style={s.fill}>
                  <Text style={s.rowTitle} numberOfLines={1}>{p.label}</Text>
                  {personMeta(p) ? <Text style={s.rowMeta} numberOfLines={2}>{personMeta(p)}</Text> : null}
                </View>
                {i === 0 ? <ChevronRight size={20} strokeWidth={2.2} color={brand.secondary} /> : null}
              </View>
            ))}
          </Pressable>
        </View>
      ) : null}

      {/* Starting soon */}
      {showData && home?.startingSoon?.length ? (
        <View style={s.part}>
          <PartTitle>Starting soon</PartTitle>
          <View style={s.rows}>{home.startingSoon.slice(0, 3).map((ev) => <EventRow key={ev.id} ev={ev} />)}</View>
        </View>
      ) : null}

      {/* Tonight's vibe (evening/night only, server-gated) */}
      {showData && home?.tonightVibe ? (
        <View style={s.part}>
          <PartTitle note={home.tonightVibe.headline}>Tonight's vibe</PartTitle>
          <View style={s.rows}>{home.tonightVibe.events.slice(0, 3).map((ev) => <EventRow key={`tv_${ev.id}`} ev={ev} />)}</View>
        </View>
      ) : null}

      {/* Tomorrow's weather window */}
      {weather ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`Tomorrow's window, ${weather.headline}`} accessibilityValue={spokenValue(`${Math.round(weather.minTempC)} to ${Math.round(weather.maxTempC)} degrees Celsius, ${weather.city}`)} {...webName(`Tomorrow's window, ${weather.headline}`, `${Math.round(weather.minTempC)} to ${Math.round(weather.maxTempC)} degrees Celsius, ${weather.city}`)}
          style={({ pressed }) => [s.weather, pressed && s.pressed]}
          onPress={() =>
            onAsk(`Tomorrow looks like ${weather.summary.toLowerCase()} in ${weather.city}. What should I plan?`)
          }
        >
          <View style={s.weatherHead}>
            <Text style={s.weatherTitle}>Tomorrow's window</Text>
            {weather.precipMm > 2 ? <CloudSun size={30} strokeWidth={2.1} color={brand.ink} /> : <Sun size={30} strokeWidth={2.1} color={brand.ink} />}
          </View>
          <Text style={s.weatherTemps}>{`${Math.round(weather.minTempC)}° to ${Math.round(weather.maxTempC)}°C`}</Text>
          <Text style={s.weatherLine}>{weather.headline}</Text>
          <Text style={s.weatherCity}>{weather.city}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const personMeta = (p: CompassHomePerson) => [p.statusLabel, p.venue || p.approximateArea].filter(Boolean).join(' · ');

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  wrap:            { gap: 38, paddingHorizontal: EDGE },
  fill:            { flex: 1, minWidth: 0 },
  pressed:         { transform: [{ scale: 0.975 }], opacity: 0.88 },
  part:            { gap: 14 },
  greeting:        { gap: 4, marginBottom: -20 },
  greetingTitle:   { ...voice.section, color: brand.ink },
  greetingSub:     { fontSize: 17, lineHeight: 24, letterSpacing: -0.2, color: brand.secondary },

  actions:         { gap: 10 },
  tiles:           { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  tile:            { flexGrow: 1, flexBasis: '45%', minHeight: 148, borderRadius: corner.tile, overflow: 'hidden', padding: 16, justifyContent: 'space-between', gap: 22 },
  tileNow:         { backgroundColor: brand.orange },
  tileIcon:        { zIndex: 1 },
  tileText:        { ...voice.card, fontSize: 20, lineHeight: 23, color: brand.ink },
  onPhoto:         { color: brand.paper },
  more:            { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  moreButton:      { flexGrow: 1 },
  partial:         { fontSize: 16, lineHeight: 23, color: brand.secondary },

  move:            { minHeight: 250, borderRadius: corner.card, justifyContent: 'flex-end', padding: 20, gap: 4 },
  movePlace:       { overflow: 'hidden', backgroundColor: brand.ink },
  moveTicket:      { marginTop: 14, marginLeft: 6 },
  /** Keeps the ticket clear of three lines, also when the letters are large. */
  moveRoom:        { flexGrow: 1, minHeight: 14 },
  moveTitle:       { ...voice.section, fontSize: 30, lineHeight: 33, color: brand.paper },
  moveMeta:        { fontSize: 16, lineHeight: 22, fontWeight: '600', color: brand.paper, textTransform: 'capitalize' },
  /** Beside the card's own button and not inside it. */
  moveMenu:        { position: 'absolute', top: 14, right: 14, borderRadius: 22, backgroundColor: brand.paper },

  people:          { borderRadius: corner.tile, backgroundColor: brand.soft, paddingVertical: 8, paddingHorizontal: 16 },
  person:          { flexDirection: 'row', alignItems: 'center', gap: 13, paddingVertical: 9 },
  rowTitle:        { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  rowMeta:         { fontSize: 15, lineHeight: 20, letterSpacing: -0.15, color: brand.secondary },

  rows:            { gap: 14 },
  withMenu:        { flexDirection: 'row', alignItems: 'center', gap: 4, marginRight: -10 },
  eventRow:        { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 14 },
  eventPhoto:      { width: 72, height: 72, borderRadius: 20 },

  weather:         { borderRadius: corner.card, backgroundColor: brand.soft, padding: 20, gap: 4 },
  weatherHead:     { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  weatherTitle:    { ...voice.card, color: brand.ink, flexShrink: 1 },
  weatherTemps:    { ...voice.code, color: brand.ink, fontVariant: ['tabular-nums'], marginTop: 6 },
  weatherLine:     { fontSize: 17, lineHeight: 24, letterSpacing: -0.2, color: brand.ink },
  weatherCity:     { fontSize: 15, lineHeight: 20, color: brand.secondary },
});

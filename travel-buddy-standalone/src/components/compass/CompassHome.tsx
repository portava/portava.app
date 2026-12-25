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
import { View, Text, Pressable, StyleSheet, ActivityIndicator, AppState } from 'react-native';
import {
  Compass, Sparkles, Users, CalendarClock, Moon, CloudSun, Sun,
  Zap, Martini, UserPlus, Map as MapIcon, Shuffle, Plane,
} from 'lucide-react-native';
import { router } from 'expo-router';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
import {
  fetchCompassHome,
  type CompassHomeResponse,
  type CompassHomeEvent,
} from '../../services/compass.ts';
import { CompassRediscover } from './CompassRediscover.tsx'; import { appLocale, codeLabel, formatTime, ltrText, tr, withoutMarks } from '../../i18n/index.ts'; import { dotted } from '../../lib/inLine.ts'; import { categoryToShow } from '../../lib/tripEventWords.ts';

// ── Six core actions — each prefills a grounded intent into the chat flow ─────

export const CORE_ACTIONS: Array<{ key: string; label: string; prompt: string }> = [
  { key: 'right_now',  label: tr('compass.whatShouldIDoRightNow'), prompt: tr('compass.whatShouldIDoRightNow2') },
  { key: 'tonight',    label: codeLabel('tonight'),       prompt: tr('compass.whatShouldIDoTonight') },
  { key: 'meet',       label: tr('compass.meetPeople'),                prompt: tr('compass.helpMeMeetPeopleNearbyWhosAround') },
  { key: 'build_day',  label: tr('compass.buildMyDay'),               prompt: tr('compass.buildMyDayPlanOutRestToday') },
  { key: 'surprise',   label: tr('compass.surpriseMe'),                prompt: tr('compass.surpriseMeSomethingIWouldntHaveThought') },
  { key: 'my_trip',    label: tr('compass.myTrip'),       prompt: tr('compass.whatsStatusMyTripWhatShouldI') },
];

const ACTION_ICONS: Record<string, React.ReactNode> = {
  right_now: <Zap size={14} color={color.signal} />,
  tonight:   <Martini size={14} color={color.signal} />,
  meet:      <UserPlus size={14} color={color.signal} />,
  build_day: <MapIcon size={14} color={color.signal} />,
  surprise:  <Shuffle size={14} color={color.signal} />,
  my_trip:   <Plane size={14} color={color.signal} />,
};

function timeGreeting(timeOfDay?: string): string {
  switch (timeOfDay) {
    case 'morning':   return tr('compass.goodMorning');
    case 'afternoon': return tr('compass.goodAfternoon');
    case 'evening':   return tr('compass.goodEvening');
    case 'night':     return tr('compass.lateNight');
    default:          return tr('compass.welcomeBack');
  }
}

function eventTimeLabel(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return formatTime(d, { hour: 'numeric', minute: '2-digit' });
}

// ── Section shells ────────────────────────────────────────────────────────────

function SectionTitle({ icon, label }: { icon: React.ReactNode; label: string }) {
  return (
    <View style={s.sectionTitleRow}>
      {icon}
      <Text style={s.sectionTitle}>{label}</Text>
    </View>
  );
}

function EventRow({ ev }: { ev: CompassHomeEvent }) {
  const time = eventTimeLabel(ev.startsAt);
  return (
    <View style={s.withMenu}>
    <Pressable
      style={({ pressed }) => [s.eventRow, { flex: 1 }, pressed && { opacity: 0.8 }]}
      onPress={() => router.push(`/event/${ev.id}` as any)}
      accessibilityLabel={tr('compass.event', { title: ev.title })}
    >
      <View style={{ flex: 1 }}>
        <Text style={s.eventTitle} numberOfLines={1}>{ev.title}</Text>
        <Text style={s.eventMeta} numberOfLines={1}>
          {dotted(time, ev.city, ev.category && categoryToShow(ev.category))}
        </Text>
      </View>
      <Text style={s.eventGo}>{tr('compass.view')}</Text>
    </Pressable>
    <HideCardMenu card={fromEvent(ev)} label={tr('compass.hideOrMuteFrom', { name: ev.title })} />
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
export const HOME_STALE_MS = 5 * 60 * 1000;

export function CompassHome({
  onAsk,
  refreshNonce = 0,
  onRefreshed,
}: {
  onAsk: (prompt: string) => void;
  /** Bump to trigger a silent refetch (pull-to-refresh). Existing cards stay visible. */
  refreshNonce?: number;
  /** Called when a nonce-triggered refetch settles (success or failure). */
  onRefreshed?: () => void;
}) {
  const [read, setHome] = useState<CompassHomeResponse | null>(null);
  const hidden = useHiddenChoices();
  const home = useMemo(() => withoutHidden(read, hidden), [read, hidden]);
  const [loading, setLoading] = useState(true);
  const loadedAt = useRef(0);
  const inFlight = useRef(false);
  const onRefreshedRef = useRef(onRefreshed);
  onRefreshedRef.current = onRefreshed;

  // Silent refetch: existing cards stay visible — only the initial load shows a spinner.
  const load = useCallback((done?: () => void) => {
    if (inFlight.current) { done?.(); return; }
    inFlight.current = true;
    fetchCompassHome()
      .then((r) => {
        if (r.ok && r.data) {
          setHome(r.data);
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
    else onAsk(move.title ? withoutMarks(tr('compass.tellMeMoreAbout', { title: move.title })) : tr('compass.tellMeMoreTopPick'));
  }

  const showData = !!home && home.compassEnabled && !home.fallback;

  return (
    <View style={s.wrap}>
      {/* Header */}
      <View style={s.hero}>
        <Compass size={22} color={color.signal} />
        <Text style={s.heroTitle}>
          {home?.city ? tr('compass.greetingIn', { greeting: timeGreeting(home.timeOfDay), city: home.city }) : timeGreeting(home?.timeOfDay)}
        </Text>
        <Text style={s.heroSub}>{tr('compass.askCompassStartFromWhere')}</Text>
      </View>

      <CompassRoamOutings />
      {/* Six core actions */}
      <View style={s.actionsGrid}>
        {CORE_ACTIONS.map((a) => (
          <Pressable
            key={a.key}
            style={({ pressed }) => [s.actionChip, pressed && { opacity: 0.8 }]}
            onPress={() => onAsk(a.prompt)}
            accessibilityLabel={a.label}
          >
            {ACTION_ICONS[a.key]}
            <Text style={s.actionLabel}>{a.label}</Text>
          </Pressable>
        ))}
      </View>

      {loading ? (
        <ActivityIndicator size="small" color={color.signal} style={{ marginVertical: space.lg }} />
      ) : null}

      {/* Best next move */}
      {showData && home?.bestNextMove ? (
        <View>
        <Pressable style={({ pressed }) => [s.card, pressed && { opacity: 0.85 }]} onPress={bestMoveTap}>
          <SectionTitle icon={<Sparkles size={13} color={color.signal} />} label={tr('compass.bestNextMove')} />
          <Text style={s.cardTitle} numberOfLines={2}>
            {home.bestNextMove.title ?? tr('compass.yourTopPick')}
          </Text>
          <Text style={s.cardMeta} numberOfLines={1}>
            {dotted(home.bestNextMove.category && categoryToShow(home.bestNextMove.category), home.bestNextMove.city)}
          </Text>
        </Pressable>
        <HideCardMenu card={fromCompass(home.bestNextMove)} label={home.bestNextMove.title ? tr('compass.hideOrMuteFrom', { name: home.bestNextMove.title }) : tr('compass.hideOrMuteTopPick')} style={s.cardMenu} />
        </View>
      ) : null}

      {/* Rediscovery (§8) — memory resurfaced on returning to this city.
          Collapses to nothing until the memory_projection flag is on. */}
      {showData && home?.city ? (
        <CompassRediscover city={home.city} collapseWhenEmpty />
      ) : null}

      {/* Circle activity */}
      {showData && home?.circleActivity?.people?.length ? (
        <Pressable
          style={({ pressed }) => [s.card, pressed && { opacity: 0.85 }]}
          onPress={() => onAsk(tr('compass.whosAroundFromMyCirclesRightNow'))}
        >
          <SectionTitle icon={<Users size={13} color={color.signal} />} label={tr('compass.yourCircle')} />
          {home.circleActivity.people.slice(0, 3).map((p, i) => (
            <Text key={`${p.handle ?? p.label}_${i}`} style={s.personLine} numberOfLines={1}>
              {appLocale() !== 'en' ? dotted(p.label, p.statusLabel, p.venue || p.approximateArea) : [p.label,
                p.statusLabel ? ` — ${p.statusLabel}` : '',
                p.venue ? ` @ ${p.venue}` : p.approximateArea ? ` · ${p.approximateArea}` : ''].join('')}
            </Text>
          ))}
        </Pressable>
      ) : null}

      {/* Starting soon */}
      {showData && home?.startingSoon?.length ? (
        <View style={s.card}>
          <SectionTitle icon={<CalendarClock size={13} color={color.signal} />} label={tr('compass.startingSoon')} />
          {home.startingSoon.slice(0, 3).map((ev) => <EventRow key={ev.id} ev={ev} />)}
        </View>
      ) : null}

      {/* Tonight's vibe (evening/night only, server-gated) */}
      {showData && home?.tonightVibe ? (
        <View style={s.card}>
          <SectionTitle icon={<Moon size={13} color={color.signal} />} label={tr('compass.tonightsVibe')} />
          {home.tonightVibe.headline ? <Text style={s.cardMeta}>{home.tonightVibe.headline}</Text> : null}
          {home.tonightVibe.events.slice(0, 3).map((ev) => <EventRow key={`tv_${ev.id}`} ev={ev} />)}
        </View>
      ) : null}

      {/* Tomorrow's weather window */}
      {showData && home?.weatherWindow ? (
        <Pressable
          style={({ pressed }) => [s.card, pressed && { opacity: 0.85 }]}
          onPress={() =>
            onAsk(withoutMarks(tr('compass.tomorrowLooksLikeWhatShouldIPlan', { summary: home!.weatherWindow!.summary.toLowerCase(), city: home!.weatherWindow!.city })))
          }
        >
          <SectionTitle
            icon={home.weatherWindow.precipMm > 2 ? <CloudSun size={13} color={color.signal} /> : <Sun size={13} color={color.signal} />}
            label={tr('compass.tomorrowsWindow')}
          />
          <Text style={s.cardTitle}>{home.weatherWindow.headline}</Text>
          <Text style={s.cardMeta}>
            {dotted(ltrText(`${Math.round(home.weatherWindow.minTempC)}–${Math.round(home.weatherWindow.maxTempC)}°C`), home.weatherWindow.city)}
          </Text>
        </Pressable>
      ) : null}

      {/* Ask Compass — chat stays one tap away */}
      <View style={s.askHint}>
        <Sparkles size={12} color={color.mute} />
        <Text style={s.askHintText}>{tr('compass.orAskCompassAnythingBelow')}</Text>
      </View>
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  wrap:            { gap: space.md },
  hero:            { alignItems: 'center', gap: 4, paddingTop: space.lg, paddingBottom: space.sm },
  heroTitle:       { ...t.heading, color: color.ink, textAlign: 'center' },
  heroSub:         { ...t.small, color: color.mute, textAlign: 'center' },
  actionsGrid:     { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, justifyContent: 'center' },
  actionChip:      { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  actionLabel:     { ...t.small, fontWeight: '700', color: color.ink, flexShrink: 1 },
  card:            { backgroundColor: color.paperRaised, borderRadius: radius.lg, borderWidth: 1, borderColor: color.haze, padding: space.lg, gap: 6 },
  sectionTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  sectionTitle:    { ...t.stamp, fontFamily: 'Courier', color: color.signal },
  cardTitle:       { ...t.bodyStrong, color: color.ink },
  cardMeta:        { ...t.small, color: color.mute },
  personLine:      { ...t.small, color: color.ink },
  /** Beside the card's own button and not inside it. */
  cardMenu:        { position: 'absolute', top: space.md, end: space.md, padding: 4 },
  withMenu:        { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  eventRow:        { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: 4 },
  eventTitle:      { ...t.small, fontWeight: '700', color: color.ink },
  eventMeta:       { ...t.small, color: color.mute, fontSize: 10 },
  eventGo:         { ...t.small, fontWeight: '700', color: color.signal },
  askHint:         { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, paddingVertical: space.sm },
  askHintText:     { ...t.small, color: color.mute, flexShrink: 1 },
});

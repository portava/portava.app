/**
 * DailyBriefCard — "Today's Brief" for accepted trip members.
 *
 * Shows: date, summary text, plan preview, open windows, suggestions,
 * meetup opportunities, warnings, quick-action buttons.
 * Expandable/collapsible. Renders access-denied + error states without crashing.
 *
 * Privacy: only shown to accepted members; non-members see a graceful state.
 */
import { leaveHidden, useHiddenChoices } from '../services/hiddenChoices.ts'; import React, { useState, useEffect, useCallback, useMemo, useRef, useSyncExternalStore } from 'react';
import {
  View, Text, Pressable, ActivityIndicator, ScrollView, StyleSheet, AppState,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { AlertTriangle, ChevronDown, ChevronUp, Cloud, CloudRain, RefreshCw, Sun } from 'lucide-react-native';
import { avatar, dot } from '../theme/tokens.ts';
import { brand, corner, voice } from '../theme/brand.ts';
import { SIDE, tripCard } from '../features/trips/shared/tripLook.tsx'; import { useTelegraphPalette } from '../features/telegraph/theme/telegraphTheme.ts';
import { showClock } from '../lib/meetupTime.ts';
import { fetchDailyBrief, refreshDailyBrief, dismissBriefRecommendation, executeBriefAction, briefAccessLost, briefAccessUnreadable } from '../services/intelligence.ts';
import { TelegraphFeedbackMenu } from './TelegraphFeedbackMenu.tsx'; import { TripWishlistPicker, type AddToTripPayload } from './discovery/TripWishlistPicker.tsx'; import { currentDiscoveryScope, onDiscoveryScopeChange } from '../services/discoveryViewerScope.ts'; import { useSession } from '../context/SessionContext.tsx'; import { meetupWallDate } from '../lib/meetupTime.ts'; import { planTimeKind, planTimeText } from '../lib/planTime.ts'; import { spokenValue } from '../lib/spokenValue.ts';

interface BriefAction {
  id: string;
  kind: string;
  params?: { prompt?: string; meetupId?: string; meetupTime?: string; meetupLocation?: string };
}

interface DailyBriefCardProps {
  onQuickAction?: (action: BriefAction) => boolean;
  tripId: string;
  date?: string;
  compact?: boolean;
  onGapDays?: (days: string[], destination: string) => void;
}

type BriefReads = ReturnType<typeof useBriefReads>;
const LOAD_FAILED = "Could not load today's brief";
const NOT_MEMBER = 'Only accepted trip members can do that.';
// Said while an earlier brief stays up; a later successful read clears them.
const NOT_REFRESHED = "Couldn't refresh. This is the brief from before.";
const UNCONFIRMED = "Couldn't confirm your trip access. This is the brief from before.";

type ReaderProps = DailyBriefCardProps & { expanded: boolean; setExpanded: (next: (open: boolean) => boolean) => void };

/** One viewer, trip and day. DailyBriefCard (end of file) mounts a new one when any of them changes. */
function DailyBriefReader({ tripId, date, compact = false, onGapDays, onQuickAction, expanded, setExpanded }: ReaderProps) {
  const reads = useBriefReads(tripId, date, onGapDays);
  const { brief, access, loading, error, refreshing, note, setNote, pending, pendingId, setPendingId } = reads;
  const tone = useChatTone(compact), [toKeep, setToKeep] = useState<AddToTripPayload | null>(null); // the advice a trip is being chosen for
  const load = () => void reads.read('load');
  const handleRefresh = () => void reads.read('refresh');

  async function startAction(action: BriefAction) {
    if (pending.current) return;
    const request = Symbol();
    pending.current = request;
    setPendingId(action.id);
    setNote(null);
    const result = await executeBriefAction(tripId, action.kind);
    if (pending.current !== request) return;
    pending.current = null;
    setPendingId(null);
    if (briefAccessLost(result.status, result.data)) {
      reads.refuse(NOT_MEMBER);
    } else if (!result.ok || result.data?.tripId !== tripId || result.data?.actionId !== action.kind) {
      setNote(result.status === 403 ? NOT_MEMBER : `Couldn't start "${chipLabelForAction(action)}". Try again.`);
    } else if (onQuickAction) {
      if (!onQuickAction(action)) setNote('That action isn’t available right now. Check the trip and try again.');
    } else {
      handleQuickAction(action, tripId);
    }
  }

  if (loading) {
    return (
      <View style={[s.note, s.noteRow, tone?.card]}>
        <ActivityIndicator size="small" color={tone?.ink ?? brand.ink} />
        <Text style={[s.noteText, tone?.words]}>Loading today's brief…</Text>
      </View>
    );
  }

  if (error) {
    return (
      <View style={[s.note, tone?.card]}>
        <Text style={[s.noteText, tone?.words]}>{error}</Text>
        <Pressable accessibilityRole="button" style={({ pressed }) => [s.action, s.onSoft, tone?.button, pressed && s.pressed]} onPress={load}><Text style={[s.actionText, tone?.words]}>Retry</Text></Pressable>
      </View>
    );
  }

  // QA round 2, bug 3. The server emits a "general" brief whose headline is
  // "No active trip right now — here's some travel inspiration…"
  // (api-server/src/lib/dailyBriefEngine.ts) whenever fetchActiveTripForUser
  // finds no trip starting within 3 days — it is never told WHICH trip page the
  // card is mounted on. Inside a specific trip's own detail page that copy flatly
  // contradicts the screen around it, so stay silent instead.
  //
  // Both call sites of this component are trip-scoped (app/trip/[id].tsx and
  // app/trip/chat.tsx), so suppressing here loses nothing. The proper fix is
  // server-side (scope the brief to the viewed tripId), but that needs the L2
  // cache re-keyed first: briefCacheKey is `${userId}:${date}` and the cache
  // table is UNIQUE (user_id, brief_date), so a trip-scoped brief would serve
  // trip A's brief on trip B's page. Left for a deliberate change.
  if (access === 'full' && !note && (!brief || brief.briefType === 'general')) return null; // a member: nothing for this trip today
  if (access !== 'full' || !brief || brief.briefType === 'general') {
    return (
      <View style={[s.note, tone?.card]}>
        <Text style={[s.noteText, tone?.words]}>Today's Brief is only available to accepted trip members.</Text>
        {note ? <Text testID="daily-brief-note" style={[s.warning, tone?.warning]}>{note}</Text> : null}
      </View>
    );
  }

  if (compact) {
    return <CompactBriefCard brief={brief} tripId={tripId} />;
  }

  const events = (brief.suggestions ?? []).filter((x: any) => x.id?.startsWith('rec_event_'));
  const ideas = (brief.suggestions ?? []).filter((x: any) => !x.id?.startsWith('rec_event_'));

  return (
    <View style={s.wrap}>
      {/* Header */}
      <View style={s.header}>
        <Pressable style={s.headerLeft} onPress={() => setExpanded((e) => !e)}
          accessibilityRole="button" accessibilityState={{ expanded }} aria-expanded={expanded}
          accessibilityLabel={[brief.briefType === 'general' ? 'Travel Inspiration' : "Today's Brief", brief.destination].filter(Boolean).join(', ')} accessibilityValue={spokenValue(!brief.destination && formatDate(brief.date))}>
          <Text style={s.headerTitle}>
            {brief.briefType === 'general' ? 'Travel Inspiration' : "Today's Brief"}
          </Text>
          <Text style={s.headerDate}>{[brief.destination, formatDate(brief.date)].filter(Boolean).join(', ')}</Text>
        </Pressable>
        <Pressable style={({ pressed }) => [s.round, pressed && s.pressed]} onPress={handleRefresh} disabled={refreshing}
          testID="daily-brief-refresh" accessibilityRole="button" accessibilityLabel="Refresh today's brief" accessibilityState={{ disabled: refreshing, busy: refreshing }}>
          {refreshing ? <ActivityIndicator size="small" color={brand.ink} /> : <RefreshCw size={20} strokeWidth={2.3} color={brand.ink} />}
        </Pressable>
        {/* The same toggle for touch only: a screen reader already has it on the title. */}
        <Pressable style={({ pressed }) => [s.round, pressed && s.pressed]} onPress={() => setExpanded((e) => !e)} accessible={false} tabIndex={-1} testID="daily-brief-chevron">
          {expanded ? <ChevronUp size={22} strokeWidth={2.3} color={brand.ink} /> : <ChevronDown size={22} strokeWidth={2.3} color={brand.ink} />}
        </Pressable>
      </View>

      {/* Summary */}
      <Text style={s.summary}>{brief.summaryText}</Text>{note ? <Text testID="daily-brief-note" style={s.warning}>{note}</Text> : null}{brief.dismissalsApplied === false ? <Text testID="daily-brief-dismissals-unread" style={s.warning}>Couldn't check what you dismissed today. Something you dismissed may show again.</Text> : null}

      {/* Last-refreshed timestamp + staleness badge */}
      {brief.generatedAt ? (
        <View style={s.generatedAtRow}>
          <Text style={s.generatedAt}>Updated {formatGeneratedAt(brief.generatedAt)}</Text>
          {brief.isStale && (
            <Pressable style={({ pressed }) => [s.stale, pressed && s.pressed]} onPress={handleRefresh} disabled={refreshing} hitSlop={6} accessibilityRole="button">
              <AlertTriangle size={17} strokeWidth={2.3} color={brand.strong} />
              <Text style={s.staleText}>May be outdated. Tap to refresh</Text>
            </Pressable>
          )}
        </View>
      ) : null}

      {/* The weather in words, and day by day only when the trip spans more than 1 day */}
      {brief.weatherSummary || brief.weatherForecasts?.length > 1 ? (
        <View style={s.weather}>
          {brief.weatherSummary ? <WeatherBanner summary={brief.weatherSummary} /> : null}
          {brief.weatherForecasts?.length > 1 ? <WeatherForecastStrip forecasts={brief.weatherForecasts} /> : null}
        </View>
      ) : null}

      {/* Warnings */}
      {brief.warnings?.length > 0 && (
        <View style={s.warningRow}>
          <AlertTriangle size={20} strokeWidth={2.2} color={brand.strong} />
          <Text style={s.warningText}>{friendlyWarning(brief.warnings[0])}</Text>
        </View>
      )}

      {expanded && (
        <>
          {/* Plan preview */}
          {brief.planPreview?.length > 0 && (
            <View style={s.section}>
              <Text accessibilityRole="header" style={s.sectionTitle}>Today's plan</Text>
              {brief.planPreview.map((item: any, at: number) => (
                <PlanRow key={item.id} item={item} last={at === brief.planPreview.length - 1} />
              ))}
            </View>
          )}

          {/* Open windows */}
          {brief.openWindows?.length > 0 && (
            <View style={s.section}>
              <Text accessibilityRole="header" style={s.sectionTitle}>Free time today</Text>
              {brief.openWindows.map((w: any, i: number) => (
                <Text key={i} style={s.free}>{w.label}, <Text style={s.freeHours}>{showClock(w.startTime, 'numeric')} to {showClock(w.endTime, 'numeric')}</Text></Text>
              ))}
            </View>
          )}

          {/* Gap days */}
          {brief.gapDays?.length > 0 && (
            <View style={s.section}>
              <Text accessibilityRole="header" style={s.sectionTitle}>Unplanned days ahead</Text>
              <View style={s.gaps}>
                {brief.gapDays.map((d: string) => <Text key={d} style={s.gap}>{formatShortDate(d)}</Text>)}
              </View>
            </View>
          )}

          {/* Happening nearby — Ticketmaster event suggestions */}
          {events.length > 0 && (
            <View style={s.section}>
              <Text accessibilityRole="header" style={s.sectionTitle}>Happening nearby</Text>
              {events.map((sug: any) => (
                <EventSuggestionRow
                  key={sug.id}
                  suggestion={sug}
                  tripId={tripId}
                  onSave={() => setToKeep(adviceToKeep(sug))}
                  onDismiss={() => {
                    void dismissSuggestion(tripId, sug, reads);
                    /* TM-live COMP-F14: the row goes only once the server has recorded the dismissal */
                  }}
                />
              ))}
            </View>
          )}

          {/* Suggestions (non-event) */}
          {ideas.length > 0 && (
            <View style={s.section}>
              <Text accessibilityRole="header" style={s.sectionTitle}>Suggestions</Text>
              {ideas.map((sug: any) => (
                <SuggestionRow
                  key={sug.id}
                  suggestion={sug}
                  tripId={tripId}
                  onSave={sug.forGapDay ? undefined /* a day without plans, not a place */ : () => setToKeep(adviceToKeep(sug))}
                  onDismiss={() => {
                    void dismissSuggestion(tripId, sug, reads);
                    /* TM-live COMP-F14: the row goes only once the server has recorded the dismissal */
                  }}
                />
              ))}
            </View>
          )}

          {/* Quick actions */}
          {brief.quickActions?.length > 0 ? (
            <View style={s.actionRow}>
              {brief.quickActions.map((action: any, at: number) => (
                <Pressable
                  key={action.id}
                  style={({ pressed }) => [s.action, at === 0 && s.actionFirst, pressed && s.pressed]}
                  accessibilityRole="button"
                  disabled={pendingId !== null}
                  accessibilityLabel={chipLabelForAction(action)} accessibilityState={{ disabled: pendingId !== null, busy: pendingId === action.id }}
                  onPress={() => void startAction(action)} testID={`daily-brief-action-${action.kind}`}
                >
                  {pendingId === action.id && <ActivityIndicator size="small" color={at === 0 ? brand.paper : brand.ink} />}
                  <Text style={[s.actionText, at === 0 && s.actionFirstText]}>{chipLabelForAction(action)}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
        </>
      )}
      <TripWishlistPicker place={toKeep} visible={toKeep !== null} onClose={() => setToKeep(null)} />
    </View>
  );
}

/**
 * Today's Brief for whoever is signed in, on one trip and one day. Any of those
 * changing mounts a new reader, so nothing the old one held or is still waiting
 * for can reach the new one. The viewer is read from the auth event itself,
 * before SessionContext publishes the next account; `sessionRevision` covers
 * the same account signing in again.
 */
const currentViewer = () => currentDiscoveryScope().viewer;
export function DailyBriefCard(props: DailyBriefCardProps) {
  const viewer = useSyncExternalStore(onDiscoveryScopeChange, currentViewer, currentViewer);
  const { userId, sessionRevision } = useSession();
  const [expanded, setExpanded] = useState(!props.compact);
  const reader = JSON.stringify([viewer, userId, sessionRevision, props.tripId, props.date]);
  return <DailyBriefReader key={reader} {...props} expanded={expanded} setExpanded={setExpanded} />;
}

/** What one reader has on screen, and the gap days it has lent the parent. Only `show` replaces a brief. */
function useBriefView(onGapDays: DailyBriefCardProps['onGapDays']) {
  const [brief, setBrief] = useState<any>(null);
  const [access, setAccess] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null); // TM-live COMP-F14: what the last dismiss / action / refresh did NOT do
  const shown = useRef(false);
  const dismissed = useRef(new Map<string, number>()); // suggestion id → last read asked before the server recorded it
  const lent = useRef<(() => void) | null>(null); // takes back the gap days the parent holds from here
  const report = useRef(onGapDays);
  useEffect(() => { report.current = onGapDays; });

  const withdrawGapDays = useCallback(() => {
    lent.current?.();
    lent.current = null;
  }, []);

  const show = useCallback((order: number, nextAccess: string, next: any) => {
    shown.current = !!next;
    setLoading(false);
    setError(null);
    setAccess(nextAccess);
    // A read asked before a dismissal was recorded may still carry that suggestion.
    const kept = next?.suggestions?.filter((x: any) => (dismissed.current.get(x.id) ?? 0) < order);
    setBrief(next && { ...next, suggestions: kept });
    const to = report.current;
    if (!next?.gapDays?.length || !to) { withdrawGapDays(); return; }
    to(next.gapDays, next.destination ?? '');
    lent.current = () => to([], '');
  }, [withdrawGapDays]);

  /** The server recorded this dismissal; `asked` is the last read that cannot know about it. */
  const drop = useCallback((id: string, asked: number) => {
    dismissed.current.set(id, asked);
    setBrief((b: any) => b && { ...b, suggestions: b.suggestions?.filter((x: any) => x.id !== id) });
  }, []);

  const hidden = useHiddenChoices(); const chosen = useMemo(() => brief && { ...brief, suggestions: brief.suggestions && leaveHidden(brief.suggestions, (one: any) => ({ category: one?.category }), hidden) }, [brief, hidden]); return { brief: chosen, access, loading, setLoading, error, setError, note, setNote, shown, show, drop, withdrawGapDays };
}

/** Returns "Updated X h ago" when the brief is ≥ 1 h old, otherwise null. */
function computeAgeLabel(generatedAt: number | undefined): string | null {
  if (!generatedAt) return null;
  const ageHours = (Date.now() - generatedAt) / 3_600_000;
  if (ageHours < 1) return null;
  return `Updated ${Math.floor(ageHours)} h ago`;
}

function CompactBriefCard({ brief, tripId }: { brief: any; tripId: string }) {
  const topSuggestion = brief.suggestions?.[0] ?? null, tone = useChatTone(true);

  // Recompute every minute so the label stays accurate without a re-fetch.
  const [ageLabel, setAgeLabel] = useState<string | null>(() => computeAgeLabel(brief.generatedAt));
  useEffect(() => {
    setAgeLabel(computeAgeLabel(brief.generatedAt));
    const timer = setInterval(() => setAgeLabel(computeAgeLabel(brief.generatedAt)), 60_000);
    return () => clearInterval(timer);
  }, [brief.generatedAt]);

  return (
    <View style={[sc.wrap, tone?.card]}>
      <Text style={[sc.label, tone?.words]} numberOfLines={2}>{brief.summaryText}</Text>
      {brief.planPreview?.[0] && (
        <Text style={[sc.next, tone?.quiet]} numberOfLines={2}>
          {brief.planPreview[0].startsAt && planTimeKind(brief.planPreview[0]) === 'unsettled' ? 'In the plan' : 'Next'}: {brief.planPreview[0].title}
        </Text>
      )}
      {topSuggestion && <Text style={[sc.next, tone?.quiet]} numberOfLines={2}>{topSuggestion.title}</Text>}
      <View style={sc.foot}>
        {ageLabel ? <Text style={[sc.ageLabel, tone?.quiet]}>{ageLabel}</Text> : <View />}
        <Pressable accessibilityRole="button" style={({ pressed }) => [s.action, s.onSoft, sc.btn, tone?.button, pressed && s.pressed]} onPress={() => router.push(`/trip/${tripId}`)}>
          <Text style={[s.actionText, tone?.words]}>Full Brief</Text>
        </Pressable>
      </View>
    </View>
  );
}

function WeatherBanner({ summary }: { summary: string }) {
  const lower = summary.toLowerCase();
  const isRainy = lower.includes('rain') || lower.includes('shower') || lower.includes('thunderstorm');
  const isSunny = lower.includes('sunny') || lower.includes('clear sky');
  const Icon = isRainy ? CloudRain : isSunny ? Sun : Cloud;
  return (
    <View style={s.weatherNow}>
      <Icon size={26} strokeWidth={2.1} color={brand.ink} />
      <Text style={s.weatherText}>{summary}</Text>
    </View>
  );
}

interface ForecastDay {
  date: string;
  weatherCode: number;
  summary: string;
  maxTempC: number;
  minTempC: number;
}

function forecastIcon(code: number): typeof Sun {
  if (code === 0 || code === 1) return Sun;
  if (code >= 51) return CloudRain;
  return Cloud;
}

function shortDay(dateStr: string): string {
  const d = new Date(dateStr + 'T12:00:00Z');
  return d.toLocaleDateString('en', { weekday: 'short' });
}

function WeatherForecastStrip({ forecasts }: { forecasts: ForecastDay[] }) {
  if (forecasts.length === 0) return null;
  return (
    <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} accessibilityLabel="Trip forecast" contentContainerStyle={s.forecastRow}>
      {forecasts.map((f) => {
        const Icon = forecastIcon(f.weatherCode);
        return (
          <View key={f.date} style={s.forecastDay}>
            <Text style={s.forecastDayName}>{shortDay(f.date)}</Text>
            <Icon size={22} strokeWidth={2.1} color={brand.ink} />
            <Text style={s.forecastHigh}>{f.maxTempC}°</Text>
            <Text style={s.forecastLow}>{f.minTempC}°</Text>
          </View>
        );
      })}
    </ScrollView>
  );
}

/** One plan of the day on its line, the hour in large print. */
function PlanRow({ item, last }: { item: any; last: boolean }) {
  const time = formatTime(item);
  return (
    <View style={s.planRow}>
      <View style={s.planLine}>
        <View style={s.planDot} />
        {last ? null : <View style={s.planTrack} />}
      </View>
      <View style={s.planWords}>
        {time ? <Text style={s.planTime}>{time}</Text> : null}
        <Text style={s.planTitle}>{item.title}</Text>
        {item.locationName ? <Text style={s.planLoc}>{item.locationName}</Text> : null}
        {item.warnings?.length > 0 && (
          <View style={s.planWarnRow}>
            <AlertTriangle size={17} strokeWidth={2.2} color={brand.strong} />
            <Text style={s.planWarnText}>{item.warnings.map(friendlyWarning).join(', ')}</Text>
          </View>
        )}
      </View>
    </View>
  );
}

/** An advice names no exact place, so it is kept without one. */
function adviceToKeep(advice: any): AddToTripPayload {
  return { id: String(advice.id ?? advice.title), name: String(advice.title), category: String(advice.category ?? 'place'), type: null, lat: null, lng: null };
}

function EventSuggestionRow({ suggestion, tripId, onDismiss, onSave }: { suggestion: any; tripId: string; onDismiss: () => void; onSave: () => void }) {
  const categoryLabel = suggestion.category === 'nightlife' ? 'Music' : suggestion.category === 'outdoor' ? 'Sports' : 'Event';
  return (
    <View style={s.sugRow}>
      <View style={s.sugWords}>
        <Text style={s.sugTitle}>{suggestion.title}</Text>
        <Text style={s.sugReason}>{suggestion.reason}</Text>
        <Text style={s.sugMeta}>{[categoryLabel, suggestion.estimatedTime, suggestion.priceLevel].filter(Boolean).join(', ')}</Text>
      </View>
      <TelegraphFeedbackMenu
        recommendationId={suggestion.id}
        category={suggestion.category} hideable={{ category: suggestion.category }}
        tripId={tripId}
        onDismiss={onDismiss}
        onSave={onSave}
      />
    </View>
  );
}

function SuggestionRow({ suggestion, tripId, onDismiss, onSave }: { suggestion: any; tripId: string; onDismiss: () => void; onSave?: () => void }) {
  return (
    <View style={s.sugRow}>
      <View style={s.sugWords}>
        <Text style={s.sugTitle}>{suggestion.title}</Text>
        <Text style={s.sugReason}>{suggestion.reason}</Text>
        <Text style={s.sugMeta}>{[suggestion.forGapDay && `For ${formatShortDate(suggestion.forGapDay)}`, suggestion.estimatedTime, suggestion.priceLevel].filter(Boolean).join(', ')}</Text>
      </View>
      <TelegraphFeedbackMenu
        recommendationId={suggestion.id}
        category={suggestion.category} hideable={{ category: suggestion.category }}
        tripId={tripId}
        onDismiss={onDismiss}
        onSave={onSave}
      />
    </View>
  );
}

/**
 * Returns a concise, descriptive label for a quick-action chip.
 *
 * For meal-nudge chips (those with params.meetupTime), the meal label is
 * derived from the meetup's scheduled hour so it always matches context:
 *   07–10 → breakfast, 11–13 → lunch, 17+ → dinner.
 *
 * Other kinds are mapped to short, human-readable labels.
 * Falls back to the server-provided action.label for anything unrecognised.
 */
function chipLabelForAction(action: any): string {
  // Meal nudge — derive from the meetup's scheduled hour
  const start = meetupWallDate(action.params?.meetupTime); if (start) {
    const h = start.getHours();
    if (h >= 7 && h < 11) return 'Find breakfast nearby';
    if (h >= 11 && h < 14) return 'Find lunch spot';
    if (h >= 17) return 'Find dinner option';
  }
  // Specific action kinds → fixed descriptive labels
  switch (action.kind) {
    case 'view_plan':     return 'View plan';
    case 'create_meetup': return 'Plan a meetup';
    case 'add_to_plan':   return 'Add to trip plan';
    case 'open_poll':     return 'See the poll';
  }
  // Fall back to server-provided label (e.g. "Fill free time", "Plan today", "Ask Telegraph")
  return action.label ?? 'Quick action';
}

function handleQuickAction(action: any, tripId: string) {
  switch (action.kind) {
    case 'view_plan':
      router.push(`/trip/${tripId}`);
      break;
    case 'ask_telegraph': {
      // Navigate to trip detail — ConciergeCommandBar lives there.
      // Pass the prompt and any structured meetup context as search params so
      // the bar pre-fills the text and Telegraph receives location/time context.
      if (!action.params?.prompt) {
        router.push(`/trip/${tripId}`);
        break;
      }
      const params = new URLSearchParams({
        telegraphPrompt: action.params.prompt,
      });
      if (action.params?.meetupId) {
        params.set('telegraphMeetupId', action.params.meetupId);
        if (action.params?.meetupTime) params.set('telegraphMeetupTime', action.params.meetupTime);
        if (action.params?.meetupLocation) params.set('telegraphMeetupLocation', action.params.meetupLocation);
      }
      router.push(`/trip/${tripId}?${params.toString()}`);
      break;
    }
    case 'add_to_plan':
      router.push(`/trip/${tripId}`);
      break;
    case 'create_meetup':
      // Navigate to meetup creation if the route exists; fall back to trip detail.
      router.push(`/trip/${tripId}`);
      break;
    case 'open_poll':
      router.push(`/trip/${tripId}`);
      break;
    default:
      router.push(`/trip/${tripId}`);
  }
}

function formatGeneratedAt(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  const isToday = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
  return isToday ? time : `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${time}`;
}

function formatDate(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso + 'T00:00:00');
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
}

function formatShortDate(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso + 'T00:00:00Z');
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** The hour as the plan shows it. Null for a date without an hour. */
function formatTime(item: any): string | null {
  return planTimeText(item, 'numeric');
}

function friendlyWarning(w: string): string {
  const map: Record<string, string> = {
    time_overlap: 'Schedule conflict detected',
    cancelled_meetup: 'A meetup was cancelled',
    free_window_unplanned: 'Your day has unplanned windows',
    late_addition: 'Something was added late. Check your plan',
  };
  return map[w] ?? w;
}

const s = StyleSheet.create({
  wrap: { marginTop: 18 },
  note: { ...tripCard.wrap, paddingVertical: 20, paddingHorizontal: 20, gap: 12 },
  noteRow: { flexDirection: 'row', alignItems: 'center' },
  noteText: { ...tripCard.body, flexShrink: 1 },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: SIDE },
  headerLeft: { flex: 1 },
  headerTitle: { ...voice.section, color: brand.ink },
  headerDate: { ...tripCard.detail, marginTop: 1 },
  round: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  summary: { fontSize: 22, lineHeight: 30, fontWeight: '600', letterSpacing: -0.55, color: brand.ink, paddingHorizontal: SIDE, marginTop: 14 },
  generatedAtRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 14, rowGap: 6, paddingHorizontal: SIDE, marginTop: 8 },
  generatedAt: { fontSize: 14, lineHeight: 19, fontVariant: ['tabular-nums'], color: brand.secondary },
  stale: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 36 },
  staleText: { ...tripCard.link, color: brand.strong, flexShrink: 1 },
  warning: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: brand.strong, paddingHorizontal: SIDE, marginTop: 8 },
  weather: { ...tripCard.wrap, marginTop: 20, paddingVertical: 20, gap: 18 },
  weatherNow: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20 },
  weatherText: { ...tripCard.title, flex: 1 },
  forecastRow: { flexGrow: 1, justifyContent: 'space-between', gap: 8, paddingHorizontal: 20 },
  forecastDay: { alignItems: 'center', gap: 6, minWidth: 48 },
  forecastDayName: { fontSize: 14, lineHeight: 18, fontWeight: '600', letterSpacing: -0.15, color: brand.secondary },
  forecastHigh: { ...voice.card, color: brand.ink },
  forecastLow: { fontSize: 14, lineHeight: 18, fontWeight: '600', color: brand.secondary },
  warningRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: SIDE, marginTop: 18 },
  warningText: { ...tripCard.title, flex: 1 },
  section: { paddingHorizontal: SIDE, marginTop: 30 },
  sectionTitle: { ...voice.card, color: brand.ink, marginBottom: 10 },
  free: { ...tripCard.body, marginTop: 2 },
  freeHours: { fontWeight: '800', fontVariant: ['tabular-nums'] },
  planRow: { flexDirection: 'row', gap: 16 },
  planLine: { width: dot.s12, alignItems: 'center' },
  planDot: { width: dot.s12, height: dot.s12, borderRadius: dot.s12 / 2, backgroundColor: brand.orange, marginTop: 6 },
  planTrack: { flex: 1, width: 2, borderRadius: 1, backgroundColor: brand.line, marginTop: 6 },
  planWords: { flex: 1, paddingBottom: 20 },
  planTime: { ...voice.card, fontVariant: ['tabular-nums'], color: brand.ink },
  planTitle: { ...tripCard.title, marginTop: 2 },
  planLoc: { ...tripCard.detail, marginTop: 1 },
  planWarnRow: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 6 },
  planWarnText: { ...tripCard.detail, marginTop: 0, color: brand.strong, fontWeight: '600', flex: 1 },
  gaps: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  gap: { overflow: 'hidden', borderRadius: 18, paddingHorizontal: 14, paddingVertical: 8, backgroundColor: brand.tint, fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  sugRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingVertical: 14, borderTopWidth: 1, borderTopColor: brand.line },
  sugWords: { flex: 1 },
  sugTitle: tripCard.title,
  sugReason: { ...tripCard.body, marginTop: 2 },
  sugMeta: tripCard.detail,
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: SIDE, marginTop: 22 },
  action: { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', minHeight: 48, borderRadius: 24, paddingHorizontal: 18, paddingVertical: 12, backgroundColor: brand.soft },
  onSoft: { backgroundColor: brand.paper },
  actionFirst: { backgroundColor: brand.ink },
  actionText: { ...voice.button, color: brand.ink, flexShrink: 1 },
  actionFirstText: { color: brand.paper },
});

/** Over the messages of the trip's chat. */
const sc = StyleSheet.create({
  wrap: { marginHorizontal: 12, marginTop: 10, padding: 16, borderRadius: corner.tile, backgroundColor: brand.soft },
  label: { ...tripCard.title, fontSize: 16, lineHeight: 21 },
  next: tripCard.detail,
  foot: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 10 },
  ageLabel: { fontSize: 14, lineHeight: 19, color: brand.secondary, flexShrink: 1 },
  btn: { minHeight: 44 },
});

/* ── TM-live (WP-11, COMP-F14): dismiss and act go through the server ────────
 * A dismissal leaves the card only once POST /daily-brief/dismiss/:id has
 * recorded it; the server then drops it from every brief served that day. A
 * quick action runs POST /daily-brief/actions/:kind (the route validates the
 * action KIND and the caller's membership) and only then navigates — a refused
 * or unreachable action says so instead of pretending to have happened.
 */
async function dismissSuggestion(tripId: string, sug: any, reads: BriefReads): Promise<void> {
  const visit = reads.visit.current;
  if (!visit || !reads.shown.current) return; // the menu can answer after the card has gone or been refused
  const r = await dismissBriefRecommendation(tripId, sug.id, sug.category);
  if (reads.visit.current !== visit) return;
  if (briefAccessLost(r.status, r.data)) { reads.refuse(NOT_MEMBER); return; }
  if (!r.ok) { reads.setNote(`Couldn't dismiss "${sug.title ?? 'that'}". Try again.`); return; }
  reads.setNote(null);
  reads.drop(sug.id, reads.asked.current);
}

/**
 * Every read of one brief, and what its answer may change.
 *
 * ORDER   each read takes a number when it is asked. An answer applies only if
 *         no later read has been applied, so the newest valid one survives
 *         whatever order the replies land in. A failed read applies nothing.
 * VISIT   leaving the screen, and losing access, end the visit. Reads, actions
 *         and dismissals begun in an ended visit change nothing.
 * ACCESS  a refusal removes the brief, its note and the gap days it gave the
 *         parent. An unreadable membership or a failed request is not a refusal:
 *         the brief on screen stays, and a first load offers Retry.
 */
/**
 * The server writes one brief a day, for the trip the person is on. On the page of another trip it is somebody else's:
 * its place, its free days and its buttons, which would act on the trip of the page.
 */
function briefOfTrip<B extends { activeTripId?: string | null }>(brief: B | null | undefined, tripId: string): B | null {
  return brief && (!brief.activeTripId || brief.activeTripId === tripId) ? brief : null;
}

function useBriefReads(tripId: string, date: string | undefined, onGapDays: DailyBriefCardProps['onGapDays']) {
  const view = useBriefView(onGapDays);
  const { setLoading, setError, setNote, shown, show, withdrawGapDays } = view;
  const [refreshing, setRefreshing] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);

  const pending = useRef<symbol | null>(null); // the quick action awaiting its receipt
  const visit = useRef<object | null>({}); // null once the screen is left
  const asked = useRef(0);
  const applied = useRef(0);
  const waiting = useRef(0);

  const endVisit = useCallback((next: object | null) => {
    visit.current = next;
    waiting.current = 0;
    pending.current = null;
    setPendingId(null);
    setRefreshing(false);
  }, []);

  /** The server said this viewer is no longer a member. */
  const refuse = useCallback((why: string | null) => {
    endVisit({});
    applied.current = ++asked.current;
    show(applied.current, 'access_denied', null);
    setNote(why);
  }, [endVisit, show, setNote]);

  const read = useCallback(async function ask(kind: 'load' | 'refresh' | 'foreground'): Promise<void> {
    const mine = visit.current;
    if (!mine) return;
    const order = ++asked.current;
    waiting.current += 1;
    if (kind === 'load') { setLoading(true); setError(null); } else setRefreshing(true);
    const res = kind === 'refresh' ? await refreshDailyBrief(tripId, date) : await fetchDailyBrief(tripId, date);
    if (visit.current !== mine) return;
    waiting.current -= 1;
    setRefreshing(waiting.current > 0);

    if (briefAccessLost(res.ok ? 200 : undefined, res.data)) {
      // A later read already succeeded, or one is still out: ask once more to settle it.
      if (order < applied.current) { void ask('foreground'); return; }
      const others = waiting.current > 0;
      refuse(null);
      if (others) void ask('foreground');
      return;
    }
    if (order < applied.current) return;
    if (res.ok && res.data?.access === 'full') {
      applied.current = order;
      show(order, 'full', briefOfTrip(res.data.brief, tripId));
      setNote((n) => (kind === 'refresh' || n === NOT_REFRESHED || n === UNCONFIRMED ? null : n));
      return;
    }
    if (applied.current === 0) { // nothing to keep; another read may still answer
      if (waiting.current === 0) { setLoading(false); setError(LOAD_FAILED); }
    } else if (shown.current) {
      if (briefAccessUnreadable(res.data)) setNote(UNCONFIRMED);
      else if (kind === 'refresh') setNote(NOT_REFRESHED); // a failed refresh is said, not silent
    }
  }, [tripId, date, show, shown, refuse, setLoading, setError, setNote]);

  useEffect(() => {
    visit.current ??= {};
    void read('load');
    return () => {
      endVisit(null);
      withdrawGapDays();
    };
  }, [read, endVisit, withdrawGapDays]);

  // Leaving ends the visit; coming back asks again, because access may have gone meanwhile.
  useFocusEffect(useCallback(() => {
    if (!visit.current) {
      visit.current = {};
      void read(applied.current === 0 ? 'load' : 'foreground');
    }
    return () => endVisit(null);
  }, [read, endVisit]));

  // Re-fetch silently when the app returns to the foreground so users always
  // see a fresh brief rather than a stale card from hours ago. This is the GET,
  // so server caching is respected; a refresh POSTs and forces regeneration.
  useEffect(() => {
    let previous = AppState.currentState;
    const sub = AppState.addEventListener('change', (next) => {
      const was = previous;
      previous = next;
      if (next === 'background') {
        pending.current = null;
        setPendingId(null);
      }
      if ((was === 'background' || was === 'inactive') && next === 'active') void read('foreground');
    });
    return () => sub.remove();
  }, [read]);

  return { ...view, refreshing, pending, pendingId, setPendingId, visit, asked, read, refuse };
}

/** The short form lies in a chat, which follows the scheme of the phone. On paper it keeps its own colours. */
function useChatTone(inChat: boolean) {
  const p = useTelegraphPalette();
  if (!inChat || p.scheme !== 'dark') return undefined;
  return {
    ink: p.recvText, card: { backgroundColor: p.soft }, words: { color: p.recvText }, quiet: { color: p.mute },
    warning: { color: p.attentionText }, button: { backgroundColor: p.haze },
  };
}

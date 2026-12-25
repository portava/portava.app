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
import { Zap, ChevronDown, ChevronUp, Clock, AlertTriangle, Calendar, Sparkles, RefreshCw, Ticket, Cloud, CloudRain, Sun, MapPin, Globe } from 'lucide-react-native';
import { color, space, radius, type as t, icon, dot} from '../theme/tokens.ts';
import { showClock } from '../lib/meetupTime.ts';
import { fetchDailyBrief, refreshDailyBrief, dismissBriefRecommendation, executeBriefAction, briefAccessLost, briefAccessUnreadable } from '../services/intelligence.ts';
import { TelegraphFeedbackMenu } from './TelegraphFeedbackMenu.tsx'; import { TripWishlistPicker, type AddToTripPayload } from './discovery/TripWishlistPicker.tsx'; import { currentDiscoveryScope, onDiscoveryScopeChange } from '../services/discoveryViewerScope.ts'; import { useSession } from '../context/SessionContext.tsx'; import { meetupWallDate } from '../lib/meetupTime.ts'; import { planTimeKind, planTimeText } from '../lib/planTime.ts'; import { appLocale, codeLabel, formatDate as dateText, formatTime as timeText, formatAgo, formatDecimal, joinDateTime, tr } from '../i18n/index.ts'; import { clauses, dotted, fromTo } from '../lib/inLine.ts'; import { shownName } from '../lib/location/shownPlace.ts';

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
const LOAD_FAILED = tr('compass.couldNotLoadTodaysBrief');
const NOT_MEMBER = tr('compass.onlyAcceptedTripMembersCanDo');
// Said while an earlier brief stays up; a later successful read clears them.
const NOT_REFRESHED = tr('compass.couldntRefreshBriefFromBefore');
const UNCONFIRMED = tr('compass.couldntConfirmTripAccessBriefFromBefore');

type ReaderProps = DailyBriefCardProps & { expanded: boolean; setExpanded: (next: (open: boolean) => boolean) => void };

/** One viewer, trip and day. DailyBriefCard (end of file) mounts a new one when any of them changes. */
function DailyBriefReader({ tripId, date, compact = false, onGapDays, onQuickAction, expanded, setExpanded }: ReaderProps) {
  const reads = useBriefReads(tripId, date, onGapDays);
  const { brief, access, loading, error, refreshing, note, setNote, pending, pendingId, setPendingId } = reads;
  const [toKeep, setToKeep] = useState<AddToTripPayload | null>(null); // the advice a trip is being chosen for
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
      setNote(result.status === 403 ? NOT_MEMBER : tr('compass.couldntStartTryAgain', { chipLabelForAction: chipLabelForAction(action) }));
    } else if (onQuickAction) {
      if (!onQuickAction(action)) setNote(tr('compass.thatActionIsntAvailableRightNowCheck'));
    } else {
      handleQuickAction(action, tripId);
    }
  }

  if (loading) {
    return (
      <View style={s.wrap}>
        <View style={s.loadRow}>
          <ActivityIndicator size="small" color={color.signal} />
          <Text style={s.loadText}>{tr('compass.loadingTodaysBrief')}</Text>
        </View>
      </View>
    );
  }

  if (error) {
    return (
      <View style={s.wrap}>
        <Text style={s.errorText}>{error}</Text>
        <Pressable style={s.retryBtn} onPress={load}><Text style={s.retryText}>{tr('common.retry')}</Text></Pressable>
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
  if (access !== 'full' || !brief || brief.briefType === 'general') {
    return (
      <View style={s.wrap}>
        <View style={s.deniedRow}>
          <Zap size={13} color={color.mute} />
          <Text style={s.deniedText}>{tr('compass.todaysBriefOnlyAvailableAcceptedTrip')}</Text>
        </View>
        {note ? <Text testID="daily-brief-note" style={s.warningText}>{note}</Text> : null}
      </View>
    );
  }

  if (compact) {
    return <CompactBriefCard brief={brief} tripId={tripId} />;
  }

  return (
    <View style={s.wrap}>
      {/* Header */}
      <View style={s.header}>
        <Pressable style={s.headerLeft} onPress={() => setExpanded((e) => !e)}
          accessibilityRole="button" accessibilityState={{ expanded }}
          accessibilityLabel={brief.destination ? tr('compass.todaysBrief', { destination: brief.destination }) : tr('compass.todaysBrief2')}>
          <View style={s.icon}>
            {brief.briefType === 'general'
              ? <Globe size={13} color={color.signal} />
              : <Zap size={13} color={color.signal} fill={color.signal} />}
          </View>
          <View style={{ flexShrink: 1 }}>
            <Text style={s.headerTitle}>
              {brief.briefType === 'general' ? tr('compass.travelInspiration') : tr('compass.todaysBrief2')}
            </Text>
            {brief.destination
              ? (
                <View style={s.destRow}>
                  <MapPin size={9} color={color.signal} />
                  <Text style={s.destText}>{brief.destination}</Text>
                </View>
              )
              : <Text style={s.headerDate}>{formatDate(brief.date)}</Text>}
          </View>
        </Pressable>
        <View style={s.headerRight}>
          <Pressable style={s.refreshBtn} onPress={handleRefresh} hitSlop={8} disabled={refreshing}
            testID="daily-brief-refresh" accessibilityRole="button" accessibilityLabel={tr('compass.refreshTodaysBrief')} accessibilityState={{ disabled: refreshing, busy: refreshing }}>
            <RefreshCw size={13} color={refreshing ? color.signal : color.mute} />
          </Pressable>
          {/* The same toggle for touch only: a screen reader already has it on the title. */}
          <Pressable onPress={() => setExpanded((e) => !e)} hitSlop={8} accessible={false} testID="daily-brief-chevron">
            {expanded ? <ChevronUp size={16} color={color.mute} /> : <ChevronDown size={16} color={color.mute} />}
          </Pressable>
        </View>
      </View>

      {/* Destination date row (when destination shown in header) */}
      {brief.destination && (
        <Text style={s.headerDateSub}>{formatDate(brief.date)}</Text>
      )}

      {/* Last-refreshed timestamp + staleness badge */}
      {brief.generatedAt ? (
        <View style={s.generatedAtRow}>
          <Text style={s.generatedAt}>{tr('compass.updated', { generatedAt: formatGeneratedAt(brief.generatedAt) })}</Text>
          {brief.isStale && (
            <Pressable style={s.staleBadge} onPress={handleRefresh} disabled={refreshing} hitSlop={6} accessibilityRole="button">
              <AlertTriangle size={10} color="#92400E" />
              <Text style={s.staleBadgeText}>{tr('compass.mayOutdatedTapRefresh')}</Text>
            </Pressable>
          )}
        </View>
      ) : null}

      {/* Summary */}
      <Text style={s.summary}>{brief.summaryText}</Text>{note ? <Text testID="daily-brief-note" style={s.warningText}>{note}</Text> : null}{brief.dismissalsApplied === false ? <Text testID="daily-brief-dismissals-unread" style={s.warningText}>{tr('compass.couldntCheckWhatDismissedTodaySomething')}</Text> : null}

      {/* Weather banner */}
      {brief.weatherSummary ? <WeatherBanner summary={brief.weatherSummary} text={brief.weather_text} /> : null}

      {/* Multi-day forecast strip — only when the trip spans more than 1 day */}
      {brief.weatherForecasts?.length > 1 ? (
        <WeatherForecastStrip forecasts={brief.weatherForecasts} />
      ) : null}

      {/* Warnings */}
      {brief.warnings?.length > 0 && (
        <View style={s.warningRow}>
          <AlertTriangle size={12} color={color.warn} />
          <Text style={s.warningText}>{friendlyWarning(brief.warnings[0])}</Text>
        </View>
      )}

      {expanded && (
        <>
          {/* Open windows */}
          {brief.openWindows?.length > 0 && (
            <View style={s.section}>
              <Text style={s.sectionLabel}>{tr('compass.freeTimeToday')}</Text>
              <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chipRow}>
                {brief.openWindows.map((w: any, i: number) => (
                  <View key={i} style={s.chip}>
                    <Clock size={10} color={color.deep} />
                    <Text style={s.chipText}>{dotted(w.label, fromTo(showClock(w.startTime, 'numeric'), showClock(w.endTime, 'numeric')))}</Text>
                  </View>
                ))}
              </ScrollView>
            </View>
          )}

          {/* Plan preview */}
          {brief.planPreview?.length > 0 && (
            <View style={s.section}>
              <Text style={s.sectionLabel}>{tr('compass.todaysPlan')}</Text>
              {brief.planPreview.map((item: any) => (
                <PlanRow key={item.id} item={item} />
              ))}
            </View>
          )}

          {/* Gap days */}
          {brief.gapDays?.length > 0 && (
            <View style={s.section}>
              <Text style={s.sectionLabel}>{tr('compass.unplannedDaysAhead')}</Text>
              <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chipRow}>
                {brief.gapDays.map((d: string) => (
                  <View key={d} style={s.gapChip}>
                    <Calendar size={10} color={color.signal} />
                    <Text style={s.gapChipText}>{formatShortDate(d)}</Text>
                  </View>
                ))}
              </ScrollView>
            </View>
          )}

          {/* Happening nearby — Ticketmaster event suggestions */}
          {(brief.suggestions?.filter((s: any) => s.id?.startsWith('rec_event_')).length > 0) && (
            <View style={s.section}>
              <Text style={s.sectionLabel}>{tr('compass.happeningNearby')}</Text>
              {brief.suggestions
                .filter((s: any) => s.id?.startsWith('rec_event_'))
                .map((sug: any) => (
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
          {(brief.suggestions?.filter((s: any) => !s.id?.startsWith('rec_event_')).length > 0) && (
            <View style={s.section}>
              <Text style={s.sectionLabel}>{tr('compass.suggestions')}</Text>
              {brief.suggestions
                .filter((s: any) => !s.id?.startsWith('rec_event_'))
                .map((sug: any) => (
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
          <View style={s.actionRow}>
            {brief.quickActions?.map((action: any) => (
              <Pressable
                key={action.id}
                style={s.actionBtn}
                accessibilityRole="button"
                disabled={pendingId !== null}
                accessibilityState={{ disabled: pendingId !== null, busy: pendingId === action.id }}
                onPress={() => void startAction(action)} testID={`daily-brief-action-${action.kind}`}
              >
                {pendingId === action.id && <ActivityIndicator size="small" color={color.signal} />}
                <Text style={s.actionText}>{chipLabelForAction(action)}</Text>
              </Pressable>
            ))}
          </View>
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
  return tr('compass.updated2', { ago: formatAgo(Math.floor(ageHours), 'hour', 'short') });
}

function CompactBriefCard({ brief, tripId }: { brief: any; tripId: string }) {
  const topSuggestion = brief.suggestions?.[0] ?? null;

  // Recompute every minute so the label stays accurate without a re-fetch.
  const [ageLabel, setAgeLabel] = useState<string | null>(() => computeAgeLabel(brief.generatedAt));
  useEffect(() => {
    setAgeLabel(computeAgeLabel(brief.generatedAt));
    const timer = setInterval(() => setAgeLabel(computeAgeLabel(brief.generatedAt)), 60_000);
    return () => clearInterval(timer);
  }, [brief.generatedAt]);

  return (
    <View style={sc.wrap}>
      <View style={sc.row}>
        <Zap size={11} color={color.signal} fill={color.signal} />
        <Text style={sc.label} numberOfLines={1}>{brief.summaryText}</Text>
      </View>
      {brief.planPreview?.[0] && (
        <Text style={sc.next} numberOfLines={1}>
          {tr(brief.planPreview[0].startsAt && planTimeKind(brief.planPreview[0]) === 'unsettled' ? 'compass.inThePlan' : 'compass.next', { title: shownName(brief.planPreview[0].title) })}
        </Text>
      )}
      {topSuggestion && (
        <View style={sc.sugRow}>
          <Sparkles size={10} color={color.signal} />
          <Text style={sc.sugText} numberOfLines={1}>{topSuggestion.title}</Text>
        </View>
      )}
      {ageLabel && <Text style={sc.ageLabel}>{ageLabel}</Text>}
      <Pressable style={sc.btn} onPress={() => router.push(`/trip/${tripId}`)}>
        <Text style={sc.btnText}>{tr('compass.fullBrief')}</Text>
      </Pressable>
    </View>
  );
}

function WeatherBanner({ summary, text }: { summary: string; /** The same in the reader's language; the icon goes by the English words. */ text?: string }) {
  const lower = summary.toLowerCase();
  const isRainy = lower.includes('rain') || lower.includes('shower') || lower.includes('thunderstorm');
  const isSunny = lower.includes('sunny') || lower.includes('clear sky');
  const bgColor = isRainy ? '#E3F2FD' : isSunny ? '#FFF8E1' : '#EFF6FF';
  const iconColor = isRainy ? '#1565C0' : isSunny ? '#F59E0B' : '#3B82F6';
  const Icon = isRainy ? CloudRain : isSunny ? Sun : Cloud;
  return (
    <View style={[s.weatherBanner, { backgroundColor: bgColor }]}>
      <Icon size={12} color={iconColor} />
      <Text style={[s.weatherText, { color: iconColor }]} numberOfLines={2}>{text ?? summary}</Text>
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

function forecastIconColor(code: number): string {
  if (code === 0 || code === 1) return '#F59E0B';
  if (code >= 51) return '#1565C0';
  return '#3B82F6';
}

function shortDay(dateStr: string): string {
  const d = new Date(dateStr + 'T12:00:00Z');
  return dateText(d, { weekday: 'short' });
}

function WeatherForecastStrip({ forecasts }: { forecasts: ForecastDay[] }) {
  if (forecasts.length === 0) return null;
  return (
    <View style={s.forecastWrap}>
      <Text style={s.forecastLabel}>{tr('compass.tripForecast')}</Text>
      <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.forecastRow}>
        {forecasts.map((f) => {
          const Icon = forecastIcon(f.weatherCode);
          const iconColor = forecastIconColor(f.weatherCode);
          return (
            <View key={f.date} style={s.forecastDay}>
              <Text style={s.forecastDayName}>{shortDay(f.date)}</Text>
              <Icon size={16} color={iconColor} />
              <Text style={s.forecastHigh}>{formatDecimal(f.maxTempC)}°</Text>
              <Text style={s.forecastLow}>{formatDecimal(f.minTempC)}°</Text>
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

function PlanRow({ item }: { item: any }) {
  return (
    <View style={s.planRow}>
      <View style={s.planDot} />
      <View style={{ flex: 1 }}>
        <Text style={s.planTitle} numberOfLines={1}>{shownName(item.title)}</Text>
        {formatTime(item) && <Text style={s.planTime}>{formatTime(item)}</Text>}
        {item.locationName && <Text style={s.planLoc} numberOfLines={1}>{item.locationName}</Text>}
        {item.warnings?.length > 0 && (
          <View style={s.planWarnRow}>
            <AlertTriangle size={10} color={color.warn} />
            <Text style={s.planWarnText}>{clauses(item.warnings.map(friendlyWarning))}</Text>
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
  const categoryLabel = codeLabel(suggestion.category === 'nightlife' ? 'music' : suggestion.category === 'outdoor' ? 'sports' : 'event');
  return (
    <View style={s.eventRow}>
      <View style={s.eventIconCol}>
        <Ticket size={14} color={color.signal} />
      </View>
      <View style={{ flex: 1 }}>
        <View style={s.eventTitleRow}>
          <Text style={s.eventTitle} numberOfLines={1}>{suggestion.title}</Text>
          <View style={s.eventBadge}>
            <Text style={s.eventBadgeText}>{categoryLabel.toUpperCase()}</Text>
          </View>
        </View>
        <Text style={s.eventReason} numberOfLines={2}>{suggestion.reason}</Text>
        <Text style={s.eventMeta}>{dotted(suggestion.estimatedTime, suggestion.priceLevel)}</Text>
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
      <View style={{ flex: 1 }}>
        {suggestion.forGapDay && (
          <View style={s.gapDayBadge}>
            <Calendar size={9} color={color.signal} />
            <Text style={s.gapDayBadgeText}>{formatShortDate(suggestion.forGapDay)}</Text>
          </View>
        )}
        <View style={s.sugTitleRow}>
          <Sparkles size={12} color={color.signal} />
          <Text style={s.sugTitle} numberOfLines={1}>{suggestion.title}</Text>
          <Text style={s.sugPrice}>{suggestion.priceLevel}</Text>
        </View>
        <Text style={s.sugReason} numberOfLines={2}>{suggestion.reason}</Text>
        <Text style={s.sugTime}>{suggestion.estimatedTime}</Text>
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
    if (h >= 7 && h < 11) return tr('compass.findBreakfastNearby');
    if (h >= 11 && h < 14) return tr('compass.findLunchSpot');
    if (h >= 17) return tr('compass.findDinnerOption');
  }
  // Specific action kinds → fixed descriptive labels
  switch (action.kind) {
    case 'view_plan':     return tr('compass.viewPlan');
    case 'create_meetup': return tr('compass.planAMeetup');
    case 'add_to_plan':   return tr('compass.addToTripPlan');
    case 'open_poll':     return tr('compass.seeThePoll');
  }
  // Fall back to server-provided label (e.g. "Fill free time", "Plan today", "Ask Telegraph")
  return action.label ?? tr('compass.quickAction');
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
  const time = timeText(d);
  const day = dateText(d, { month: 'short', day: 'numeric' }); return isToday ? time : appLocale() === 'en' ? `${day} ${time}` : joinDateTime(day, time);
}

function formatDate(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso + 'T00:00:00');
  return dateText(d, { weekday: 'long', month: 'short', day: 'numeric' });
}

function formatShortDate(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso + 'T00:00:00Z');
  return dateText(d, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** The hour as the plan shows it. Null for a date without an hour. */
function formatTime(item: any): string | null {
  return planTimeText(item, 'numeric');
}

function friendlyWarning(w: string): string {
  const map: Record<string, string> = {
    time_overlap: tr('compass.scheduleConflictDetected'),
    cancelled_meetup: tr('compass.aMeetupWasCancelled'),
    free_window_unplanned: tr('compass.yourDayHasUnplannedWindows'),
    late_addition: tr('compass.itemAddedLateCheckPlan'),
  };
  return map[w] ?? w;
}

const s = StyleSheet.create({
  wrap: { backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, marginHorizontal: space.lg, marginTop: space.xl, overflow: 'hidden' },
  loadRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.lg },
  loadText: { ...t.small, color: color.mute, flexShrink: 1 },
  errorText: { ...t.small, color: color.signal, padding: space.lg },
  retryBtn: { paddingHorizontal: space.lg, paddingBottom: space.md },
  retryText: { ...t.small, color: color.signal, fontWeight: '700' },
  deniedRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.lg },
  deniedText: { ...t.small, color: color.mute, flex: 1, lineHeight: 17 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: space.lg, borderBottomWidth: 1, borderBottomColor: color.haze },
  headerLeft: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.md },
  icon: { width: icon.s26, height: icon.s26, borderRadius: icon.s26 / 2, backgroundColor: '#FFF0EE', alignItems: 'center', justifyContent: 'center' },
  headerTitle: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  headerDate: { ...t.small, color: color.mute, fontSize: 11 },
  headerDateSub: { ...t.small, color: color.mute, fontSize: 11, paddingHorizontal: space.lg, paddingTop: 4 },
  generatedAtRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.sm, paddingHorizontal: space.lg, paddingTop: 2, paddingBottom: space.sm },
  generatedAt: { ...t.small, color: color.mute, fontSize: 10 },
  staleBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#FEF3C7', borderWidth: 1, borderColor: '#FCD34D', borderRadius: radius.pill, paddingHorizontal: 7, paddingVertical: 3 },
  staleBadgeText: { ...t.small, color: '#92400E', fontSize: 10, fontWeight: '600', flexShrink: 1 },
  destRow: { flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 1 },
  destText: { ...t.small, color: color.signal, fontSize: 11 },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  refreshBtn: { padding: 4 },
  summary: { ...t.body, color: color.ink, fontSize: 13, lineHeight: 18, padding: space.lg, paddingBottom: space.sm },
  weatherBanner: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, paddingHorizontal: space.lg, paddingVertical: 7 },
  weatherText: { ...t.small, fontSize: 11, lineHeight: 16, flex: 1 },
  warningRow: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#FFF8E1', paddingHorizontal: space.lg, paddingVertical: 6 },
  warningText: { ...t.small, color: color.warn, fontSize: 11, flex: 1 },
  section: { paddingHorizontal: space.lg, paddingTop: space.md },
  sectionLabel: { ...t.stamp, fontFamily: 'Courier', color: color.mute, fontSize: 10, letterSpacing: 0.8, marginBottom: space.sm },
  chipRow: { gap: space.sm, paddingBottom: space.sm },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#E8F0F2', paddingHorizontal: space.md, paddingVertical: 5, borderRadius: radius.pill },
  chipText: { ...t.small, color: color.deep, fontSize: 11 },
  planRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: color.haze },
  planDot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, backgroundColor: color.signal, marginTop: 5 },
  planTitle: { ...t.bodyStrong, color: color.ink, fontSize: 13 },
  planTime: { ...t.small, color: color.mute, fontSize: 11 },
  planLoc: { ...t.small, color: color.mute, fontSize: 11 },
  planWarnRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  planWarnText: { ...t.small, color: color.warn, fontSize: 10 },
  gapChip: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#FFF0EE', paddingHorizontal: space.md, paddingVertical: 5, borderRadius: radius.pill, borderWidth: 1, borderColor: '#FFD9D4' },
  gapChipText: { ...t.small, color: color.signal, fontSize: 11 },
  sugRow: { flexDirection: 'row', alignItems: 'flex-start', paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: color.haze, gap: space.sm },
  gapDayBadge: { flexDirection: 'row', alignItems: 'center', gap: 3, marginBottom: 3 },
  gapDayBadgeText: { ...t.stamp, fontFamily: 'Courier', color: color.signal, fontSize: 9, letterSpacing: 0.5 },
  sugTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginBottom: 2 },
  sugTitle: { ...t.bodyStrong, color: color.ink, fontSize: 13, flex: 1 },
  sugPrice: { ...t.stamp, fontFamily: 'Courier', color: color.mute, fontSize: 11 },
  sugReason: { ...t.small, color: color.mute, fontSize: 11, lineHeight: 16 },
  sugTime: { ...t.small, color: color.faint, fontSize: 10, marginTop: 2 },
  eventRow: { flexDirection: 'row', alignItems: 'flex-start', paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: color.haze, gap: space.sm },
  eventIconCol: { width: 24, alignItems: 'center', paddingTop: 2 },
  eventTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 2, flexWrap: 'wrap' },
  eventTitle: { ...t.bodyStrong, color: color.ink, fontSize: 13, flexShrink: 1 },
  eventBadge: { backgroundColor: '#FFF0EE', borderRadius: radius.pill, paddingHorizontal: 6, paddingVertical: 2 },
  eventBadgeText: { ...t.stamp, color: color.signal, fontSize: 9, fontWeight: '700', letterSpacing: 0.5 },
  eventReason: { ...t.small, color: color.mute, fontSize: 11, lineHeight: 16 },
  eventMeta: { ...t.small, color: color.faint, fontSize: 10, marginTop: 2 },
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, padding: space.lg, paddingTop: space.md },
  actionBtn: { paddingHorizontal: space.md, paddingVertical: 7, borderRadius: radius.pill, borderWidth: 1, borderColor: color.signal, backgroundColor: '#FFF0EE' },
  actionText: { ...t.small, color: color.signal, fontWeight: '700', fontSize: 12 },
  forecastWrap: { paddingHorizontal: space.lg, paddingVertical: space.sm },
  forecastLabel: { ...t.stamp, fontFamily: 'Courier', color: color.mute, fontSize: 10, letterSpacing: 0.8, marginBottom: space.sm },
  forecastRow: { gap: space.sm, paddingBottom: 2 },
  forecastDay: { alignItems: 'center', gap: 3, backgroundColor: '#F8F8F8', borderRadius: radius.md, paddingHorizontal: 10, paddingVertical: 8, minWidth: 54 },
  forecastDayName: { ...t.stamp, fontFamily: 'Courier', color: color.mute, fontSize: 10, letterSpacing: 0.3 },
  forecastHigh: { ...t.bodyStrong, color: color.ink, fontSize: 12, fontWeight: '700' },
  forecastLow: { ...t.small, color: color.mute, fontSize: 11 },
});

const sc = StyleSheet.create({
  wrap: { backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, marginHorizontal: space.lg, marginTop: space.md, padding: space.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  label: { ...t.small, color: color.ink, fontSize: 12, flex: 1 },
  next: { ...t.small, color: color.mute, fontSize: 11, marginTop: 2 },
  sugRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 3 },
  sugText: { ...t.small, color: color.signal, fontSize: 11, flex: 1 },
  ageLabel: { ...t.small, color: color.mute, fontSize: 10, marginTop: 3 },
  btn: { alignSelf: 'flex-end', marginTop: space.sm, paddingHorizontal: space.md, paddingVertical: 5, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze },
  btnText: { ...t.small, color: color.ink, fontSize: 11, fontWeight: '700' },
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
  if (!r.ok) { reads.setNote(sug.title ? tr('compass.couldntDismissTryAgain', { title: sug.title }) : tr('compass.couldntDismissThat')); return; }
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
      show(order, 'full', res.data.brief ?? null);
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

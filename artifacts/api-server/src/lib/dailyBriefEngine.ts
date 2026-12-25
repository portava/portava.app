/**
 * Trip Daily Brief Engine
 *
 * Assembles a TripDailyBrief for an accepted trip member for a given date.
 * Inputs: plan items, meetups, shared availability, Telegraph recommendations,
 * the user's preference profile. All assembled through the privacy resolver.
 *
 * Privacy: no exact GPS, no private availability of other users.
 * Degrades gracefully when optional data sources (meetups, availability) absent.
 */

import type { UserPreferenceProfile } from "./preferenceLearning.js";
import { scoreRecommendation } from "./preferenceLearning.js";
import type { DailyWeather } from "./weatherCache.js"; import { digits, EARLIEST_SHIFT_MS, LATEST_SHIFT_MS, readTimeText, storedMs, timeFields, type ItemTime, type TimeKind } from "../domain/trips/services/PlanItemTime.js"; import { layoversAmong } from "../domain/trips/policies/layoverInPlan.js";

export type BriefWarningKind =
  | "time_overlap"
  | "cancelled_meetup"
  | "free_window_unplanned"
  | "late_addition";

export type BriefType = "trip_context" | "general";

export interface BriefPlanPreview {
  id: string;
  title: string;
  startsAt: string | null;
  endsAt: string | null;
  category: string;
  status: string;
  locationName: string | null;
  warnings: string[]; /** How startsAt and endsAt are to be read, as in GET /trips/:id/plan. Absent when the caller did not say. */ timeKind?: TimeKind; timeZone?: string | null; effectiveDay?: string | null; endInstant?: string | null;
}

export interface BriefSuggestion {
  id: string;
  title: string;
  category: string;
  reason: string;
  estimatedTime: string;
  priceLevel: string;
  score: number;
  /** Gap day this suggestion is for, if any (YYYY-MM-DD) */
  forGapDay?: string;
}

export interface BriefMeetupOpportunity {
  id: string;
  title: string;
  proposedTime: string | null;
  attendeeCount: number;
}

export interface BriefQuickAction {
  id: string;
  label: string;
  kind: "add_to_plan" | "create_meetup" | "ask_telegraph" | "view_plan" | "open_poll";
  params?: Record<string, string>;
}

export interface BriefOpenWindow {
  label: string;
  startTime: string;
  endTime: string;
}

/** An upcoming meetup (within 24 h) for which the user is going or maybe. */
export interface UpcomingMeetup24h {
  id: string;
  title: string;
  proposedTime: string;
  locationName: string | null;
}

export interface TripDailyBrief {
  tripId: string;
  userId: string;
  date: string;
  briefType: BriefType;
  destination: string | null;
  summaryText: string;
  weatherSummary: string | null;
  /** Per-day forecasts covering the remaining trip window (up to 7 days). */
  weatherForecasts: DailyWeather[];
  planPreview: BriefPlanPreview[];
  openWindows: BriefOpenWindow[];
  suggestions: BriefSuggestion[];
  meetupOpportunities: BriefMeetupOpportunity[];
  /** Gap days (days within the trip window that have no plan items). */
  gapDays: string[];
  warnings: BriefWarningKind[];
  quickActions: BriefQuickAction[];
  generatedAt: string;
  isStale: boolean;
}

interface PlanRow {
  id: string;
  title: string;
  starts_at: string | null;
  ends_at: string | null;
  category: string;
  status: string;
  location_name: string | null;
  day_date: string | null; /** What starts_at and ends_at mean (server/trips/planItemTimes.ts). Without it the hour is the one in the text. */ plan_time?: ItemTime; location_withheld?: boolean; /** As stored: whose layover it is (policies/layoverInPlan.ts). */ source_type?: unknown; creator_id?: unknown;
  warnings?: string[];
}

interface MeetupRow {
  id: string;
  title: string;
  /** Live column is starts_at; proposed_time is the legacy field name. */
  starts_at?: string | null;
  proposed_time?: string | null;
  attendee_count?: number;
  status: string;
}

export interface RawRecommendation {
  id: string;
  title: string;
  category: string;
  reason: string;
  estimatedTime: string;
  priceLevel: string;
  /** If set, this suggestion is specifically for this gap day (YYYY-MM-DD). */
  forGapDay?: string;
}

export function buildDailyBrief(opts: {
  tripId: string;
  userId: string;
  date: string;
  briefType: BriefType;
  destination: string | null;
  tripStartDate: string | null;
  tripEndDate: string | null;
  planItems: PlanRow[];
  meetups: MeetupRow[];
  upcomingMeetups24h?: UpcomingMeetup24h[];
  recommendations: RawRecommendation[];
  preferenceProfile: UserPreferenceProfile | null;
  weatherSummary?: string | null;
  weatherForecasts?: DailyWeather[];
}): TripDailyBrief {
  const {
    tripId,
    userId,
    date,
    briefType,
    destination,
    tripStartDate,
    tripEndDate,
    planItems,
    meetups,
    recommendations,
    preferenceProfile,
    weatherSummary = null,
    weatherForecasts = [],
  } = opts;
  const upcomingMeetups24h: UpcomingMeetup24h[] = opts.upcomingMeetups24h ?? [];

  // Filter plan items for the target date
  const dayItems = planItems.filter((i) => dayOf(i) === date); const perhapsToday = planItems.some((i) => dayOf(i) !== date && possibleDays(i).includes(date)); // it is not listed, but the day is not called free

  const planPreview: BriefPlanPreview[] = dayItems.map((i) => ({
    id: i.id,
    title: i.title,
    startsAt: i.starts_at,
    endsAt: i.ends_at,
    category: i.category,
    status: i.status,
    locationName: i.location_name,
    warnings: i.warnings ?? [], ...(i.plan_time ? timeFields(i.plan_time, i.location_withheld === true) : {}),
  }));

  // Detect warnings
  const warnings: BriefWarningKind[] = [];
  const hasOverlap = dayItems.some((i) => i.warnings?.includes("time_overlap"));
  if (hasOverlap) warnings.push("time_overlap");

  const cancelledMeetups = meetups.filter((m) => m.status === "cancelled");
  if (cancelledMeetups.length > 0) warnings.push("cancelled_meetup");

  // Compute open windows (simplified: before first item, between items, after last item)
  const own = layoversAmong(planItems, userId), layovers = planItems.filter((i) => own.get(i.id) === true); const openWindows = perhapsToday ? [] : computeOpenWindows([...dayItems, ...layovers.filter((i) => lastsInto(i, date))], date, layovers);
  if (openWindows.length > 0 && dayItems.length === 0) warnings.push("free_window_unplanned");

  // Compute gap days — trip days with no plan items at all
  const gapDays = computeGapDays(planItems, tripStartDate, tripEndDate, date);

  // Score and sort suggestions against preference profile
  const scoredSuggestions: BriefSuggestion[] = recommendations.map((r) => {
    const score = preferenceProfile
      ? scoreRecommendation(r.category, preferenceProfile.explicit, preferenceProfile.inferred)
      : 0;
    return {
      id: r.id,
      title: r.title,
      category: r.category,
      reason: r.reason,
      estimatedTime: r.estimatedTime,
      priceLevel: r.priceLevel,
      score,
      ...(r.forGapDay ? { forGapDay: r.forGapDay } : {}),
    };
  });
  scoredSuggestions.sort((a, b) => b.score - a.score);

  // Meetup opportunities (active meetups only)
  const meetupOpportunities: BriefMeetupOpportunity[] = meetups
    .filter((m) => m.status !== "cancelled")
    .map((m) => ({
      id: m.id,
      title: m.title,
      proposedTime: m.starts_at ?? m.proposed_time ?? null,
      attendeeCount: m.attendee_count ?? 0,
    }));

  // Quick actions
  const quickActions: BriefQuickAction[] = [
    { id: "qa_plan", label: "View plan", kind: "view_plan" },
    { id: "qa_telegraph", label: "Ask Telegraph", kind: "ask_telegraph" },
  ];
  if (openWindows.length > 0) {
    const dest = destination ? ` in ${destination}` : "";
    quickActions.push({
      id: "qa_fill",
      label: "Fill free time",
      kind: "ask_telegraph",
      params: { prompt: `What should I do during my free time${dest}?` },
    });
  }
  if (dayItems.length === 0 && !perhapsToday) {
    const dest = destination ? ` in ${destination}` : "";
    quickActions.push({
      id: "qa_plan_day",
      label: "Plan today",
      kind: "ask_telegraph",
      params: { prompt: `Help me plan today${dest}` },
    });
  }
  // Upcoming meetup action: suggest nearby food if meetup is at breakfast (7–10), lunch (11–13), or dinner (17+)
  for (const m of upcomingMeetups24h.slice(0, 1)) {
    const meetupHour = new Date(m.proposedTime).getHours();
    const isBreakfast = meetupHour >= 7 && meetupHour < 11;
    const isLunch     = meetupHour >= 11 && meetupHour < 14;
    const isDinner    = meetupHour >= 17;
    if (isBreakfast || isLunch || isDinner) {
      const meal = isBreakfast ? "breakfast" : isLunch ? "lunch" : "dinner";
      const dest = destination ? ` in ${destination}` : "";
      const locationHint = m.locationName ?? null;
      // Structured params let Telegraph generate location/time-aware food suggestions.
      // prompt is kept as a human-readable fallback for clients that ignore the structured fields.
      const params: Record<string, string> = {
        prompt: locationHint
          ? `Find ${meal} options near ${locationHint} before my ${m.title} meetup`
          : `Find ${meal} options before my ${m.title} meetup${dest}`,
        meetupId: m.id,
        meetupTime: m.proposedTime,
      };
      if (locationHint) params.meetupLocation = locationHint;
      quickActions.push({
        id: `qa_premeetup_${m.id}`,
        label: `Find ${meal} nearby`,
        kind: "ask_telegraph",
        params,
      });
    }
  }

  // Summary text
  const summaryText = buildSummaryText({
    planCount: dayItems.length, hourUnknown: perhapsToday || dayItems.some(hourUnknown),
    openWindowCount: openWindows.length,
    suggestionCount: scoredSuggestions.length,
    destination,
    briefType,
    gapDays,
    upcomingMeetups24h,
  });

  return {
    tripId,
    userId,
    date,
    briefType,
    destination,
    summaryText,
    weatherSummary,
    weatherForecasts,
    planPreview,
    openWindows,
    suggestions: scoredSuggestions.slice(0, 4),
    meetupOpportunities: meetupOpportunities.slice(0, 2),
    gapDays,
    warnings,
    quickActions,
    generatedAt: new Date().toISOString(),
    isStale: false,
  };
}

/**
 * Compute gap days — calendar days within the trip date range that have no
 * plan items assigned to them. Excludes today (the date being briefed) since
 * the "today" section covers that. Returns at most 5 gap days.
 */
function computeGapDays(
  planItems: PlanRow[],
  tripStartDate: string | null,
  tripEndDate: string | null,
  today: string,
): string[] {
  if (!tripStartDate || !tripEndDate) return [];

  const start = new Date(tripStartDate + "T00:00:00Z");
  const end   = new Date(tripEndDate   + "T00:00:00Z");

  // Build set of days that have at least one plan item
  const daysWithItems = new Set<string>();
  for (const item of planItems) {
    for (const day of possibleDays(item)) daysWithItems.add(day);
  }

  const gaps: string[] = [];
  const cursor = new Date(start);
  while (cursor <= end && gaps.length < 5) {
    const isoDate = cursor.toISOString().slice(0, 10);
    if (isoDate !== today && !daysWithItems.has(isoDate)) {
      gaps.push(isoDate);
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return gaps;
}

function computeOpenWindows(items: PlanRow[], date: string, layovers: PlanRow[]): BriefOpenWindow[] {
  const windows: BriefOpenWindow[] = []; if (items.some(hourUnknown)) return windows; // nobody can say what is free around an hour nobody can place
  const timed = items.map((i) => ({ start: onClock(i, "start"), end: onClock(i, "end"), holds: layovers.includes(i) }))
    .filter((i): i is { start: number; end: number | null; holds: boolean } => i.start !== null)
    .sort((a, b) => a.start - b.start); const heldUntil = (last: number) => Math.max(...timed.slice(0, last + 1).map((i) => (i.holds && i.end !== null ? i.end : -Infinity))); // a layover holds other plans: after a lunch in it the time is free only once the layover is over as well

  if (timed.length === 0) {
    windows.push({ label: "All day open", startTime: "09:00", endTime: "22:00" });
    return windows;
  }

  const dayStart = Date.parse(`${date}T09:00:00Z`);
  const firstStart = timed[0].start;
  if (firstStart - dayStart >= 90 * 60 * 1000) {
    windows.push({
      label: "Free before first activity",
      startTime: "09:00",
      endTime: digits(firstStart).slice(11, 16),
    });
  }

  for (let i = 0; i < timed.length - 1; i++) {
    const current = timed[i];
    const next = timed[i + 1];
    const currentEnd = Math.max(heldUntil(i), current.end !== null
      ? current.end
      : current.start + 60 * 60 * 1000);
    const nextStart = next.start;
    const gap = nextStart - currentEnd;
    if (gap >= 90 * 60 * 1000) {
      windows.push({
        label: "Free window",
        startTime: digits(currentEnd).slice(11, 16),
        endTime: digits(nextStart).slice(11, 16),
      });
    }
  }

  const lastItem = timed[timed.length - 1];
  const lastEnd = Math.max(heldUntil(timed.length - 1), lastItem.end !== null
    ? lastItem.end
    : lastItem.start + 60 * 60 * 1000);
  const dayEnd = Date.parse(`${date}T22:00:00Z`);
  if (dayEnd - lastEnd >= 90 * 60 * 1000) {
    windows.push({
      label: "Free evening",
      startTime: digits(lastEnd).slice(11, 16),
      endTime: "22:00",
    });
  }

  return windows;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function buildSummaryText(opts: {
  planCount: number; hourUnknown?: boolean;
  openWindowCount: number;
  suggestionCount: number;
  destination: string | null;
  briefType: BriefType;
  gapDays: string[];
  upcomingMeetups24h: UpcomingMeetup24h[];
}): string {
  const { planCount, openWindowCount, suggestionCount, destination, briefType, gapDays, upcomingMeetups24h } = opts;
  const dest = destination ? ` in ${destination}` : "";

  // General brief (no active trip) — travel inspiration
  if (briefType === "general") {
    return suggestionCount > 0
      ? "No active trip right now — here's some travel inspiration to spark your next adventure."
      : "No active trip right now. Start planning your next trip to get personalised suggestions.";
  }

  // Trip-context brief
  // Upcoming meetup nudge (within 24 h)
  const nextMeetup = upcomingMeetups24h[0] ?? null;
  const meetupNudge = nextMeetup
    ? ` You have ${nextMeetup.title} at ${formatTime(nextMeetup.proposedTime)}${nextMeetup.locationName ? ` at ${nextMeetup.locationName}` : ""} — plan around it.`
    : "";

  if (planCount === 0 && openWindowCount > 0) {
    const gapHint = gapDays.length > 0
      ? ` You also have ${gapDays.length} unplanned day${gapDays.length > 1 ? "s" : ""} ahead.`
      : "";
    return `Your day${dest} is open — ${suggestionCount > 0 ? "Telegraph has suggestions ready" : "add something to your plan"}.${gapHint}${meetupNudge}`;
  }
  if (planCount > 0 && openWindowCount > 0) {
    return `${planCount} plan item${planCount > 1 ? "s" : ""} today${dest} with ${openWindowCount} free window${openWindowCount > 1 ? "s" : ""}.${meetupNudge}`;
  }
  if (planCount > 0) { if (opts.hourUnknown) return `${planCount} plan item${planCount > 1 ? "s" : ""} today${dest}.${meetupNudge}`;
    return `${planCount} plan item${planCount > 1 ? "s" : ""} today${dest} — looking full.${meetupNudge}`;
  }
  if (opts.hourUnknown) return `Something in your plan may be today${dest}, but its time zone is not known.${meetupNudge}`; return `Today${dest} is unplanned — let Telegraph help.${meetupNudge}`;
}

// ── What a plan item's time says about the day (domain/trips/services/PlanItemTime.ts) ───────────────────────

const dayOf = (i: Pick<PlanRow, "plan_time" | "day_date">): string | null => (i.plan_time ? i.plan_time.day : i.day_date);

/** The days it can stand on: its own, or for an instant in an unknown zone every date that some clock on earth shows then, whatever day was guessed for it. */
export function possibleDays(i: Pick<PlanRow, "plan_time" | "day_date">): string[] {
  const day = dayOf(i);
  if (day && !i.plan_time?.dayGuessed) return [day];
  const at = i.plan_time?.order;
  return at == null ? [] : [...new Set([at - LATEST_SHIFT_MS, at, at + EARLIEST_SHIFT_MS].map((ms) => digits(ms).slice(0, 10)))];
}

/** Another member's private item whose hour is sent as nothing but its digits: free time goes by these too, else it would tell which of them has no settled source. One that is sent as only a date has no hours here either. */
const onlyDigits = (i: PlanRow): boolean => i.location_withheld === true && i.plan_time?.kind !== "moment";

/** The clock where the plan is, as fields of UTC in ms: windows are cut out of a day, so everything in it is read on one clock. */
function onClock(i: PlanRow, side: "start" | "end"): number | null {
  const time = i.plan_time;
  if (time && !onlyDigits(i)) return storedMs(side === "start" ? time.shownStart : time.shownEnd);
  if (time && timeFields(time, true).timeKind === "day") return null;
  return readTimeText(side === "start" ? i.starts_at : i.ends_at)?.digitsMs ?? null;
}

/** It has an hour, and nobody can say where on the day's clock its start or its end is: unsettled, or a moment in an unknown zone. */
function hourUnknown(i: PlanRow): boolean {
  const t = i.plan_time;
  const unknown = (kind: TimeKind, shown: string | null) => kind === "unsettled" || (kind === "moment" && shown === null);
  return t !== undefined && !onlyDigits(i) && i.starts_at !== null && (unknown(t.kind, t.shownStart) || (i.ends_at !== null && unknown(t.endKind, t.shownEnd)));
}

/** An item of another day that has begun before nine and is not over by then, for the layover that runs through the night. */
function lastsInto(i: PlanRow, date: string): boolean {
  const [start, end, nine] = [onClock(i, "start"), onClock(i, "end"), Date.parse(`${date}T09:00:00Z`)];
  return dayOf(i) !== date && start !== null && end !== null && start < nine && end > nine;
}

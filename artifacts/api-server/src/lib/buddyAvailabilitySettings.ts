/**
 * A Buddy's availability settings, where each of them is really read.
 *
 * `rent_buddy_availability` keeps one row per Buddy and DAY (date is required,
 * unique with buddy_id). It has no place for settings without a day, so:
 *   notice, buffer, bookings per day   rent_buddy_profiles, as the dashboard keeps them
 *   vacation                           buddy_availability_exceptions, which bookings obey
 *   the other settings                 one row under SETTINGS_DATE, never an available day
 * Every reader of days without a lower limit leaves SETTINGS_DATE out.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/** The date of the row that carries settings and is no day. */
export const SETTINGS_DATE = "1970-01-01";

type Profile = { id: string; min_notice_hours?: number | null; buffer_minutes?: number | null; max_bookings_per_day?: number | null };
type Range = { from: string; to: string };
type Refused = { ok: false; kind: "invalid_payload" | "db_error"; message: string };

const ON_PROFILE = { minNoticeHours: "min_notice_hours", bufferMinutes: "buffer_minutes", maxBookingsPerDay: "max_bookings_per_day" } as const;
const LISTS = { weeklyBlocks: "weekly_blocks", oneTimeBlocks: "one_time_blocks" } as const;
const SWITCHES = {
  nightlifeAvailable: "nightlife_available", arrivalAvailable: "arrival_available",
  groupAvailable: "group_available", customAvailable: "custom_available",
} as const;

const unread = (error: { message: string }): Refused => ({ ok: false, kind: "db_error", message: error.message });
const invalid = (message: string): Refused => ({ ok: false, kind: "invalid_payload", message });

/** The vacations that are not over yet. */
async function vacations(db: SupabaseClient, buddyId: string): Promise<{ ok: true; rows: Array<Range & { id: string }> } | Refused> {
  const today = new Date().toISOString().slice(0, 10);
  const { data, error } = await db.from("buddy_availability_exceptions")
    .select("id, exception_date, end_date")
    .eq("buddy_id", buddyId)
    .eq("exception_type", "vacation")
    .or(`end_date.gte.${today},and(end_date.is.null,exception_date.gte.${today})`)
    .order("exception_date");
  if (error) return unread(error);
  return { ok: true, rows: (data ?? []).map((v) => ({ id: v.id, from: v.exception_date, to: v.end_date ?? v.exception_date })) };
}

export async function readAvailabilitySettings(db: SupabaseClient, profile: Profile): Promise<{ ok: true; settings: Record<string, unknown> } | Refused> {
  const [{ data: row, error }, away] = await Promise.all([
    db.from("rent_buddy_availability")
      .select("weekly_blocks, one_time_blocks, nightlife_available, arrival_available, group_available, custom_available")
      .eq("buddy_id", profile.id).eq("date", SETTINGS_DATE).maybeSingle(),
    vacations(db, profile.id),
  ]);
  if (error) return unread(error);
  if (!away.ok) return away;
  return {
    ok: true,
    settings: {
      minNoticeHours: profile.min_notice_hours ?? null,
      bufferMinutes: profile.buffer_minutes ?? null,
      maxBookingsPerDay: profile.max_bookings_per_day ?? null,
      weeklyBlocks: row?.weekly_blocks ?? [],
      oneTimeBlocks: row?.one_time_blocks ?? [],
      vacationDates: away.rows.map(({ from, to }) => ({ from, to })),
      // Before the first save: what the columns say for a new row.
      nightlifeAvailable: row?.nightlife_available ?? false,
      arrivalAvailable: row?.arrival_available ?? false,
      groupAvailable: row?.group_available ?? false,
      customAvailable: row?.custom_available ?? true,
    },
  };
}

const isDay = (v: unknown): v is string => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const at = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(v);
};

/** "2027-01-02", or { from, to } with the last day in it. */
function asRange(v: unknown): Range | null {
  const { from, to } = typeof v === "string" ? { from: v, to: v } : ((v ?? {}) as Partial<Range>);
  const last = to ?? from;
  return isDay(from) && isDay(last) && last >= from ? { from, to: last } : null;
}

/** Stores what was sent and nothing else. The same call again gives the same settings. */
export async function saveAvailabilitySettings(db: SupabaseClient, buddyId: string, body: Record<string, unknown>): Promise<{ ok: true } | Refused> {
  const now = new Date().toISOString();
  const onProfile: Record<string, unknown> = {};
  for (const [name, column] of Object.entries(ON_PROFILE)) {
    const v = body[name];
    if (v === undefined) continue;
    if (v !== null && !(Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 10_000)) return invalid(`${name} must be a whole number.`);
    onProfile[column] = v;
  }
  const onRow: Record<string, unknown> = {};
  for (const [name, column] of Object.entries(LISTS)) {
    if (body[name] === undefined) continue;
    if (!Array.isArray(body[name])) return invalid(`${name} must be a list.`);
    onRow[column] = body[name];
  }
  for (const [name, column] of Object.entries(SWITCHES)) {
    if (body[name] === undefined) continue;
    if (typeof body[name] !== "boolean") return invalid(`${name} must be true or false.`);
    onRow[column] = body[name];
  }
  const away = body.vacationDates === undefined ? null : Array.isArray(body.vacationDates) ? body.vacationDates.map(asRange) : [null];
  if (away?.includes(null)) return invalid("vacationDates must be days (YYYY-MM-DD) or ranges with from and to.");

  if (Object.keys(onProfile).length) {
    const { error } = await db.from("rent_buddy_profiles").update({ ...onProfile, updated_at: now }).eq("id", buddyId);
    if (error) return unread(error);
  }
  if (Object.keys(onRow).length) {
    const { error } = await db.from("rent_buddy_availability")
      .upsert({ ...onRow, buddy_id: buddyId, date: SETTINGS_DATE, is_available: false, updated_at: now }, { onConflict: "buddy_id,date" });
    if (error) return unread(error);
  }
  if (away) {
    const held = await vacations(db, buddyId);
    if (!held.ok) return held;
    const key = (r: Range) => `${r.from}/${r.to}`;
    const wanted = new Map((away as Range[]).map((r) => [key(r), r]));
    const added = [...wanted.values()].filter((r) => !held.rows.some((h) => key(h) === key(r)));
    const ended = held.rows.filter((h) => !wanted.has(key(h))).map((h) => h.id);
    // The new days first: at no moment is somebody on vacation open for bookings.
    if (added.length) {
      const { error } = await db.from("buddy_availability_exceptions").insert(added.map((r) => ({
        buddy_id: buddyId, exception_date: r.from, end_date: r.to, exception_type: "vacation", reason: "Vacation / blocked dates",
      })));
      if (error) return unread(error);
    }
    if (ended.length) {
      const { error } = await db.from("buddy_availability_exceptions").delete().eq("buddy_id", buddyId).in("id", ended);
      if (error) return unread(error);
    }
  }
  return { ok: true };
}

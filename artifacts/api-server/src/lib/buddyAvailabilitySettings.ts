/**
 * A Buddy's availability settings, where each of them is really read.
 *
 * `rent_buddy_availability` keeps one row per Buddy and DAY (date is required,
 * unique with buddy_id). It has no place for settings without a day, so:
 *   notice, buffer, bookings per day   rent_buddy_profiles, as the dashboard keeps them
 *   the other settings                 one row under SETTINGS_DATE, never an available day
 * Vacation is not among them. It is set on the dashboard and kept in buddy_availability_exceptions,
 * which bookings obey. A released app sends its whole page back, so a list of vacations here
 * would let a page that was open for a while delete a newer vacation.
 * Every reader of days without a lower limit leaves SETTINGS_DATE out.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/** The date of the row that carries settings and is no day. */
export const SETTINGS_DATE = "1970-01-01";

type Refused = { ok: false; kind: "invalid_payload" | "db_error"; message: string };

const ON_PROFILE = { minNoticeHours: "min_notice_hours", bufferMinutes: "buffer_minutes", maxBookingsPerDay: "max_bookings_per_day" } as const;
const LISTS = { weeklyBlocks: "weekly_blocks", oneTimeBlocks: "one_time_blocks" } as const;
const SWITCHES = {
  nightlifeAvailable: "nightlife_available", arrivalAvailable: "arrival_available",
  groupAvailable: "group_available", customAvailable: "custom_available",
} as const;

const unread = (error: { message: string }): Refused => ({ ok: false, kind: "db_error", message: error.message });
const invalid = (message: string): Refused => ({ ok: false, kind: "invalid_payload", message });

type SettingsRow = Record<"weekly_blocks" | "one_time_blocks", unknown> & Record<(typeof SWITCHES)[keyof typeof SWITCHES], boolean>;

/** The row with the settings, if there is one yet. */
export async function readAvailabilitySettings(db: SupabaseClient, buddyId: string): Promise<{ ok: true; row: SettingsRow | null } | Refused> {
  const { data, error } = await db.from("rent_buddy_availability")
    .select("weekly_blocks, one_time_blocks, nightlife_available, arrival_available, group_available, custom_available")
    .eq("buddy_id", buddyId).eq("date", SETTINGS_DATE).maybeSingle();
  return error ? unread(error) : { ok: true, row: data as SettingsRow | null };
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
  // An empty list is what a released app has always sent. Days are refused, not dropped behind a "saved".
  if (body.vacationDates != null && !(Array.isArray(body.vacationDates) && body.vacationDates.length === 0)) return invalid("Set your vacation on the Buddy dashboard.");

  if (Object.keys(onProfile).length) {
    const { error } = await db.from("rent_buddy_profiles").update({ ...onProfile, updated_at: now }).eq("id", buddyId);
    if (error) return unread(error);
  }
  if (Object.keys(onRow).length) {
    const { error } = await db.from("rent_buddy_availability")
      .upsert({ ...onRow, buddy_id: buddyId, date: SETTINGS_DATE, is_available: false, updated_at: now }, { onConflict: "buddy_id,date" });
    if (error) return unread(error);
  }
  return { ok: true };
}

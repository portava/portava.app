import { isValidLocalDate } from "./places/placeDays.js";

/** An exception with no end covers just its start date. Ranges include both endpoints. */
export function exceptionOverlappingFrom(day: string): string {
  if (!isValidLocalDate(day)) throw new Error("Invalid Buddy schedule date");
  return `and(end_date.is.null,exception_date.gte.${day}),end_date.gte.${day}`;
}

/** Deliver every matching row in bounded pages ordered by its immutable primary key. */
export async function readBuddySchedulePages(makeQuery: () => any, visit: (row: any) => void): Promise<unknown> {
  let afterId: string | null = null;
  for (;;) {
    let query = makeQuery().order("id", { ascending: true }).limit(128);
    if (afterId !== null) query = query.gt("id", afterId);
    let result;
    try {
      result = await query;
    } catch (error) {
      return error ?? new Error("Buddy schedule read failed");
    }
    if (result.error) return result.error;
    if (!Array.isArray(result.data)) return new Error("Buddy schedule rows unavailable");
    const rows = result.data;
    for (const row of rows) visit(row);
    if (rows.length === result.count) return null;
    if (rows.length === 0) return result.count ? new Error("Buddy schedule page missing") : null;
    const nextId = rows.at(-1)?.id;
    if (typeof nextId !== "string" || (afterId !== null && nextId <= afterId)) {
      return new Error("Buddy schedule page did not advance");
    }
    afterId = nextId;
  }
}

/** Public booking pickers show both explicitly closed days and vacation ranges. */
export async function upcomingBuddyBlocks(sc: any, buddyId: string, today: string) {
  const blocked: Array<{ id: string; type: string; startDate: string; endDate: string }> = [];
  const [daysError, exceptionsError] = await Promise.all([
    readBuddySchedulePages(() => sc.from("rent_buddy_availability")
      .select("id,date", { count: "exact" })
      .eq("buddy_id", buddyId).eq("is_available", false).gte("date", today),
      row => blocked.push({ id: row.id, type: "blocked", startDate: row.date, endDate: row.date })),
    readBuddySchedulePages(() => sc.from("buddy_availability_exceptions")
      .select("id,exception_type,exception_date,end_date", { count: "exact" })
      .eq("buddy_id", buddyId).or(exceptionOverlappingFrom(today)),
      row => blocked.push({ id: row.id, type: row.exception_type, startDate: row.exception_date, endDate: row.end_date ?? row.exception_date })),
  ]);
  if (daysError || exceptionsError) throw new Error("Buddy schedule unavailable", { cause: daysError ?? exceptionsError });
  return blocked.sort((a, b) => a.startDate.localeCompare(b.startDate) || a.id.localeCompare(b.id));
}

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export const CURSORS = "creator_attribution_scan_cursors";
export const BUDDY_USER = "33333333-3333-4333-8333-333333333333";
export const BUDDY_PROFILE = "11111111-1111-4111-8111-111111111111";
export const MISSING_PROFILE = "22222222-2222-4222-8222-222222222222";
export const bookingId = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
type Row = Record<string, any>;
type DbError = { code: string; message: string };

export function capture(id: string, overrides: Row = {}): Row {
  return { booking_id: id, intent_state: "succeeded", intent_ref: `pi_${id}`, amount_captured_minor: 1000, ...overrides };
}

export function database(count: number) {
  return {
    enabled: true,
    cursor: { producer: "travel_partner", after_booking_id: null as string | null, cycle_upper_id: null as string | null, revision: randomUUID() } as Row | null,
    bookings: Array.from({ length: count }, (_, index) => ({ id: bookingId(index + 1), buddy_id: BUDDY_PROFILE, status: "completed" })),
    unconfirmedServices: new Set<string>(),
    paymentAttempts: new Map<string, Row[]>(),
    profiles: [{ id: BUDDY_PROFILE, user_id: BUDDY_USER }] as Row[],
    attributions: new Map<string, Row>(),
    insertErrors: new Map<string, DbError>(),
    errors: new Map<string, DbError>(),
    replies: new Map<string, unknown>(),
    serverCap: null as number | null,
    calls: [] as Array<{ table: string; operation: string; payload: Row | null }>,
    pages: [] as Array<{ ids: string[]; limit: number | null }>,
    upperReads: [] as string[],
    afterInsert: null as (() => void) | null,
    beforeCheckpoint: null as (() => void) | null,
    checkpointReplyError: null as DbError | null,
  };
}
export type Database = ReturnType<typeof database>;

export function client(state: Database) {
  return {
    from(table: string) {
      const filters: Array<(row: Row) => boolean> = [];
      let operation = "select";
      let payload: Row | null = null;
      let single = false;
      let limit: number | null = null;
      let offset = 0;
      let ordering: { column: string; ascending: boolean } | null = null;
      let selection = "*";
      let bookingIds: string[] = [];
      const run = async () => {
        state.calls.push({ table, operation, payload });
        const error = state.errors.get(`${table}:${operation}`);
        if (error) return { data: null, error };
        const replyKey = table === "rent_buddy_bookings" && selection === "id" ? `${table}:upper` : table;
        if (operation === "select" && state.replies.has(replyKey)) return { data: state.replies.get(replyKey), error: null };
        let rows: Row[];
        if (table === "feature_flags") {
          rows = [{ flag: "creator_attribution_enabled", enabled: state.enabled }];
        } else if (table === CURSORS) {
          if (operation === "update") state.beforeCheckpoint?.();
          rows = state.cursor ? [state.cursor] : [];
        } else if (table === "rent_buddy_bookings") {
          rows = state.bookings;
        } else if (table === "traveler_confirmed_booking_services") {
          rows = state.bookings.filter(b => !state.unconfirmedServices.has(b.id)).map(b => ({ booking_id: b.id }));
        } else if (table === "rent_buddy_booking_payments") {
          rows = bookingIds.flatMap((id) => state.paymentAttempts.get(id) ?? [capture(id)]);
        } else if (table === "rent_buddy_profiles") {
          rows = state.profiles;
        } else if (table === "creator_rule_versions") {
          rows = [{ creator_type: "travel_partner", rule_version: "creator-rules/travel-partner/v1", params: {}, effective_from: "2026-01-01T00:00:00Z" }];
        } else if (table === "creator_attributions") {
          if (operation === "insert") {
            assert.ok(payload);
            const refusal = state.insertErrors.get(payload.subject_id);
            if (refusal) return { data: null, error: refusal };
            if (state.attributions.has(payload.subject_id)) return { data: null, error: { code: "23505", message: "duplicate attribution" } };
            const inserted = { id: randomUUID(), ...payload };
            state.attributions.set(payload.subject_id, inserted);
            state.afterInsert?.();
            return { data: single ? inserted : [inserted], error: null };
          }
          rows = [...state.attributions.values()];
        } else {
          throw new Error(`unmodelled table ${table}`);
        }
        rows = rows.filter((row) => filters.every((filter) => filter(row)));
        if (ordering) {
          const { column, ascending } = ordering;
          rows.sort((left, right) => (left[column] < right[column] ? -1 : left[column] > right[column] ? 1 : 0) * (ascending ? 1 : -1));
        }
        const effectiveLimit = state.serverCap === null ? limit : Math.min(limit ?? Infinity, state.serverCap);
        rows = rows.slice(offset, effectiveLimit === null ? undefined : offset + effectiveLimit);
        if (operation === "update") {
          assert.equal(table, CURSORS);
          rows.forEach((row) => Object.assign(row, payload));
          if (state.checkpointReplyError) return { data: null, error: state.checkpointReplyError };
        }
        if (table === "rent_buddy_bookings") {
          if (selection === "id") state.upperReads.push(rows[0]?.id ?? "empty");
          else state.pages.push({ ids: rows.map((row) => row.id), limit });
        }
        return { data: single ? (rows[0] ? { ...rows[0] } : null) : rows.map((row) => ({ ...row })), error: null };
      };
      const builder: any = {
        select(columns = "*") { selection = columns; return builder; },
        eq(column: string, value: unknown) { filters.push((row) => row[column] === value); return builder; },
        neq(column: string, value: unknown) { filters.push((row) => row[column] != null && row[column] !== value); return builder; },
        gt(column: string, value: any) { filters.push((row) => row[column] > value); return builder; },
        lte(column: string, value: any) { filters.push((row) => row[column] <= value); return builder; },
        in(column: string, values: string[]) {
          if (column === "booking_id") bookingIds = values;
          const allowed = new Set(values);
          filters.push((row) => allowed.has(row[column]));
          return builder;
        },
        order(column: string, opts: { ascending?: boolean }) { ordering = { column, ascending: opts.ascending !== false }; return builder; },
        limit(value: number) { limit = value; return builder; },
        range(start: number, end: number) { offset = start; limit = end - start + 1; return builder; },
        single() { single = true; return builder; },
        maybeSingle() { single = true; return builder; },
        insert(value: Row) { operation = "insert"; payload = value; return builder; },
        update(value: Row) { operation = "update"; payload = value; return builder; },
        then(resolve: any, reject: any) { return Promise.resolve().then(run).then(resolve, reject); },
      };
      return builder;
    },
  };
}

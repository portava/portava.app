/**
 * The I/O half of §6.3's SELECTED_PARTICIPANTS (census-trips §96, owner ruling OD-1012-PRIV-5:
 * "Private access is limited to its author and explicitly selected people").
 *
 * The selection lives in `trip_plan_item_audience` (migration 3727). No client role holds any privilege on it;
 * the one writer is the SQL function `trip_plan_item_audience_replace`, which the API calls as service_role for
 * the plan's AUTHOR and which re-checks, inside one transaction with the item row locked, that the actor is the
 * creator, the item is live and already scoped `selected_participants`, and every selected person is an accepted
 * member of the trip and not the author. The checks here run first so a caller gets a precise 422 before
 * anything is written; the function is what holds if they race.
 *
 * WRITE ORDER (why there is no window wider than both ends). A scope that CHANGES clears the selection (3727's
 * trip_plan_items_clear_audience), so a plan entering `selected_participants` starts with an EMPTY selection —
 * its creator's alone — and the author's list is written after. Every intermediate state is no wider than the
 * state before and the state after. A failed selection write leaves the plan its creator's alone (fail closed),
 * and the route says so.
 *
 * An absent table (3727 unapplied) is not a failure for a READER: no selection can exist, and "none" is exact.
 * For a WRITER it means the scope cannot be honoured, and the door keeps §90's 422.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { isAbsentTableError } from "../../lib/absentTableError.js"; import { isExcluded, readBlockExclusions } from "../../lib/exclusionSet.js"; import { findTripActivityByKey } from "../../domain/trips/events/tripActivityLog.js";
import { gemItemClosedTo, gemsUndecided, planItemVisibility, redactWithheldPlanItem, WITHHELD_PLAN_TITLE, type PlanItemAccess } from "../../domain/trips/policies/privateAnchorAccess.js"; import { mayCopyGem } from "../../services/hiddenGems/gemPlanItems.js";
import {
  planScopeChangeRefusal, privacyScopeRefusal, PLAN_AUDIENCE_AUTHOR_ONLY_REASON, type TripPlanPrivacyScope,
} from "../../domain/trips/policies/tripPlanPrivacy.js";

export const PLAN_ITEM_AUDIENCE_TABLE = "trip_plan_item_audience";

/**
 * The switch (3727, seeded FALSE). OFF: no selection is read or written — selected_participants is refused at the
 * write doors exactly as §90 left it, and a plan already carrying the scope is its creator's alone. An unreadable
 * flag is `unread`, never a silent "off" for a WRITER (503), and admits through no selection for a READER.
 */
export const PLAN_SELECTION_FLAG = "trip_plan_selected_participants_enabled";

export const PLAN_ITEM_AUDIENCE_MAX = 50;
const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type SelectionStore = "available" | "absent" | "unread";

/** Does the selection store exist and answer? Read once per write that names `selected_participants`. */
export async function selectionStoreState(sc: SupabaseClient): Promise<SelectionStore> {
  let flag: "on" | "off" | "unread" = "unread"; // the switch, read HERE so this function is the flag's own gate (prerequisitesCore's boundary)
  try { const f = await sc.from("feature_flags").select("enabled").eq("flag", "trip_plan_selected_participants_enabled").maybeSingle(); flag = f.error ? "unread" : (f.data as { enabled?: unknown } | null)?.enabled === true ? "on" : "off"; } catch { flag = "unread"; }
  if (flag === "unread") return "unread";
  if (flag === "off") return "absent"; // the switch is off: the scope is refused (§90's 422), as without 3727
  try {
    const { error } = await sc.from("trip_plan_item_audience").select("plan_item_id").limit(1);
    if (!error) return "available";
    return isAbsentTableError(error) ? "absent" : "unread";
  } catch {
    return "unread";
  }
}

/** The plan items on this trip whose author selected `viewerId`. `null` = the read failed (fail closed). */
export async function readSelectedPlanItemIds(sc: SupabaseClient, tripId: string, viewerId: string): Promise<Set<string> | null> {
  let flag: "on" | "off" | "unread" = "unread"; // the switch, read HERE so this function is the flag's own gate (prerequisitesCore's boundary)
  try { const f = await sc.from("feature_flags").select("enabled").eq("flag", "trip_plan_selected_participants_enabled").maybeSingle(); flag = f.error ? "unread" : (f.data as { enabled?: unknown } | null)?.enabled === true ? "on" : "off"; } catch { flag = "unread"; }
  if (flag === "off") return new Set(); // no selection is honoured while the switch is off
  if (flag === "unread") return null;
  try {
    const { data, error } = await sc
      .from("trip_plan_item_audience")
      .select("plan_item_id")
      .eq("trip_id", tripId)
      .eq("member_id", viewerId);
    if (error) return isAbsentTableError(error) ? new Set() : null;
    if (!Array.isArray(data)) return null;
    const selected = new Set<string>();
    for (const row of data) {
      if (row === null || typeof row !== "object" || Array.isArray(row)
        || typeof row.plan_item_id !== "string" || !CANONICAL_UUID.test(row.plan_item_id)) return null;
      selected.add(row.plan_item_id);
    }
    return selected;
  } catch {
    return null;
  }
}

/** Who the author selected for one plan. For the AUTHOR's own answer only (the routes check). */
export async function readPlanItemAudience(sc: SupabaseClient, planItemId: string): Promise<string[] | null> {
  const { data, error } = await sc.from("trip_plan_item_audience").select("member_id").eq("plan_item_id", planItemId);
  if (error) return isAbsentTableError(error) ? [] : null;
  return [...new Set(((data ?? []) as Array<{ member_id: string }>).map((r) => String(r.member_id)))].sort();
}

export type AudienceCheck =
  | { ok: true; memberIds: string[] }
  | { ok: false; status: 422 | 503; reason: string; message: string };

/**
 * The checks before a selection is written: the list is de-duplicated, not empty, at most 50, never the author,
 * and every id an accepted member of the trip (`acceptedMembers`, read with requireTripMember's rule; null = the
 * read failed).
 */
export function checkAudience(authorId: string, memberIds: readonly string[], acceptedMembers: ReadonlySet<string> | null): AudienceCheck {
  const ids = [...new Set(memberIds)].sort();
  if (ids.length === 0) {
    return { ok: false, status: 422, reason: "TRIP_PLAN_AUDIENCE_REQUIRED", message: "Choose at least one person to share this plan with, or make it private." };
  }
  if (ids.length > PLAN_ITEM_AUDIENCE_MAX) {
    return { ok: false, status: 422, reason: "TRIP_PLAN_AUDIENCE_TOO_LARGE", message: `A plan can be shared with at most ${PLAN_ITEM_AUDIENCE_MAX} people.` };
  }
  if (acceptedMembers === null) {
    return { ok: false, status: 503, reason: "TRIP_PLAN_AUDIENCE_UNCHECKABLE", message: "We could not check who is on this trip right now. Please try again shortly." };
  }
  if (ids.some((id) => id === authorId || !acceptedMembers.has(id))) {
    return { ok: false, status: 422, reason: "TRIP_PLAN_AUDIENCE_NOT_CREW", message: "You can only share a plan with other people on this trip." };
  }
  return { ok: true, memberIds: ids };
}

export type AudienceWrite = { ok: true; count: number } | { ok: false; reason: string };

/** Replace the selection atomically (3727's function). Every failure is named; none is "zero people". */
export async function replacePlanItemAudience(sc: SupabaseClient, planItemId: string, actorId: string, memberIds: readonly string[]): Promise<AudienceWrite> {
  try {
    const { data, error } = await sc.rpc("trip_plan_item_audience_replace", { p_item_id: planItemId, p_actor_id: actorId, p_member_ids: [...memberIds] });
    if (error) {
      const m = /TRIP_PLAN_AUDIENCE_[A-Z_]+/.exec(String((error as { message?: unknown }).message ?? ""));
      return { ok: false, reason: m ? m[0] : "TRIP_PLAN_AUDIENCE_NOT_SAVED" };
    }
    return { ok: true, count: typeof data === "number" ? data : memberIds.length };
  } catch {
    return { ok: false, reason: "TRIP_PLAN_AUDIENCE_NOT_SAVED" };
  }
}

export type ScopeGate =
  | { ok: true; memberIds: string[] | null }
  | { ok: false; status: 403 | 422 | 503; body: Record<string, unknown> };

/**
 * The write door's decision for a plan that will carry `scope` after this write (census-trips §96).
 *   - `memberIds` named for a plan that will NOT be `selected_participants` → 422 (a list nobody would honour);
 *   - not `selected_participants` → nothing to write;
 *   - the store absent (3727 unapplied) → §90's 422 TRIP_PRIVACY_SCOPE_NOT_ENFORCED, unchanged; unread → 503;
 *   - `memberIds` absent while `required` (the scope is being ENTERED) → 422: entering the scope without naming
 *     anyone would promise a sharing that does not exist;
 *   - otherwise the list must pass checkAudience, and choose nobody anew across a block (`itemId`: the plan it replaces the list of).
 */
export async function selectedScopeGate(
  sc: SupabaseClient,
  scope: unknown,
  memberIds: readonly string[] | undefined,
  authorId: string,
  required: boolean,
  readAccepted: () => Promise<Set<string> | null>,
  refusalBody: (store: SelectionStore) => Record<string, unknown> | null, itemId?: string,
): Promise<ScopeGate> {
  if (scope !== "selected_participants") {
    if (memberIds !== undefined) {
      return { ok: false, status: 422, body: { error: "invalid_payload", reason: "TRIP_PLAN_AUDIENCE_SCOPE_MISMATCH", message: "People can only be chosen for a plan shared with selected people." } };
    }
    return { ok: true, memberIds: null };
  }
  const store = await selectionStoreState(sc);
  if (store === "unread") {
    return { ok: false, status: 503, body: { error: "degraded_unavailable", reason: "TRIP_PLAN_AUDIENCE_UNREADABLE", message: "Sharing with selected people is unavailable right now. Please try again shortly." } };
  }
  const refusal = refusalBody(store);
  if (refusal) return { ok: false, status: 422, body: refusal };
  if (memberIds === undefined) {
    if (!required) return { ok: true, memberIds: null };
    return { ok: false, status: 422, body: { error: "invalid_payload", reason: "TRIP_PLAN_AUDIENCE_REQUIRED", message: "Choose at least one person to share this plan with, or make it private." } };
  }
  const checked = checkAudience(authorId, memberIds, await readAccepted());
  if (!checked.ok) return { ok: false, status: checked.status, body: { error: checked.status === 503 ? "degraded_unavailable" : "invalid_payload", reason: checked.reason, message: checked.message } };
  return (await newChoiceRefusal(sc, authorId, checked.memberIds, itemId)) ?? { ok: true, memberIds: checked.memberIds };
}

// ── The PATCH door's halves, here so routes/trips.ts keeps its cited lines (census-trips §96) ──────────────────

/**
 * OD-1012-PRIV-5 at PATCH /trips/:id/plan/items/:itemId, before anything is written: "Organizers may narrow a plan's
 * visibility, but organizer status alone grants no access to someone else's private plan. ... Never widen
 * visibility automatically." The AUTHOR may move the scope anywhere and alone chooses who a selected_participants
 * plan is shared with; anyone else the edit gate admitted (the organizer, of a plan that is not private already) may only narrow it
 * (tripPlanPrivacy.ts PRIVACY_SCOPE_BREADTH) and never names people. The current scope is read here (an unread
 * one refuses: 503), never assumed.
 */
export async function decidePlanPatchScope(
  sc: SupabaseClient,
  a: { tripId: string; itemId: string; actorId: string; creatorId: string | null; privacyScope?: TripPlanPrivacyScope; selectedMemberIds?: string[] },
  readAccepted: () => Promise<Set<string> | null>,
): Promise<{ ok: true; memberIds: string[] | null; isAuthor: boolean } | { ok: false; status: 403 | 422 | 503; body: Record<string, unknown> }> {
  const isAuthor = a.creatorId !== null && a.creatorId === a.actorId;
  if (a.privacyScope === undefined && a.selectedMemberIds === undefined) return { ok: true, memberIds: null, isAuthor };
  if (a.selectedMemberIds !== undefined && !isAuthor) {
    return { ok: false, status: 403, body: { error: "forbidden", reason: PLAN_AUDIENCE_AUTHOR_ONLY_REASON, message: "Only the person who added this plan can choose who sees it." } };
  }
  const { data: cur, error } = await sc.from("trip_plan_items").select("privacy_scope").eq("id", a.itemId).maybeSingle();
  if (error) return { ok: false, status: 503, body: { error: "degraded_unavailable", message: "We could not check this plan's visibility right now. Please try again shortly." } };
  const currentScope = (cur as { privacy_scope?: unknown } | null)?.privacy_scope ?? null;
  if (a.privacyScope !== undefined) {
    const widening = planScopeChangeRefusal(a.actorId, a.creatorId, currentScope, a.privacyScope);
    if (widening) return { ok: false, status: 403, body: { error: "forbidden", ...widening } };
  }
  const nextScope = a.privacyScope ?? currentScope;
  const entering = nextScope === "selected_participants" && currentScope !== "selected_participants";
  const named = a.privacyScope;
  const gate = await selectedScopeGate(sc, nextScope, a.selectedMemberIds, a.actorId, entering && isAuthor, readAccepted, (store) => (named === undefined ? null : privacyScopeRefusal(named, store)), a.itemId);
  if (!gate.ok) return gate;
  return { ok: true, memberIds: gate.memberIds, isAuthor };
}

/** The 503 body when a selection could not be saved after its plan was written, or null when there was none to save / it saved. */
export async function finishAudienceWrite(
  sc: SupabaseClient, itemId: string, authorId: string, memberIds: string[] | null, row: Record<string, unknown> | null,
  log?: { error?: (o: unknown, m: string) => void }, written?: AudienceWrite,
): Promise<Record<string, unknown> | null> {
  if (!memberIds) return null;
  const w = written ?? await replacePlanItemAudience(sc, itemId, authorId, memberIds);
  if (w.ok) return null;
  log?.error?.({ itemId, reason: w.reason }, "plan item: selection not saved; the plan stays its author's alone");
  return {
    error: "degraded_unavailable", reason: "TRIP_PLAN_AUDIENCE_NOT_SAVED", detail: w.reason, itemId,
    message: w.reason === "TRIP_PLAN_AUDIENCE_MEMBERSHIP_CHANGED" ? "Your plan is saved. Sharing it with the people you chose did not go through. Please check who is on the trip and choose them again." : row?.privacy_scope === "selected_participants"
      ? "Your plan is saved, visible only to you. Sharing it with the people you chose did not go through — please try again."
      : "Sharing this plan with the people you chose did not go through — please try again.",
  };
}

/** A PATCH that only re-chooses the people (the author's): no plan column, no plan command. */
export async function audienceOnlyPatch(sc: SupabaseClient, itemId: string, authorId: string, memberIds: string[]): Promise<{ ok: true; row: Record<string, unknown> } | { ok: false; status: 422 | 503; body: Record<string, unknown> }> {
  const { data: current, error } = await sc.from("trip_plan_items").select("*").eq("id", itemId).maybeSingle();
  if (error || !current) return { ok: false, status: 503, body: { error: "degraded_unavailable", message: "We could not read this plan right now. Please try again shortly." } };
  const w = await replacePlanItemAudience(sc, itemId, authorId, memberIds);
  if (!w.ok) {
    const crew = w.reason === "TRIP_PLAN_AUDIENCE_NOT_CREW";
    return { ok: false, status: crew ? 422 : 503, body: { error: crew ? "invalid_payload" : "degraded_unavailable", reason: w.reason, message: "Sharing this plan with the people you chose did not go through." } };
  }
  return { ok: true, row: current as Record<string, unknown> };
}

/**
 * What the PATCH caller receives, decided on the row AFTER the write. The author: the row, and her selection on a
 * selected_participants plan. Anyone else: the row, the §81.2 slot for another member's private place — or, for
 * a plan its scope now keeps from them, its id and new scope ONLY. Narrowing grants no read, and the slot is the
 * plan's too ("Time slots inherit plan privacy").
 */
export async function planPatchAnswer(
  sc: SupabaseClient, row: Record<string, unknown> | null,
  ctx: { isAuthor: boolean; itemId: string; tripId: string; withheld: boolean; audienceWritten: string[] | null; loadAccess: () => Promise<PlanItemAccess> },
): Promise<{ kind: "row"; row: Record<string, unknown>; extra: Record<string, unknown> } | { kind: "body"; body: Record<string, unknown> }> {
  const r = row ?? {};
  if (ctx.isAuthor) { const access = mayCopyGem(r) ? await ctx.loadAccess() : null; if (access && gemsUndecided(access, [r])) return { kind: "row", row: uncheckedItem(r, String(r.creator_id)), extra: { incomplete: true } }; if (access && gemItemClosedTo(access, r)) return { kind: "row", row: redactWithheldPlanItem(r, String(r.creator_id)), extra: {} }; // they added a "My circle" gem and are no longer in that circle
    if (r.privacy_scope !== "selected_participants") return { kind: "row", row: r, extra: {} };
    return { kind: "row", row: r, extra: { selectedMemberIds: ctx.audienceWritten ?? (await readPlanItemAudience(sc, ctx.itemId)) ?? [] } };
  }
  const access = await ctx.loadAccess(); if (!ctx.withheld && gemsUndecided(access, [r])) return { kind: "row", row: uncheckedItem(r), extra: { incomplete: true } };
  const v = planItemVisibility(access, r);
  if (v === "hidden") return { kind: "body", body: { id: ctx.itemId, tripId: ctx.tripId, privacyScope: r.privacy_scope ?? null, hidden: true } };
  return { kind: "row", row: ctx.withheld || v === "slot" ? redactWithheldPlanItem(r) : r, extra: {} };
}

/** Said when `gemsUndecided`: nothing is shown, and no name or place is saved. It names no gem: the plan may hold none. */
export const GEMS_OF_PLAN_UNREAD = "We could not check this plan right now. Please try again shortly.";
/**
 * The title of an item whose change (its status, its order, its time) was saved while `gemsUndecided`: the app puts the
 * answer in the place of the item it holds. It may be the caller's own booking, so it is not called "Private plan".
 */
export const UNCHECKED_PLAN_TITLE = "Plan not loaded";
const uncheckedItem = (row: Record<string, unknown>, author?: string): Record<string, unknown> => ({ ...redactWithheldPlanItem(row, author), title: UNCHECKED_PLAN_TITLE });

/** The fields a slot shows in place of the stored value: column, and name in the request. */
const SLOT_FIELDS = [["title", "title"], ["category", "category"], ["location_name", "locationName"], ["lat", "lat"], ["lng", "lng"], ["notes", "notes"]] as const;

/**
 * An app that saves its whole form sends back what it was shown. To somebody who is shown the withheld slot, "Private
 * plan" is not a title they chose and an empty place is not one they took away: a value that is exactly the slot's
 * leaves both forms of the patch, and what is stored stays. Any other value is a change, and is judged and saved as
 * before. `row`: the item as stored, when something was left out. `ok: false`: it could not be read, or not be
 * decided what this caller is shown, so nothing may be written. A patch without any of these fields has nothing to
 * leave out, and is not judged.
 *
 * The app may still hold the slot after the item has opened again. A patch that carries the slot's title over another
 * one, with an empty place or with every field of the form, is that slot, and is left out in the same way.
 */
export async function leaveOutWithheldValues(
  sc: SupabaseClient, itemId: string, viewerId: string, patch: Record<string, unknown>, dbPatch: Record<string, unknown>, loadAccess: () => Promise<PlanItemAccess>,
): Promise<{ ok: true; row: Record<string, unknown> | null } | { ok: false }> {
  if (!SLOT_FIELDS.some(([column]) => column in dbPatch)) return { ok: true, row: null };
  const { data, error } = await sc.from("trip_plan_items").select("*").eq("id", itemId).maybeSingle();
  if (error) return { ok: false };
  const stored = data as Record<string, unknown> | null;
  if (!stored || (stored.creator_id === viewerId && !mayCopyGem(stored))) return { ok: true, row: null };
  const access = await loadAccess();
  if (gemsUndecided(access, [stored])) return { ok: false };
  if (planItemVisibility(access, stored) !== "slot" && !isHeldSlot(stored, dbPatch)) return { ok: true, row: null };
  const shown = redactWithheldPlanItem(stored, viewerId);
  let left = false;
  for (const [column, name] of SLOT_FIELDS) {
    if (!(column in dbPatch) || ((dbPatch[column] === "" ? null : dbPatch[column]) !== (shown[column] ?? null) && !(column === "title" && dbPatch[column] === UNCHECKED_PLAN_TITLE))) continue;
    delete dbPatch[column]; delete patch[name]; left = true;
  }
  return { ok: true, row: left ? stored : null };
}

/** The slot an app still holds, sent back over an item that this caller may see by now. */
function isHeldSlot(stored: Record<string, unknown>, dbPatch: Record<string, unknown>): boolean {
  const title = dbPatch.title;
  if ((title !== WITHHELD_PLAN_TITLE && title !== UNCHECKED_PLAN_TITLE) || stored.title === title) return false;
  return ("location_name" in dbPatch && !dbPatch.location_name) || ["category", "location_name", "notes"].every((column) => column in dbPatch);
}

/** The selection of a plan just CREATED as selected_participants; the 503 body when it failed (the plan stays its author's alone). */
export async function writeCreatedAudience(sc: SupabaseClient, row: Record<string, unknown> | null, authorId: string, memberIds: string[] | null, log?: { error?: (o: unknown, m: string) => void }): Promise<Record<string, unknown> | null> {
  return finishAudienceWrite(sc, String(row?.id ?? ""), authorId, memberIds, row, log);
}

// ── Blocks ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The selections that count for `viewerId`: a plan's author and the person chosen see nothing of each other's while
 * there is a block between them, in either direction. The stored choice stays, so it counts again after the block.
 * `null`: the authors or the blocks could not be read, and no choice counts.
 */
export async function selectionsAcrossNoBlock(sc: SupabaseClient, viewerId: string, itemIds: ReadonlySet<string>): Promise<Set<string> | null> {
  const ids = [...itemIds], authorOf = new Map<string, string | null>();
  try {
    for (let i = 0; i < ids.length; i += 100) {
      const { data, error } = await sc.from("trip_plan_items").select("id, creator_id").in("id", ids.slice(i, i + 100));
      if (error || !Array.isArray(data)) return null;
      for (const row of data as Array<{ id: string; creator_id: string | null }>) authorOf.set(row.id, row.creator_id);
    }
  } catch {
    return null;
  }
  const authors = [...new Set([...authorOf.values()].filter((id): id is string => typeof id === "string"))];
  const blocks = await readBlockExclusions(sc, viewerId, { among: authors });
  return blocks.ok ? new Set(ids.filter((id) => authorOf.has(id) && !isExcluded(blocks, authorOf.get(id)))) : null;
}

/** Nobody is chosen anew across a block, or while the blocks cannot be read. Keeping somebody chosen before, and taking somebody off, asks nothing about blocks. */
async function newChoiceRefusal(sc: SupabaseClient, authorId: string, memberIds: readonly string[], itemId?: string): Promise<Extract<ScopeGate, { ok: false }> | null> {
  const unread = { ok: false, status: 503, body: { error: "degraded_unavailable", reason: "TRIP_PLAN_AUDIENCE_UNCHECKABLE", message: "We could not check who you can share this plan with right now. Please try again shortly." } } as const;
  const before = itemId ? await readPlanItemAudience(sc, itemId) : [];
  if (before === null) return unread;
  const added = memberIds.filter((id) => !before.includes(id));
  if (added.length === 0) return null;
  const blocks = await readBlockExclusions(sc, authorId, { among: added });
  if (!blocks.ok) return unread;
  if (!added.some((id) => isExcluded(blocks, id))) return null;
  return { ok: false, status: 403, body: { error: "forbidden", reason: "TRIP_PLAN_AUDIENCE_NOT_ALLOWED", message: "You can't share this plan with one of the people you chose." } };
}

// ── The selection of one request ───────────────────────────────────────────────────────────────────────────────

/**
 * Saves the people that one request has chosen, as of the moment at which the request changed the plan. The request can
 * arrive again after its author has chosen other people, or has closed the plan: `newer`, nothing is written, and the
 * answer names what is stored now. Migration 4474 decides that with the plan locked. `failed` is the body to refuse with,
 * as in finishAudienceWrite: a request whose plan was saved and whose people were not can still finish.
 *
 * The people of a newer choice can all be gone, so a request that is done is noted as `settled`. Without 4474 the request
 * and the selection are looked at before the people are written, and the note follows them.
 */
export async function saveChosenPeople(
  sc: SupabaseClient, chosen: { itemId: string; authorId: string; memberIds: string[] | null; key: string; again: boolean },
  row: Record<string, unknown> | null, log?: { error?: (o: unknown, m: string) => void },
): Promise<{ failed: Record<string, unknown> | null; newer: boolean }> {
  const { itemId, authorId, memberIds, key } = chosen;
  if (!memberIds) return { failed: null, newer: false };
  const { data, error } = await sc.rpc("trip_plan_item_audience_decided", { p_item_id: itemId, p_actor_id: authorId, p_member_ids: [...memberIds], p_idempotency_key: key });
  let written: AudienceWrite | undefined;
  if (!error) {
    if (data === "newer") return { failed: null, newer: true };
    written = data === "saved" ? { ok: true, count: memberIds.length } : { ok: false, reason: "TRIP_PLAN_AUDIENCE_MEMBERSHIP_CHANGED" };
  } else if (error.code !== "PGRST202" && error.code !== "42883" && (chosen.again || !/AUDIENCE_REQUEST_UNKNOWN/.test(String(error.message)))) { // an edit without a trace is saved as before
    written = { ok: false, reason: /TRIP_PLAN_AUDIENCE_[A-Z_]+/.exec(String(error.message ?? ""))?.[0] ?? "TRIP_PLAN_AUDIENCE_NOT_SAVED" };
  } else {
    const request = await requestOf(sc, String(row?.trip_id), itemId, authorId, key);
    if (chosen.again) {
      const later = request ? await sc.from("trip_plan_item_audience").select("member_id").eq("plan_item_id", itemId).gte("added_at", request.at).limit(1) : null;
      if (!later || later.error) written = { ok: false, reason: "TRIP_PLAN_AUDIENCE_NOT_SAVED" };
      else if (request!.settled || later.data.length > 0) return { failed: null, newer: true };
    }
    written ??= await replacePlanItemAudience(sc, itemId, authorId, memberIds);
    if (chosen.again && !written.ok && written.reason === "TRIP_PLAN_AUDIENCE_SCOPE_MISMATCH") return { failed: null, newer: true };
    if (written.ok) await request?.settle();
  }
  return { failed: await finishAudienceWrite(sc, itemId, authorId, memberIds, row, log, written), newer: false };
}

/** The record of the request with this key, as 4474 reads and notes it: its receipt, or the activity log. Null: there is none, or it is not known. */
async function requestOf(sc: SupabaseClient, tripId: string, itemId: string, authorId: string, key: string): Promise<{ at: string; settled: boolean; settle: () => PromiseLike<unknown> } | null> {
  const receipt = await sc.from("trip_command_receipts").select("created_at, result_json").eq("trip_id", tripId).eq("idempotency_key", key).eq("actor_user_id", authorId).maybeSingle();
  if (receipt.error) return null;
  if (receipt.data) {
    const { created_at: at, result_json: result } = receipt.data;
    return { at, settled: result?.settled === true, settle: () => sc.from("trip_command_receipts").update({ result_json: { ...result, settled: true } }).eq("trip_id", tripId).eq("idempotency_key", key) };
  }
  const row = await findTripActivityByKey(sc, tripId, "plan_item_updated", key), metadata: Record<string, unknown> = row?.metadata ?? {};
  if (!row?.created_at || metadata["item_id"] !== itemId) return null;
  return { at: row.created_at, settled: metadata["settled"] === true, settle: () => sc.from("trip_activity_log").update({ metadata: { ...metadata, settled: true } }).eq("id", row.id) };
}

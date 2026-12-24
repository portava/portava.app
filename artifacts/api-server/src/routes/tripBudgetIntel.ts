/**
 * Budget intelligence routes.
 *
 * Member-facing (flag: budget_intelligence_enabled):
 *   GET  /trips/:tripId/cost-estimate?tier=   — curated-baseline cost estimate
 *   POST /trips/:tripId/budget/sandbox        — what-if arithmetic vs trip budget
 *
 * Admin-facing (profiles.role = 'admin'):
 *   GET    /admin/price-baselines?country=&city=&category=
 *   POST   /admin/price-baselines             — upsert by (country, city, category, tier)
 *   DELETE /admin/price-baselines/:id
 *
 * HONESTY: numbers come exclusively from price_baselines rows; with no rows
 * the estimate returns { available: false, reason: 'no_baseline_data' }.
 */
import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireUser, sendError } from "../lib/http.js";
import { tripRoleOf } from "../domain/trips/policies/tripPolicy.js";
import { sendTripRefusal } from "../domain/trips/contracts/tripReasonCodes.js";
import { getServiceClient } from "../lib/supabase.js";
import { isFlagEnabled } from "../lib/featureFlags.js";
import {
  BUDGET_TIERS,
  BASELINE_CATEGORIES,
  resolveTier,
  estimateTripCost,
  sandboxBudget,
  type BudgetTier,
} from "../domain/trips/services/tripBudgetIntel.js";

import { requireAdmin } from "../lib/requireAdmin.js";

const router = Router();
const UUID_RE = /^[0-9a-f-]{36}$/i;

const ACCEPTED_ROLES = ["owner", "co_host", "member", "viewer"];

// ── Shared member-route preamble ──────────────────────────────────────────────

async function requireBudgetIntelMember(
  req: any,
  res: any,
): Promise<{ sc: any; userId: string; trip: any; role: string } | null> {
  const auth = await requireUser(req, res);
  if (!auth) return null;
  const { user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid tripId"); return null; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return null; }

  if (!(await isFlagEnabled(sc, "budget_intelligence_enabled"))) {
    sendError(res, "feature_disabled", "Budget intelligence is not enabled");
    return null;
  }

  // `error` is bound because `!trip` is this gate's whole answer. Unbound, a
  // failed read became "Trip not found" — a confident, non-retryable claim
  // about a trip nobody actually looked at. Unreadable is not absent.
  const { data: trip, error: tripErr } = await sc
    .from("trips")
    .select("id, owner_id, destination_city, destination_country, start_date, end_date")
    .eq("id", tripId)
    .maybeSingle();
  if (tripErr) {
    sendError(res, "degraded_unavailable", "We could not read this trip right now. Please try again shortly.");
    return null;
  }
  if (!trip) { sendError(res, "not_found", "Trip not found"); return null; }

  // §6.1 (TR102): the policy module says what the actor is on this trip.
  const role = await tripRoleOf(sc, { userId: user.id }, tripId, { trip: { id: tripId, owner_id: (trip as any).owner_id } });
  if (!role) { sendTripRefusal(res, "not_member", "TRIP_AUTH_NOT_CREW", "You must be an accepted trip member"); return null; }

  return { sc, userId: user.id, trip, role };
}

/**
 * Count of ACCEPTED members on a trip (owner/co_host/member/viewer).
 *
 * NULL, NOT 1, WHEN THE READ FAILS. This number is the party size: it is
 * returned on the wire and it builds the assumption sentence "Trip currently
 * has N accepted members" that the budget is justified by. Falling back to 1
 * budgeted a six-person trip as a solo trip, and nothing in the response
 * distinguished that from a genuine solo trip — the user would have had to
 * already know the answer to spot it.
 */
async function countAcceptedMembers(sc: any, tripId: string): Promise<number | null> {
  const { data, error } = await sc
    .from("trip_members")
    .select("role, status")
    .eq("trip_id", tripId);
  if (error || !Array.isArray(data)) return null;
  const n = (data as any[]).filter(
    (m) =>
      ACCEPTED_ROLES.includes(String(m.role)) &&
      (m.status == null || m.status === "accepted"),
  ).length;
  return Math.max(1, n);
}

/** Resolve the tier: explicit input wins, else the caller's profile budget_style. */
async function resolveCallerTier(
  sc: any,
  userId: string,
  explicit: BudgetTier | undefined,
): Promise<BudgetTier> {
  if (explicit) return explicit;
  const { data: profile } = await sc
    .from("profiles")
    .select("budget_style")
    .eq("id", userId)
    .maybeSingle();
  return resolveTier((profile as any)?.budget_style ?? null);
}

// ── GET /trips/:tripId/cost-estimate ──────────────────────────────────────────

router.get("/trips/:tripId/cost-estimate", asyncHandler(async (req, res) => {
  const ctx = await requireBudgetIntelMember(req, res);
  if (!ctx) return;
  const { sc, userId, trip } = ctx;

  const tierParam = typeof req.query.tier === "string" ? req.query.tier.trim() : "";
  let explicitTier: BudgetTier | undefined;
  if (tierParam) {
    if (!(BUDGET_TIERS as readonly string[]).includes(tierParam)) {
      sendError(res, "invalid_payload", `tier must be one of: ${BUDGET_TIERS.join(", ")}`);
      return;
    }
    explicitTier = tierParam as BudgetTier;
  }

  const tier = await resolveCallerTier(sc, userId, explicitTier);
  const partySize = await countAcceptedMembers(sc, (trip as any).id);
  if (partySize === null) {
    // The party size is an INPUT to every band in the estimate. Serving one
    // computed from a guessed party of 1 would be a confident wrong number,
    // and the response has no field in which to say it was guessed.
    sendError(res, "degraded_unavailable", "Could not read this trip's members, so the party size is unknown");
    return;
  }

  const estimate = await estimateTripCost(sc, trip as any, { tier, partySize });

  // FX conversion (Compass): when budget_fx_conversion_enabled is on and the
  // caller passes ?home=<ISO4217>, attach a converted view of the bands in the
  // traveler's home currency. Additive + fail-soft: the source-currency figures
  // are never altered; conversion is omitted when rates are unavailable.
  let converted: unknown = undefined;
  const home = typeof req.query.home === "string" ? req.query.home.trim().toUpperCase() : "";
  if (estimate.available && /^[A-Z]{3}$/.test(home)) {
    try {
      if (await isFlagEnabled(sc, "budget_fx_conversion_enabled")) {
        const { convertEstimate } = await import("../lib/fx.js");
        converted = await convertEstimate(sc, estimate.currency, home, estimate.perDay, estimate.total);
      }
    } catch { /* omit conversion on any error */ }
  }

  const locale = requestLocale(req); res.json({ estimate: budgetForReader(locale, estimate), partySize, converted: budgetForReader(locale, converted ?? null) });
}));

// ── POST /trips/:tripId/budget/sandbox ────────────────────────────────────────

const SandboxSchema = z.object({
  tier:                z.enum(BUDGET_TIERS as unknown as [BudgetTier, ...BudgetTier[]]).optional(),
  extraDays:           z.number().int().min(-90).max(90).optional(),
  dailySpendOverride:  z.number().min(0).max(1_000_000).optional(),
  budgetDelta:         z.number().min(-10_000_000).max(10_000_000).optional(),
  protectedCategories: z.array(z.enum(BASELINE_CATEGORIES)).max(6).optional(),
});

router.post("/trips/:tripId/budget/sandbox", asyncHandler(async (req, res) => {
  const ctx = await requireBudgetIntelMember(req, res);
  if (!ctx) return;
  const { sc, userId, trip, role } = ctx;

  const parsed = SandboxSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }
  const whatIf = parsed.data;

  const tier = await resolveCallerTier(sc, userId, whatIf.tier);
  const partySize = await countAcceptedMembers(sc, (trip as any).id);
  if (partySize === null) {
    // The party size is an INPUT to every band in the estimate. Serving one
    // computed from a guessed party of 1 would be a confident wrong number,
    // and the response has no field in which to say it was guessed.
    sendError(res, "degraded_unavailable", "Could not read this trip's members, so the party size is unknown");
    return;
  }
  const estimate = await estimateTripCost(sc, trip as any, { tier, partySize });

  // Trip budget stays owner/co_host-only (matches /trips/:tripId/budget).
  const budgetVisible = role === "owner" || role === "co_host";
  let budgetRow: any = null;
  if (budgetVisible) {
    const { data } = await sc
      .from("trip_budget")
      .select("total_budget, currency")
      .eq("trip_id", (trip as any).id)
      .maybeSingle();
    budgetRow = data ?? null;
  }

  const sandbox = sandboxBudget(estimate, budgetRow, {
    extraDays:           whatIf.extraDays,
    dailySpendOverride:  whatIf.dailySpendOverride,
    budgetDelta:         whatIf.budgetDelta,
    protectedCategories: whatIf.protectedCategories,
  });

  if (sandbox.available && !budgetVisible) {
    // Honest note: budget exists checks are simply not visible to this role.
    sandbox.notes = sandbox.notes.filter(
      (n) => !n.startsWith("No trip budget is set"),
    );
    sandbox.notes.push(
      "Trip budget comparison is only available to the trip owner and co-hosts.",
    );
  }

  const locale = requestLocale(req); res.json({ sandbox: budgetForReader(locale, sandbox), estimate: budgetForReader(locale, estimate) });
}));

// ── Admin: price baselines CRUD ───────────────────────────────────────────────

router.get("/admin/price-baselines", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const country  = typeof req.query.country  === "string" ? req.query.country.trim()  : "";
  const city     = typeof req.query.city     === "string" ? req.query.city.trim()     : "";
  const category = typeof req.query.category === "string" ? req.query.category.trim() : "";

  let query = sc
    .from("price_baselines")
    .select("*")
    .order("country", { ascending: true })
    .order("city", { ascending: true })
    .order("category", { ascending: true })
    .order("tier", { ascending: true });

  if (country)  query = query.eq("country", country.toUpperCase());
  if (city)     query = query.ilike("city", `%${city}%`);
  if (category) query = query.eq("category", category);

  const { data, error } = await query;
  if (error) { sendError(res, "db_error", error.message); return; }
  res.json({ baselines: (data as any[]) ?? [] });
}));

const BaselineUpsertSchema = z.object({
  country:     z.string().regex(/^[A-Za-z]{2}$/, "country must be a 2-letter ISO code").nullish(),
  city:        z.string().min(1).max(120).nullish(),
  category:    z.enum(BASELINE_CATEGORIES),
  tier:        z.enum(BUDGET_TIERS as unknown as [BudgetTier, ...BudgetTier[]]),
  dailyAmount: z.number().min(0).max(1_000_000),
  currency:    z.string().regex(/^[A-Za-z]{3}$/, "currency must be a 3-letter code").default("USD"),
  sourceNote:  z.string().max(500).nullish(),
  confidence:  z.string().max(40).optional(),
});

router.post("/admin/price-baselines", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc, userId } = admin;

  const parsed = BaselineUpsertSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }
  const b = parsed.data;
  const country = b.country ? b.country.toUpperCase() : null;
  const city    = b.city ? b.city.trim() : null;
  const now     = new Date().toISOString();

  // The unique key uses a COALESCE expression index, so upsert is done
  // app-side: find the existing (country, city, category, tier) row, then
  // update-or-insert. Service-role writes keep this race-safe enough for an
  // admin curation surface; the DB index is the final guarantee.
  let findQ = sc
    .from("price_baselines")
    .select("id")
    .eq("category", b.category)
    .eq("tier", b.tier);
  findQ = country === null ? findQ.is("country", null) : findQ.eq("country", country);
  findQ = city    === null ? findQ.is("city", null)    : findQ.eq("city", city);
  // supabase-js RESOLVES on a DB error, so an unbound `error` read an
  // unreadable price_baselines as "no row for this (country, city, category,
  // tier)" and took the INSERT branch instead of the UPDATE — which the
  // COALESCE unique index then rejects, so the admin's curated daily_amount is
  // reported as a raw db_error while the stale baseline stays in force for
  // every trip budget that reads it.
  const { data: existing, error: existingErr } = await findQ.maybeSingle();
  if (existingErr) {
    req.log?.error({ err: existingErr, category: b.category, tier: b.tier }, "price_baselines lookup failed — refusing to insert over a possible existing baseline");
    sendError(res, "db_error", existingErr.message);
    return;
  }

  const values: Record<string, any> = {
    country,
    city,
    category:         b.category,
    tier:             b.tier,
    daily_amount:     b.dailyAmount,
    currency:         b.currency.toUpperCase(),
    source_note:      b.sourceNote ?? null,
    confidence:       b.confidence ?? "curated",
    last_verified_at: now,
    verified_by:      userId,
    updated_at:       now,
  };

  if (existing) {
    const { data: row, error } = await sc
      .from("price_baselines")
      .update(values)
      .eq("id", (existing as any).id)
      .select("*")
      .single();
    if (error) { sendError(res, "db_error", error.message); return; }
    res.json({ baseline: row, created: false });
    return;
  }

  const { data: row, error } = await sc
    .from("price_baselines")
    .insert(values)
    .select("*")
    .single();
  if (error) { sendError(res, "db_error", error.message); return; }
  res.status(201).json({ baseline: row, created: true });
}));

router.delete("/admin/price-baselines/:id", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const { id } = req.params;
  if (!UUID_RE.test(id)) { sendError(res, "invalid_payload", "Invalid baseline id"); return; }

  const { data: existing } = await sc
    .from("price_baselines")
    .select("id")
    .eq("id", id)
    .maybeSingle();
  if (!existing) { sendError(res, "not_found", "Baseline not found"); return; }

  const { error } = await sc.from("price_baselines").delete().eq("id", id);
  if (error) { sendError(res, "db_error", error.message); return; }
  res.status(204).end();
}));

export default router;

import { requestLocale } from "../i18n/index.js";
import { budgetForReader } from "../domain/trips/services/tripTexts.js";

/**
 * Media v2 Phase 10 (Human Network) — Request-a-View + contributor reputation +
 * coverage-gap awareness (§19, §25).
 *
 * POST /v1/media/view-requests                      — request a current perspective of a place
 * PUT  /v1/media/view-requests/opt-in               — the caller opts in/out as a view contributor
 * GET  /v1/media/places/:placeId/visual-coverage    — "last visual update Nm ago" + staleness
 * GET  /v1/media/contributors/:contributorId/reputation — intelligence-trust dimensions (§25), the CALLER'S OWN only (census-media §35, MD197)
 *
 * Every route authenticates through requireUser (the ban/suspend gate + the
 * service-role client). The write routes are the mutating ones; the two GETs are
 * contextual reads for a signed-in viewer. Identity always comes from the token,
 * never the body — a view-request's requester is auth.user.id, and opt-in only
 * ever toggles the caller's OWN row.
 */
import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireUser, sendError } from "../lib/http.js";
import {
  createViewRequest,
  setContributorOptIn,
  type ViewRequestRefusal,
} from "../services/media/MediaViewRequestService.js";
import { readVisualCoverage } from "../lib/mediaVisualFreshness.js"; import { requestLocale } from "../i18n/index.js"; import { coverageForReader } from "../services/media/mediaTexts.js";
import { readContributorReputation } from "../services/media/MediaContributorReputationService.js";
import { loadGemPlaceContext, gemCeilingAtPlace } from "../lib/mediaLocationVisibility.js";

const router = Router();

const createSchema = z.object({
  subjectId: z.string().uuid(),
  claimFamily: z.string().min(1).max(60),
  question: z.string().min(1).max(300),
  city: z.string().max(120).nullable().optional(),
  zoneId: z.string().max(120).nullable().optional(),
  lat: z.number().finite().nullable().optional(),
  lng: z.number().finite().nullable().optional(),
  coverageScore: z.number().min(0).max(1).nullable().optional(),
});

/** Map a service refusal to an HTTP error code + message. */
function sendRefusal(res: any, reason: ViewRequestRefusal | "db_error"): void {
  switch (reason) {
    case "disabled":
      return sendError(res, "feature_disabled", "Request-a-View is not enabled");
    case "rate_limited":
      return sendError(res, "rate_limited", "Too many view requests — please try again later");
    case "duplicate":
      return sendError(res, "conflict", "A view request for this place is already open");
    // There is no refusal for a place near a hidden gem: the service answers it as any
    // other and asks nobody, because a refusal says which places those are.
    case "safety_undetermined": // the check did not run: that says nothing about the place, and asking again may work
      return sendError(res, "degraded_unavailable", "Could not check this request just now. Please try again.");
    default:
      return sendError(res, "db_error", "Could not create the view request");
  }
}

// ── POST /v1/media/view-requests ──────────────────────────────────────────────
router.post("/v1/media/view-requests", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const parsed = createSchema.safeParse(req.body ?? {});
  if (!parsed.success) return sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "invalid request");

  const out = await createViewRequest(auth.client, {
    requesterId: auth.user.id,
    subjectId: parsed.data.subjectId,
    claimFamily: parsed.data.claimFamily,
    question: parsed.data.question,
    city: parsed.data.city ?? null,
    zoneId: parsed.data.zoneId ?? null,
    lat: parsed.data.lat ?? null,
    lng: parsed.data.lng ?? null,
    coverageScore: parsed.data.coverageScore ?? null,
  });
  if (!out.ok) return sendRefusal(res, out.reason ?? "db_error");

  // recipients are opted-in + eligible + un-blocked ONLY; we return the COUNT,
  // never the recipient ids (a view request must not reveal who was asked).
  //
  // `recipientsDetermined` is the COUNT'S PROVENANCE, and it is on the wire for
  // the same reason `planGateDetermined` is (routes/mediaActions.ts:73, :204,
  // which reach it only because those handlers spread the whole service result
  // — this handler enumerates its fields, so the flag had to be named here).
  // `recipientCount: 0` has two causes: the opt-in registry was read and nobody
  // was eligible (the normal pre-launch answer), or it could not be read at all.
  // The service already tells them apart; dropping the flag here put them back
  // together, and the client then rendered the unread case as the positive claim
  // "No contributors are nearby yet".
  //
  // `=== true` and not `!== false`: an absent flag is a determination that was
  // never recorded, and this field may only ever be true when it was. NOTE that
  // the two spellings are equivalent for every input reachable today — the
  // service always sets a real boolean on its ok:true path — so this choice is
  // defensive and is deliberately NOT claimed as mutation-covered.
  res.status(201).json({
    requestId: out.requestId,
    missionCandidateId: out.missionCandidateId,
    recipientCount: out.recipientCount ?? 0,
    recipientsDetermined: out.recipientsDetermined === true,
  });
}));

// ── PUT /v1/media/view-requests/opt-in ───────────────────────────────────────
const optInSchema = z.object({
  optedIn: z.boolean(),
  city: z.string().max(120).nullable().optional(),
});
router.put("/v1/media/view-requests/opt-in", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const parsed = optInSchema.safeParse(req.body ?? {});
  if (!parsed.success) return sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "invalid opt-in");

  // The caller may only set THEIR OWN opt-in. Eligibility is never self-set here.
  const out = await setContributorOptIn(auth.client, auth.user.id, parsed.data.optedIn, parsed.data.city ?? null);
  if (!out.ok) return sendError(res, "db_error", "Could not update opt-in");
  res.json({ ok: true, optedIn: parsed.data.optedIn });
}));

// ── GET /v1/media/places/:placeId/visual-coverage ────────────────────────────
const NEVER_OBSERVED_PLACE = "00000000-0000-0000-0000-000000000000"; const coverageQuerySchema = z.object({ // the nil UUID: no place and no observation has it
  claimFamily: z.string().min(1).max(60).default("crowd.level"),
  city: z.string().max(120).optional(),
});
router.get("/v1/media/places/:placeId/visual-coverage", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const placeId = z.string().uuid().safeParse(req.params.placeId);
  if (!placeId.success) return sendError(res, "invalid_payload", "place id (uuid) required");
  const q = coverageQuerySchema.safeParse(req.query ?? {});
  if (!q.success) return sendError(res, "invalid_payload", q.error.issues[0]?.message ?? "invalid query");

  // A protected place is answered as one nobody has observed: same status, body and
  // work, so asking place by place does not find the gems. Unchecked is refused, to retry.
  let isProtected: boolean; try {
    const near = await loadGemPlaceContext(auth.client, [{ placeId: placeId.data }]);
    // Where the place is registered decides, for it and for every place near it, and
    // not the city in the question. The answer is not the refusal it used to be:
    // that one, "This location is protected", said which places hold a gem.
    // (Installed apps send `city`; it is accepted and not used.)
    isProtected = gemCeilingAtPlace(near, { placeId: placeId.data }) !== null;
  } catch {
    return sendError(res, "degraded_unavailable", "Could not check this place just now. Please try again.");
  }

  const coverage = await readVisualCoverage(auth.client, {
    subjectId: isProtected ? NEVER_OBSERVED_PLACE : placeId.data,
    claimFamily: q.data.claimFamily,
  });
  res.json({ coverage: coverageForReader(requestLocale(req), coverage) });
}));

// ── GET /v1/media/contributors/:contributorId/reputation ─────────────────────
router.get("/v1/media/contributors/:contributorId/reputation", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const contributorId = z.string().uuid().safeParse(req.params.contributorId);
  if (!contributorId.success) return sendError(res, "invalid_payload", "contributor id (uuid) required");
  // ONLY THE CALLER'S OWN REPUTATION, until the owner decides otherwise
  // (census-media §35, MD197). The reputation is computed from the contributor's
  // intel_observations, which migration 3002 keys by rotating tokens precisely so
  // that no one can trivially resolve a contribution to an account. Resolving an
  // account's tokens is 3310's account -> tokens bridge, whose contract
  // (lib/intelConsent readOwnContributorIdentities) is that "the caller must
  // already hold the account id, and its authorization is what established
  // that". This route established none: any signed-in caller could name any
  // account id and any place, and read back that account's accepted-observation
  // count AT THAT PLACE (placeExpertise is min(n, 8) / 8), i.e. where a named
  // person has reported from. Whether other people may see a contributor's §25
  // trust at all is an owner decision; until it is made, the answer is the one
  // that discloses nothing new.
  if (contributorId.data !== auth.user.id) {
    return sendError(res, "forbidden", "Only your own contributor reputation can be read");
  }
  const subjectId = typeof req.query.subjectId === "string" && req.query.subjectId.length > 0
    ? req.query.subjectId
    : null;

  const reputation = await readContributorReputation(auth.client, {
    contributorId: contributorId.data,
    subjectId,
  });
  res.json({ reputation });
}));

export default router;

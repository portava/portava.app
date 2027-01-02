/**
 * Telegraph live references — Sensing §12: a conversation shares a CANONICAL
 * REFERENCE to a server-built live object (lib/liveReference), never a copy
 * of its prose, and a shared reference resolves against the CURRENT state
 * with "changed since sharing" on the answer.
 *
 * POST /api/telegraph/threads/:threadId/live-references
 *   Body { subjectId, kind, note? }. For an ACTIVE member of the thread, reads
 *   the subject's current claims through lib/liveClaimRead (the one gated
 *   path), the newest versions from the projection's own record to pin to,
 *   and — for a world_moment — the transition lib/wallMoments detects against
 *   the previous readings; builds the reference and writes it as a `card`
 *   message of subtype `live_reference` (service client: members cannot
 *   INSERT messages, see lib/liveReferenceMessages). Answers the message id
 *   and the reference. Nothing to point at is a named refusal, not a card.
 *
 * GET /api/telegraph/live-references/:messageId
 *   For an ACTIVE member of the card's thread: the stored reference, the
 *   subject's CURRENT claims (through the same gate), and the comparison —
 *   per claim unchanged / reaffirmed / changed / expired / withdrawn / added,
 *   and `changedSinceShare`, which is NULL, never false, when the current
 *   state could not be read.
 *
 * Gated by `telegraph_live_references_enabled` (migration 2802, seeded
 * FALSE), read fail-closed. Security: requireUser, and membership is checked
 * here by the predicate the database's own policies use. Nothing
 * person-shaped is on the wire: snapshot and version ids are opaque.
 */
import { isDeepStrictEqual } from "node:util";
import { Router } from "express";
import { readCanonicalPlaceVisibility } from "../lib/places/placeGovernance.js";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireUser, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { isFlagEnabled } from "../lib/featureFlags.js"; import { guardTelegraphThreadWrite, sendThreadWriteRefusal } from "../lib/telegraphThreadWrite.js"; import { findEarlierMessage, type EarlierMessage } from "../services/telegraph/messageIdentity.js";
import { forgetReleasedScopes, liveLabelsServable, readLiveClaimEnvelopes } from "../lib/liveClaimRead.js";
import { truthOfEnvelopes } from "../lib/liveEnvelopeTruth.js";
import { detectTransitions, type WorldTransition } from "../lib/wallMoments.js";
import { readPreviousReadings } from "../lib/wallMomentRead.js";
import {
  LIVE_REFERENCE_CLAIM_TYPES,
  LIVE_REFERENCE_KINDS, LIVE_REFERENCE_MSG_SUBTYPE, LIVE_REFERENCE_MSG_TYPE,
  LIVE_REFERENCE_NOTE_MAX,
  buildLiveReference,
  compareLiveReference,
  parseLiveReference,
  refusedComparison,
  type LiveReferenceComparison,
} from "../lib/liveReference.js";
import {
  insertLiveReferenceMessage,
  isActiveThreadMember,
  readLatestVersions,
  readLiveReferenceMessage,
} from "../lib/liveReferenceMessages.js";

const router = Router();

/** Literal name so check-flag-polarity resolves the reads. `*_enabled` ⇒ capability, fail-closed. */
export const TELEGRAPH_LIVE_REFERENCES_FLAG = "telegraph_live_references_enabled";

const uuid = z.string().uuid();
const shareSchema = z.object({
  subjectId: uuid,
  kind: z.enum(LIVE_REFERENCE_KINDS),
  note: z.string().max(LIVE_REFERENCE_NOTE_MAX).optional(), /** The same for one tap, however often it is sent: it makes one card. */ clientId: z.string().max(200).optional(),
});

interface PlaceRow {
  id: string;
  name?: string | null;
  status?: string | null;
  merged_into_place_id?: string | null;
}

/** The subject: an ACTIVE, unmerged place; null otherwise. A missing status is not "active". */
async function readReferenceablePlace(sc: any, placeId: string): Promise<PlaceRow | null> {
  const visibility = await readCanonicalPlaceVisibility(sc, [placeId]);
  if (!visibility.ok) throw Object.assign(new Error("Place visibility unavailable"), { status: 503, code: "degraded_unavailable" });
  if (!visibility.visibleIds.has(placeId)) return null;
  const { data, error } = await sc
    .from("places")
    .select("id, name, status, merged_into_place_id")
    .eq("id", placeId)
    .maybeSingle();
  if (error || !data) return null;
  const p = data as PlaceRow;
  if (p.status !== "active" || p.merged_into_place_id != null) return null;
  return p;
}

/** The newest transition the subject evidences, or null. A failed history read is the caller's refusal. */
async function newestTransition(
  sc: any,
  subjectId: string,
  current: Parameters<typeof detectTransitions>[0],
): Promise<{ ok: true; transition: WorldTransition | null } | { ok: false; reason: "versions_unavailable" | "error" }> {
  const previous = await readPreviousReadings(sc, subjectId, LIVE_REFERENCE_CLAIM_TYPES.world_moment);
  if (!previous.ok) return { ok: false, reason: previous.reason === "no_client" ? "error" : previous.reason };
  const transitions = detectTransitions(current, previous.readings).sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt));
  return { ok: true, transition: transitions[0] ?? null };
}

router.post(
  "/telegraph/threads/:threadId/live-references",
  asyncHandler(async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    const auth = await requireUser(req, res);
    if (!auth) return;
    const sc = getServiceClient();
    if (!sc) {
      sendError(res, "server_not_configured", "Service client unavailable");
      return;
    }
    if (!(await isFlagEnabled(sc, "telegraph_live_references_enabled"))) {
      sendError(res, "feature_disabled", "Telegraph live references are not enabled");
      return;
    }
    const threadId = uuid.safeParse(req.params.threadId);
    if (!threadId.success) {
      sendError(res, "invalid_payload", "Invalid thread id");
      return;
    }
    const parsed = shareSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
      return;
    }
    const membership = await isActiveThreadMember(sc, threadId.data, auth.user.id);
    if (!membership.ok) {
      sendError(res, "db_error", "Could not read thread membership");
      return;
    }
    if (!membership.member) {
      sendError(res, "forbidden", "Not a member of this conversation");
      return;
    }
    const { subjectId, kind, note } = parsed.data; const first = await mayShareCard(res, sc, threadId.data, auth.user.id, parsed.data); if (!first) return; if (!(await rawBodyProtected(sc))) return sendError(res, "degraded_unavailable", "Sharing live references is awaiting its database upgrade");
    const place = await readReferenceablePlace(sc, subjectId);
    if (!place) {
      sendError(res, "not_found", "Place not found");
      return;
    }
    const now = new Date();
    const nowMs = now.getTime();
    if (!(await liveLabelsServable(sc))) {
      res.status(200).json({ ok: false, refusal: "live_intelligence_unavailable", generatedAt: now.toISOString() });
      return;
    }
    const claimTypes = LIVE_REFERENCE_CLAIM_TYPES[kind];
    forgetReleasedScopes(); const envelopes = await readLiveClaimEnvelopes(sc, subjectId, { claimTypes, now }); // the card stays: a scope withdrawn a moment ago is not in it

    let transition: WorldTransition | null = null;
    if (kind === "world_moment") {
      const t = await newestTransition(sc, subjectId, envelopes);
      if (!t.ok) {
        res.status(200).json({ ok: false, refusal: t.reason, generatedAt: now.toISOString() });
        return;
      }
      transition = t.transition;
    }
    // The version record is a pin, not a gate: an unreadable record leaves versionId null.
    const latest = await readLatestVersions(sc, subjectId, claimTypes);
    const built = buildLiveReference({
      kind,
      subject: { id: place.id, name: typeof place.name === "string" ? place.name : null },
      envelopes,
      versions: latest.ok ? latest.versions : null,
      transition,
      note: note ?? null,
      nowMs,
    });
    if (!built.ok) {
      res.status(200).json({ ok: false, refusal: built.refusal, generatedAt: now.toISOString() });
      return;
    }
    // Claim and version reads may have spanned removal or a catalog correction.
    const [currentPlace, currentMember] = await Promise.all([
      readReferenceablePlace(sc, subjectId), isActiveThreadMember(sc, threadId.data, auth.user.id),
    ]);
    if (!currentMember.ok) return sendError(res, "db_error", "Could not read thread membership");
    if (!currentMember.member) return sendError(res, "forbidden", "Not a member of this conversation");
    if (!isDeepStrictEqual(currentPlace, place)) return sendError(res, "not_found", "Place not found");
    const written = await insertLiveReferenceMessage(sc, { threadId: threadId.data, senderId: auth.user.id, reference: built.reference, idempotencyKey: first.key });
    if (!written.ok) { if (written.reason === "repeated" && await answerEarlierCard(res, sc, auth.user.id, await findEarlierCard(sc, threadId.data, auth.user.id, parsed.data))) return; // two at once: the other one was stored
      sendError(res, "db_error", "Could not write the reference");
      return;
    }
    res.status(201).json({
      ok: true,
      messageId: written.messageId,
      createdAt: written.createdAt,
      reference: built.reference,
      versionsPinned: latest.ok,
      generatedAt: now.toISOString(),
    });
  }),
);

router.get(
  "/telegraph/live-references/:messageId",
  asyncHandler(async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    const auth = await requireUser(req, res);
    if (!auth) return;
    const sc = getServiceClient();
    if (!sc) {
      sendError(res, "server_not_configured", "Service client unavailable");
      return;
    }
    if (!(await isFlagEnabled(sc, "telegraph_live_references_enabled"))) {
      sendError(res, "feature_disabled", "Telegraph live references are not enabled");
      return;
    }
    const messageId = uuid.safeParse(req.params.messageId);
    if (!messageId.success) {
      sendError(res, "invalid_payload", "Invalid message id");
      return;
    }
    const read = await readLiveReferenceMessage(sc, messageId.data, auth.user.id);
    if (!read.ok) {
      if (read.reason === "not_found") sendError(res, "not_found", "Reference not found");
      else sendError(res, "db_error", "Could not read the reference");
      return;
    }
    const now = new Date();
    const nowMs = now.getTime();
    const reference = parseLiveReference(read.message.body);
    if (!reference) {
      res.status(200).json({ ok: false, refusal: "malformed_reference", messageId: read.message.id, generatedAt: now.toISOString() });
      return;
    }
    let comparison: LiveReferenceComparison;
    // A persisted live-reference body contains the old subject name and prose.
    // Do not return any of it after catalog withdrawal, even if live data is off.
    if (!(await readReferenceablePlace(sc, reference.subject.id))) {
      sendError(res, "not_found", "Reference not available");
      return;
    }
    let current: { claims: unknown[]; truth: unknown } | null = null;
    if (!(await liveLabelsServable(sc))) {
      comparison = refusedComparison(reference, "live_intelligence_unavailable", nowMs);
    } else {
      const envelopes = await readLiveClaimEnvelopes(sc, reference.subject.id, { claimTypes: LIVE_REFERENCE_CLAIM_TYPES[reference.kind], now });
      comparison = compareLiveReference(reference, envelopes, nowMs);
      current = { claims: envelopes, truth: truthOfEnvelopes(envelopes, nowMs) };
    }
    // The original body contains historical names, notes and claims. A
    // concurrent deletion or a changed history window must hide all of it.
    const [currentMessage, currentPlace] = await Promise.all([
      readLiveReferenceMessage(sc, messageId.data, auth.user.id),
      readReferenceablePlace(sc, reference.subject.id),
    ]);
    if (!currentMessage.ok && currentMessage.reason !== "not_found") {
      return sendError(res, "db_error", "Could not read the reference");
    }
    if (!currentPlace || !currentMessage.ok || !isDeepStrictEqual(read.message, currentMessage.message)) {
      return sendError(res, "not_found", "Reference not found");
    }
    res.status(200).json({
      ok: true,
      messageId: read.message.id,
      threadId: read.message.threadId,
      sharedBy: read.message.senderId,
      reference,
      current,
      comparison,
      generatedAt: now.toISOString(),
    });
  }),
);

export default router;

/**
 * A reference body holds place names, claims and a note. Only 4324 keeps a member from reading the raw row past the
 * checks of the GET above, so nothing is written on a database without exactly that migration. Checked here and not
 * in v2MigrationContracts: a contract on `messages` would hold back ordinary messages.
 */
export const LIVE_REFERENCE_PROTECTION = {
  filename: "4324_telegraph_live_reference_visibility.sql",
  checksum: "eaa972396d43c4d756c8d03e7164d557c0356fd9513efee1d4e1320d37abb3ed",
} as const;
async function rawBodyProtected(sc: any): Promise<boolean> {
  const { data, error } = await sc.from("schema_migration_ledger").select("filename, checksum")
    .eq("filename", LIVE_REFERENCE_PROTECTION.filename).maybeSingle();
  return !error && data?.checksum === LIVE_REFERENCE_PROTECTION.checksum;
}

/**
 * The card an earlier request with this clientId wrote. It is the same request when it is about the same place, in the
 * same way and with the same words; what the place looked like then stays as it was shared.
 */
function findEarlierCard(sc: any, threadId: string, senderId: string, asked: { subjectId: string; kind: string; note?: string; clientId?: string }): Promise<EarlierMessage> {
  return findEarlierMessage(sc, { threadId, senderId, clientId: asked.clientId }, "card", (row) => {
    if (row.msg_type !== LIVE_REFERENCE_MSG_TYPE || row.subtype !== LIVE_REFERENCE_MSG_SUBTYPE) return false;
    if (row.deleted_at) return true;
    const stored = parseLiveReference(row.body);
    return stored !== null && stored.subject.id === asked.subjectId && stored.kind === asked.kind && (stored.note ?? "") === (asked.note ?? "").trim();
  });
}

/**
 * Whoever may not write a text here may not share a card either: a block, a mute, a host's rule, a closed or an encrypted
 * chat. Null when the request has its answer: a refusal, or the card that an earlier request with this clientId wrote.
 */
async function mayShareCard(res: any, sc: any, threadId: string, userId: string, asked: Parameters<typeof findEarlierCard>[3]): Promise<Extract<EarlierMessage, { kind: "none" }> | null> {
  let looked: Promise<EarlierMessage> | undefined;
  const earlier = () => (looked ??= findEarlierCard(sc, threadId, userId, asked));
  const guard = await guardTelegraphThreadWrite(sc, threadId, userId, { groupSend: { text: asked.note }, isRepeat: async () => (await earlier()).kind === "found" });
  if (!guard.ok) { sendThreadWriteRefusal(res, guard); return null; }
  const first = await earlier();
  if (first.kind === "none") return first;
  await answerEarlierCard(res, sc, userId, first);
  return null;
}

/** Answers a card that is in the chat already, or a refused look-up. True when it has answered. Its content goes out only as far as the GET above would show it now. */
async function answerEarlierCard(res: any, sc: any, userId: string, earlier: EarlierMessage): Promise<boolean> {
  if (earlier.kind === "none") return false;
  if (earlier.kind === "refused") { sendError(res, earlier.code, earlier.message); return true; }
  const { row } = earlier;
  const reference = row.deleted_at ? null : parseLiveReference(row.body);
  if (reference) {
    const [now, place] = await Promise.all([readLiveReferenceMessage(sc, row.id, userId), readReferenceablePlace(sc, reference.subject.id)]);
    if (!now.ok && now.reason !== "not_found") { sendError(res, "db_error", "Could not read the reference"); return true; }
    if (!now.ok || !place || now.message.body !== row.body) { sendError(res, "not_found", "Reference not available"); return true; }
  }
  res.status(200).json({
    ok: true, messageId: row.id, createdAt: row.created_at, reference, versionsPinned: Boolean(reference?.claims.some((c) => c.versionId !== null)),
    generatedAt: new Date().toISOString(), idempotentReplay: true, ...(row.deleted_at ? { deleted: true } : {}),
  });
  return true;
}

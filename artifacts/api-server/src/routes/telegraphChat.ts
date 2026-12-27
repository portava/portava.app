/**
 * Telegraph Chat Suggestion routes.
 *
 * GET  /api/threads/:threadId/telegraph/suggestions
 *   Returns active, non-expired suggestions for the authed user in a thread.
 *   Legacy clients can still supply ?message. New clients use the POST
 *   variant with {messageId} so no text enters the request URL.
 *
 * POST /api/threads/:threadId/telegraph/suggestions/:id/dismiss
 * POST /api/threads/:threadId/telegraph/suggestions/:id/add-to-plan
 * POST /api/threads/:threadId/telegraph/suggestions/:id/create-meetup
 * POST /api/threads/:threadId/telegraph/suggestions/:id/start-poll
 *
 * PATCH /api/me/telegraph-chat-settings
 *   { show_telegraph_dm?, show_telegraph_trip?, show_telegraph_circle? }
 *
 * Privacy guarantees:
 *   - Thread membership is verified on every call.
 *   - TelegraphChatPrivacyVerdict gates all suggestion generation.
 *   - No GPS or live location is ever returned.
 *   - Trip/circle context is only used when the caller is a confirmed member.
 */

import { Router, type RequestHandler } from "express";
import { applyLifecycleExclusion, messageKernelEnabled } from "../services/telegraphMessageKernel.js";
import { isStructuredEnvelopeBody } from "../services/messageTranslation.js";
import { KERNEL_INTENT_RECENCY_MS } from "../services/telegraph/contextKernel.js";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { logger as rootLogger } from "../lib/logger.js";
import {
  tripKernelClient,
  readCommandEnvelope,
  executeTripCommand,
  sendKernelRejection,
  setTripVersionHeader,
} from "../domain/trips/commands/tripKernel.js";

const chatLogger = rootLogger.child({ route: "telegraphChat" });
import { requireUser, sendError } from "../lib/http.js"; import { guardTelegraphThreadWrite, sendThreadWriteRefusal } from "../lib/telegraphThreadWrite.js"; import { textOfPayload } from "../domain/telegraph/policies/groupControlsPolicy.js";
import { detectIntent } from "../services/telegraphIntent.js"; import { refuseTripActionIfRestricted } from "../lib/tripTrustGate.js"; import { withoutBlockedSeats } from "../lib/circleSeat.js";
import {
  resolvePrivacyVerdict,
  buildSuggestions,
  checkRateLimit,
  checkCooldown,
  checkCategoryDeclineCooldown,
} from "../services/telegraphChatSuggestions.js";

const router = Router();

const UUID = /^[0-9a-f-]{36}$/i;

// ── helpers ──────────────────────────────────────────────────────────────────

/**
 * The answer a membership check may give, as three outcomes rather than two.
 *
 * census-telegraph §20.7: this helper used to discard the read's error and
 * return a bare boolean. supabase-js RESOLVES on a database error rather than
 * throwing, so an unreadable `message_thread_members` produced
 * `{ data: null, error }`, the `!data` branch fired, and every caller told the
 * traveller *"You are not an active member of this thread"* — a positive,
 * specific statement about their relationship to their own conversation, made
 * from a read that never happened.
 *
 * That is not the T344/T363 defect: it denies rather than admits, and a refusal
 * is not a plausible empty state. It is still false, and it is false in the one
 * direction that matters to somebody who needs the conversation — a 403 tells
 * the client the answer is SETTLED and there is nothing to retry, so the app
 * will not recover when the table does.
 *
 * `unreadable` is the third outcome, and it is the same posture the six reads
 * this file already fixed take (`degraded_unavailable`, the only code
 * `lib/http.ts` marks retryable). §20.7 declined to make this change on the
 * grounds that it alters the contract of live routes; it is made here because
 * the alternative contract — "we assert you are not a member" — is a claim the
 * server is not entitled to, and because the same file already accepted exactly
 * this contract change for its other six reads.
 */
type ThreadMembership = "member" | "not_member" | "unreadable";

async function verifyThreadMember(
  client: any,
  threadId: string,
  userId: string,
): Promise<ThreadMembership> {
  const { data, error } = await withoutBlockedSeats(client, { threadId, userId }, client
    .from("message_thread_members")
    .select("user_id, left_at")
    .eq("thread_id", threadId)
    .eq("user_id", userId)
    .maybeSingle());
  if (error) {
    chatLogger.error({ threadId, userId, message: (error as any).message }, "thread membership read failed");
    return "unreadable";
  }
  if (!data) return "not_member";
  return (data as any).left_at === null ? "member" : "not_member";
}

/**
 * The refusal every caller of `verifyThreadMember` sends, in one place so the
 * two outcomes cannot drift apart at five call sites. Returns true when it
 * refused, so the caller reads as one line.
 */
function refuseUnlessMember(res: any, membership: ThreadMembership, deniedMessage: string): boolean {
  if (membership === "member") return false;
  if (membership === "unreadable") {
    sendError(
      res,
      "degraded_unavailable",
      "We could not check your membership of this conversation just now. Please try again shortly.",
    );
    return true;
  }
  sendError(res, "forbidden", deniedMessage);
  return true;
}

/**
 * Retire a suggestion card that the caller has just acted on.
 *
 * Returns whether the retirement actually landed. All three action handlers
 * discarded this result, and the card is what the client renders: an un-retired
 * card stays on screen offering to do the thing that has already been done, so
 * the next tap adds a second plan item, a second meetup or a second poll.
 *
 * It is deliberately NOT a refusal. By the time this runs, the action's own
 * primary write is already committed, and answering 500 would make a retrying
 * client repeat that write — the duplicate this exists to prevent. So the
 * handlers stay 200 and report `suggestionRetired` instead, which is a fact the
 * client can act on rather than a silence it cannot see.
 */
async function markSuggestionActed(
  client: any,
  suggestionId: string,
  userId: string,
): Promise<boolean> {
  const { data, error } = await client
    .from("telegraph_chat_suggestions")
    .update({ status: "acted", acted_on_at: new Date().toISOString() })
    .eq("id", suggestionId)
    .eq("user_id", userId)
    .eq("status", "shown")
    .select("id, status").maybeSingle();
  if (error || data?.id !== suggestionId || data.status !== "acted") {
    chatLogger.error({ err: error, suggestionId, userId },
      "suggestion acted-retirement failed — the card stays on screen and a repeat tap would duplicate the action");
    return false;
  }
  return true;
}

// ── GET /api/threads/:threadId/telegraph/suggestions ─────────────────────────

const listSuggestions: RequestHandler<{threadId: string}> = async (req, res) => {
  res.set("Cache-Control", "private, no-store").vary("Authorization");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;
  const { threadId } = req.params;

  if (!UUID.test(threadId)) {
    sendError(res, "invalid_payload", "Invalid threadId");
    return;
  }

  // Verify active membership
  const membership = await verifyThreadMember(client, threadId, user.id);
  if (refuseUnlessMember(res, membership, "You are not an active member of this thread")) return;

  let messageText: string | null = null; // GET only returns stored cards; ?message= from older apps is ignored (D43-4).
  if (req.method === "POST") {
    const input = z.object({messageId: z.string().regex(UUID)}).strict().safeParse(req.body);
    if (!input.success || req.query.message !== undefined) {
      sendError(res, "invalid_payload", "Supply the sent message ID only.");
      return;
    }
    if (!await mayUseSuggestion(client, threadId, user.id, res, false)) return;
    // Same recent-text and unsend rules as the context kernel. Only the
    // viewer's own sent messages qualify, including after a rejoin.
    const kernelOn = await messageKernelEnabled(client);
    const query = client.from("messages").select("body")
      .eq("id", input.data.messageId).eq("thread_id", threadId)
      .eq("sender_id", user.id).eq("msg_type", "text").is("deleted_at", null)
      .gte("created_at", new Date(Date.now() - KERNEL_INTENT_RECENCY_MS).toISOString());
    const { data, error } = await applyLifecycleExclusion(query, kernelOn).maybeSingle();
    if (error) {
      sendError(res, "degraded_unavailable", "Unable to check this message.");
      return;
    }
    if (typeof data?.body !== "string" || isStructuredEnvelopeBody(data.body)) {
      sendError(res, "not_found", "Message unavailable.");
      return;
    }
    messageText = data.body.slice(0, 200);
  }

  if (messageText && messageText.trim().length >= 6 && !isStructuredEnvelopeBody(messageText)) {
    const intent = detectIntent(messageText);
    if (intent) {
      const verdict = await resolvePrivacyVerdict(client, user.id, threadId);
      if (verdict.canShowRecommendation) {
        const withinLimit = await checkRateLimit(client, user.id, threadId);
        const notInCooldown = await checkCooldown(
          client,
          user.id,
          threadId,
          intent.intent,
        );
        if (withinLimit && notInCooldown) {
          const allCards = buildSuggestions(user.id, threadId, intent, verdict);
          // Filter out categories the user has declined within the last 24 hours
          const cards: typeof allCards = [];
          for (const card of allCards) {
            const categoryOk = await checkCategoryDeclineCooldown(client, user.id, card.category);
            if (categoryOk) cards.push(card);
          }
          if (cards.length > 0) {
            const rows = cards.map((c) => ({
              thread_id: threadId,
              user_id: user.id,
              trip_id: verdict.tripId ?? null,
              circle_id: verdict.circleOwnerId ?? null,
              intent_type: c.intent_type,
              title: c.title,
              reason: c.reason,
              category: c.category,
              action_type: c.action_type,
              location_context: c.location_context ?? null,
              time_context: c.time_context ?? null,
              status: "shown",
            }));
            // The cards just built are surfaced ONLY by the re-read below, so a
            // failed insert resolves (supabase-js does not throw) and the
            // handler goes on to answer `{ suggestions: [] }` 200 — "you have
            // none" — about cards it had just decided to show. That is the same
            // defect the re-read's own error branch closes 20 lines down, on the
            // write limb instead of the read limb, so it gets the same answer:
            // `degraded_unavailable`, the only code `lib/http.ts`
            // RETRYABLE_CODES marks retryable.
            const { error: insertErr } = await client
              .from("telegraph_chat_suggestions")
              .insert(rows);
            if (insertErr) {
              chatLogger.error({ err: insertErr, threadId, userId: user.id },
                "telegraph suggestion insert failed — refusing rather than answering that there are none");
              sendError(res, "degraded_unavailable",
                "We could not load Telegraph suggestions right now. Please try again shortly.");
              return;
            }
          }
        }
      }
    }
  }

  const queryAt = Date.now();
  const { data: suggestions, error: suggestionsErr } = await client
    .from("telegraph_chat_suggestions")
    .select(
      "id, trip_id, intent_type, title, reason, category, action_type, location_context, time_context, created_at, expires_at",
    )
    .eq("user_id", user.id)
    .eq("thread_id", threadId)
    .eq("status", "shown")
    .gt("expires_at", new Date(queryAt).toISOString())
    .order("created_at", { ascending: false })
    .limit(2);

  if (suggestionsErr) {
    chatLogger.error({ err: suggestionsErr, threadId, userId: user.id },
      "telegraph suggestions read failed — refusing rather than answering that there are none");
    sendError(res, "degraded_unavailable",
      "We could not load Telegraph suggestions right now. Please try again shortly.");
    return;
  }
  // Recheck permission after the read, then check expiry again after the permission lookup.
  const verdict = suggestions?.length ? await mayUseSuggestion(client, threadId, user.id, res, false) : null;
  if (suggestions?.length && !verdict) return;
  const trip = verdict?.canUseTripContext ? verdict.tripId : null;
  const respondAt = Date.now();
  res.status(200).json({ userId: user.id, threadId,
    suggestions: (suggestions ?? []).filter(row => Date.parse(row.expires_at) > respondAt
      && (!row.trip_id || row.trip_id === trip)).map(row => ({ ...row, trip_id: trip })) });
};
router.get("/threads/:threadId/telegraph/suggestions", listSuggestions);
router.post("/threads/:threadId/telegraph/suggestions", listSuggestions);

// ── POST .../dismiss ──────────────────────────────────────────────────────────

router.post(
  "/threads/:threadId/telegraph/suggestions/:suggestionId/dismiss",
  async (req, res) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;
    const { threadId, suggestionId } = req.params;

    if (!UUID.test(threadId) || !UUID.test(suggestionId)) {
      sendError(res, "invalid_payload", "Invalid ID");
      return;
    }

    const membership = await verifyThreadMember(client, threadId, user.id);
    if (refuseUnlessMember(res, membership, "Not a thread member")) return;

    // Fetch suggestion data before updating so we can write the preference event.
    // The event is best-effort (see the warn below), so a failed READ does not
    // refuse the dismiss — but it must not be indistinguishable from "there was
    // no such suggestion", which is what discarding the error made it.
    const { data: suggestion, error: suggestionErr } = await client
      .from("telegraph_chat_suggestions")
      .select("category, intent_type, status")
      .eq("id", suggestionId)
      .eq("user_id", user.id)
      .eq("thread_id", threadId)
      .maybeSingle();
    if (suggestionErr) {
      chatLogger.error({ err: suggestionErr, suggestionId, threadId },
        "dismiss preference read failed — no preference event will be written, and that is a failure, not an absent suggestion");
    }

    // PostgREST does not treat a zero-row UPDATE as an error, so the update
    // below cannot tell "dismissed" from "there was nothing of yours to
    // dismiss" — and this handler answered `{ ok: true }` for a suggestion that
    // does not exist, or belongs to someone else, where all three sibling
    // actions answer `not_found`. The read above is scoped to the SAME three
    // columns the update is (id, user_id, thread_id), so when it SUCCEEDED and
    // found nothing, nothing was there. A FAILED read is deliberately not
    // refused here — that is what the comment above it says, and the whole
    // point of binding its error was to stop an outage reading as absence.
    if (!suggestionErr && !suggestion) {
      sendError(res, "not_found", "Suggestion not found");
      return;
    }

    if (suggestion?.status === "dismissed") {
      res.status(200).json({ ok: true, userId: user.id, threadId, suggestionId });
      return;
    }
    const { data: dismissed, error } = await client
      .from("telegraph_chat_suggestions")
      .update({ status: "dismissed", dismissed_at: new Date().toISOString() })
      .eq("id", suggestionId)
      .eq("user_id", user.id)
      .eq("thread_id", threadId)
      .eq("status", "shown")
      .select("id, status").maybeSingle();

    if (error) {
      sendError(res, "db_error", "Failed to dismiss suggestion", { exposeDetail: true });
      return;
    }

    if (dismissed?.id !== suggestionId || dismissed.status !== "dismissed") {
      // A second caller can win between the lookup and the conditional
      // update. Acknowledge that receipt without writing another signal.
      const {data: latest, error: readError} = await client.from("telegraph_chat_suggestions")
        .select("status").eq("id", suggestionId).eq("thread_id", threadId).eq("user_id", user.id).maybeSingle();
      if (readError) sendError(res, "degraded_unavailable", "Could not confirm dismissal.");
      else if (latest?.status === "dismissed") res.status(200).json({ok:true, userId:user.id, threadId, suggestionId});
      else sendError(res, "not_found", "Suggestion no longer available");
      return;
    }

    // Write preference event so the learning system can down-rank this category
    // and the 24-hour cooldown suppresses the same category from resurfacing (best-effort).
    if (suggestion) {
      const { error: evtError } = await client.from("user_preference_events").insert({
        user_id:           user.id,
        recommendation_id: suggestionId,
        category:          (suggestion as any).category ?? "unknown",
        signal:            "dismiss",
        created_at:        new Date().toISOString(),
      });
      if (evtError) chatLogger.warn({ err: evtError, suggestionId }, "dismiss preference event insert failed (best-effort)");
    }

    res.status(200).json({ ok: true, userId: user.id, threadId, suggestionId });
  },
);

// ── POST .../add-to-plan ──────────────────────────────────────────────────────

const AddToPlanSchema = z.object({
  tripId: z.string().regex(UUID, "tripId must be a valid UUID"),
  title: z.string().max(200).optional(),
  dayDate: z.string().optional(),
  startsAt: z.string().optional(),
});

router.post(
  "/threads/:threadId/telegraph/suggestions/:suggestionId/add-to-plan",
  async (req, res) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;
    const { threadId, suggestionId } = req.params;

    if (!UUID.test(threadId) || !UUID.test(suggestionId)) {
      sendError(res, "invalid_payload", "Invalid ID");
      return;
    }

    const membership = await verifyThreadMember(client, threadId, user.id);
    if (refuseUnlessMember(res, membership, "Not a thread member")) return;

    const parsed = AddToPlanSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
      return;
    }
    const { tripId, title, dayDate, startsAt } = parsed.data;

    // Verify the acting user is an accepted member of the chosen trip.
    // §20.7 again: an unreadable `trip_members` used to answer "You are not an
    // accepted member of that trip" from a read that never happened.
    const { data: tripMembership, error: tripMembershipErr } = await client
      .from("trip_members")
      .select("role, status")
      .eq("trip_id", tripId)
      .eq("user_id", user.id)
      .eq("status", "accepted")
      .in("role", ["owner", "co_host", "member"])
      .maybeSingle();
    if (tripMembershipErr) {
      chatLogger.error(
        { threadId, tripId, userId: user.id, message: (tripMembershipErr as any).message },
        "trip membership read failed",
      );
      sendError(
        res,
        "degraded_unavailable",
        "We could not check your membership of that trip just now. Please try again shortly.",
      );
      return;
    }
    if (!tripMembership) {
      sendError(res, "forbidden", "You are not an accepted member of that trip");
      return;
    } if (await refuseTripActionIfRestricted(res, client, tripId, user.id, "change_shared_plan")) return; // census-trips §85 (lead ruling D-24/D-24a)

    // Load suggestion for title/context
    const { data: suggestion, error: suggestionErr } = await client
      .from("telegraph_chat_suggestions")
      .select("id, title, location_context, time_context, trip_id")
      .eq("id", suggestionId)
      .eq("user_id", user.id)
      .eq("thread_id", threadId)
      .eq("status", "shown")
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();
    if (suggestionErr) {
      chatLogger.error({ err: suggestionErr, suggestionId, threadId },
        "suggestion read failed on the add-to-trip path — refusing rather than reporting the suggestion as nonexistent");
      sendError(res, "degraded_unavailable",
        "We could not open that suggestion right now. Please try again shortly.");
      return;
    }
    if (!suggestion) {
      if (await answerWithPlannedCard(client, res, suggestionId, threadId, user.id, tripId)) return; // the first reply was lost, or another device was first
      sendError(res, "not_found", "Suggestion not found");
      return;
    }
    const verdict = await mayUseSuggestion(client, threadId, user.id, res, true);
    if (!verdict) return;
    if ((verdict.canUseTripContext && verdict.tripId !== tripId)
      || (suggestion.trip_id && (!verdict.canUseTripContext || suggestion.trip_id !== tripId))) {
      sendError(res, "forbidden", "This suggestion belongs to a different trip.");
      return;
    }

    if (await answerWithPlannedCard(client, res, suggestionId, threadId, user.id, tripId)) return;
    const itemTitle = title ?? (suggestion as any).title ?? "Telegraph suggestion";

    // Trip Kernel path (§4.1 ADD_PLAN, capability crew). The thread-member and
    // trip-member checks above are the authorization; the kernel re-checks
    // crew. The direct insert names eight columns and leaves category, status,
    // sort_order, visibility, lock_type and location_is_private at their table
    // defaults; the kernel's defaults are the same values, and
    // location_is_private is sent explicitly so the row matches under a 2500
    // function too. Off => the insert below.
    const kernel = await tripKernelClient();
    let kernelPlanItem: { id: string; title: string } | null = null;
    if (kernel) {
      const env = readCommandEnvelope(req);
      if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
      const r = await executeTripCommand(kernel, {
        commandId: randomUUID(),
        tripId,
        actorUserId: user.id,   // always from token
        expectedTripVersion: env.expectedTripVersion,
        idempotencyKey: env.idempotencyKey,
        type: "ADD_PLAN",
        payload: {
          title: itemTitle,
          source_type: "telegraph",
          source_id: suggestionId,
          day_date: dayDate ?? null,
          starts_at: startsAt ?? null,
          notes: (suggestion as any).location_context ?? null,
          location_is_private: true,
        },
      });
      if (!r.ok) {
        if (CARD_TAKEN.test(r.detail ?? "") && await answerWithPlannedCard(client, res, suggestionId, threadId, user.id, tripId)) return; if (await answerForGoneCard(res, r.detail, () => answerWithPlannedCard(client, res, suggestionId, threadId, user.id, tripId))) return;
        sendKernelRejection(res, r, req.log);
        return;
      }
      setTripVersionHeader(res, r.version);
      kernelPlanItem = { id: r.result.id, title: r.result.title };
    }

    // trip-kernel:legacy-path — flag-off twin of ADD_PLAN above.
    const { data: planItem, error: planErr } = kernelPlanItem
      ? { data: kernelPlanItem, error: null }
      : await client
      .from("trip_plan_items")
      .insert({
        trip_id: tripId,
        creator_id: user.id,
        title: itemTitle,
        source_type: "telegraph",
        source_id: suggestionId,
        day_date: dayDate ?? null,
        starts_at: startsAt ?? null,
        notes: (suggestion as any).location_context ?? null,
      })
      .select("id, title")
      .single();

    if (planErr) {
      if (planErr.code === "23505" && await answerWithPlannedCard(client, res, suggestionId, threadId, user.id, tripId)) return; if (await answerForGoneCard(res, planErr.message, () => answerWithPlannedCard(client, res, suggestionId, threadId, user.id, tripId))) return;
      sendError(res, "db_error", "Failed to add to plan", { exposeDetail: true });
      return;
    }

    // Mark suggestion as acted
    const suggestionRetired = await markSuggestionActed(client, suggestionId, user.id);

    res.status(200).json({ ok: true, userId: user.id, threadId, suggestionId, tripId, planItem, suggestionRetired });
  },
);

// ── POST .../create-meetup ────────────────────────────────────────────────────

router.post(
  "/threads/:threadId/telegraph/suggestions/:suggestionId/create-meetup",
  async (req, res) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;
    const { threadId, suggestionId } = req.params;

    if (!UUID.test(threadId) || !UUID.test(suggestionId)) {
      sendError(res, "invalid_payload", "Invalid ID");
      return;
    }

    const membership = await verifyThreadMember(client, threadId, user.id);
    if (refuseUnlessMember(res, membership, "Not a thread member")) return;

    const { data: suggestion, error: suggestionErr } = await client
      .from("telegraph_chat_suggestions")
      .select("id, title, location_context, time_context, trip_id, circle_id")
      .eq("id", suggestionId)
      .eq("user_id", user.id)
      .eq("thread_id", threadId)
      .eq("status", "shown")
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();
    if (suggestionErr) {
      chatLogger.error({ err: suggestionErr, suggestionId, threadId },
        "suggestion read failed on the meetup prefill path — refusing rather than reporting the suggestion as nonexistent");
      sendError(res, "degraded_unavailable",
        "We could not open that suggestion right now. Please try again shortly.");
      return;
    }
    if (!suggestion) {
      sendError(res, "not_found", "Suggestion not found");
      return;
    }
    const verdict = await mayUseSuggestion(client, threadId, user.id, res, true);
    if (!verdict) return;
    if (suggestion.trip_id && (!verdict.canUseTripContext || verdict.tripId !== suggestion.trip_id)) {
      sendError(res, "forbidden", "This suggestion belongs to a different trip.");
      return;
    }

    // Return prefill data — actual meetup created by the meetup endpoint after user confirms
    const prefill = {
      title: (suggestion as any).title ?? "",
      location: (suggestion as any).location_context ?? "",
      suggestedTime: (suggestion as any).time_context ?? null,
      tripId: verdict.canUseTripContext ? verdict.tripId : null,
      threadId,
    };

    // Mark as acted
    const suggestionRetired = await markSuggestionActed(client, suggestionId, user.id);

    res.status(200).json({ ok: true, userId: user.id, threadId, suggestionId, prefill, suggestionRetired });
  },
);

// ── POST .../start-poll ───────────────────────────────────────────────────────

const StartPollSchema = z.object({
  options: z
    .array(z.string().max(100))
    .min(2)
    .max(6)
    .default(["Morning", "Afternoon", "Evening"]),
  question: z.string().max(200).optional(),
});

router.post(
  "/threads/:threadId/telegraph/suggestions/:suggestionId/start-poll",
  async (req, res) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;
    const { threadId, suggestionId } = req.params;

    if (!UUID.test(threadId) || !UUID.test(suggestionId)) {
      sendError(res, "invalid_payload", "Invalid ID");
      return;
    }

    const membership = await verifyThreadMember(client, threadId, user.id);
    if (refuseUnlessMember(res, membership, "Not a thread member")) return;

    // Never write server-readable plaintext into an end-to-end encrypted thread.
    // A direct thread can be e2ee and telegraph suggestions surface in DMs, so a
    // poll body (JSON plaintext) would violate the E2EE invariant (audit MSG-3).
    // Mirror the messaging media/text handlers' e2ee_thread refusal.
    const { data: threadMeta, error: threadMetaErr } = await client
      .from("message_threads")
      .select("is_e2ee")
      .eq("id", threadId)
      .maybeSingle();
    if (threadMetaErr) {
      // An unreadable flag read as `is_e2ee: false` and let a plaintext poll
      // body through the one gate that exists to stop it. Same refusal as
      // routes/messaging.ts on the media path, which binds this identical read.
      chatLogger.error({ err: threadMetaErr, threadId },
        "thread E2EE flag read failed on the poll path — refusing rather than admitting plaintext into an E2EE thread");
      sendError(res, "degraded_unavailable",
        "We could not verify this conversation right now. Please try again shortly.");
      return;
    }
    if ((threadMeta as any)?.is_e2ee === true) {
      sendError(res, "e2ee_thread", "Polls are not supported on end-to-end encrypted threads");
      return;
    }

    const parsed = StartPollSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
      return;
    }

    const { options, question } = parsed.data;

    const { data: suggestion, error: suggestionErr } = await client
      .from("telegraph_chat_suggestions")
      .select("id, title")
      .eq("id", suggestionId)
      .eq("user_id", user.id)
      .eq("thread_id", threadId)
      .eq("status", "shown")
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();
    if (suggestionErr) {
      chatLogger.error({ err: suggestionErr, suggestionId, threadId },
        "suggestion read failed on the poll path — refusing rather than reporting the suggestion as nonexistent");
      sendError(res, "degraded_unavailable",
        "We could not open that suggestion right now. Please try again shortly.");
      return;
    }
    if (!suggestion) { if (await answerWithPostedPoll(client, res, suggestionId, threadId, user.id)) return; // the first reply was lost, or another device was first
      sendError(res, "not_found", "Suggestion not found");
      return;
    }
    if (!await mayUseSuggestion(client, threadId, user.id, res, true)) return;

    const guard = await guardTelegraphThreadWrite(client, threadId, user.id, { groupSend: { text: textOfPayload({ question, options, title: (suggestion as { title?: unknown }).title }) } }); if (!guard.ok) { sendThreadWriteRefusal(res, guard); return; } // census-telegraph §42: the shared send guard — the messaging stop, the 1:1 block and the burst limit this door lacked — run last, so a refused or invalid request never spends a send. Then post the poll card (body is JSON-encoded).
    const pollBody = JSON.stringify({
      type: "time_poll",
      question: question ?? `When works for everyone? (${(suggestion as any).title})`,
      options,
      votes: {},
      createdBy: user.id,
    });

    const { data: msg, error: msgErr } = await client
      .from("messages")
      .insert({ id: pollMessageId(suggestionId), // one card, one message: a second insert collides with the first
        thread_id: threadId,
        sender_id: user.id,
        body: pollBody,
      })
      .select("id")
      .single();

    if (msgErr) { if (msgErr.code === "23505" && await answerWithPostedPoll(client, res, suggestionId, threadId, user.id)) return; if (await answerForGoneCard(res, msgErr.message, () => answerWithPostedPoll(client, res, suggestionId, threadId, user.id))) return;
      sendError(res, "db_error", "Failed to create poll", { exposeDetail: true });
      return;
    }

    // Mark suggestion as acted
    const suggestionRetired = await markSuggestionActed(client, suggestionId, user.id);

    res.status(200).json({ ok: true, userId: user.id, threadId, suggestionId, messageId: (msg as any).id, options, suggestionRetired });
  },
);

async function mayUseSuggestion(
  client: Parameters<typeof resolvePrivacyVerdict>[0], threadId: string, userId: string,
  res: import("express").Response, action: boolean,
) {
  const verdict = await resolvePrivacyVerdict(client, userId, threadId);
  if (verdict.canShowRecommendation) return verdict;
  if (verdict.reason === "telegraph_settings_unavailable" || verdict.reason === "thread_not_found") {
    sendError(res, "degraded_unavailable", "Unable to verify chat suggestions. Try again.");
  } else if (action) {
    sendError(res, "forbidden", "This suggestion is no longer available.");
  } else {
    res.status(200).json({ userId, threadId, suggestions: [] });
  }
  return null;
}

const SettingsSchema = z.object({
  show_telegraph_dm: z.boolean(),
  show_telegraph_trip: z.boolean(),
  show_telegraph_circle: z.boolean(),
});
const SettingsPatch = SettingsSchema.partial().strict();
const settingsColumns = "id, show_telegraph_dm, show_telegraph_trip, show_telegraph_circle";

function sendSettings(res: import("express").Response, userId: string, row: unknown,
  expected: z.infer<typeof SettingsPatch> = {}) {
  const parsed = SettingsSchema.safeParse(row);
  if (!parsed.success || (row as {id?: unknown})?.id !== userId ||
      Object.entries(expected).some(([key, value]) => parsed.data[key as keyof typeof parsed.data] !== value)) {
    sendError(res, "degraded_unavailable", "Unable to confirm Telegraph settings. Check your settings again.");
    return;
  }
  res.set("Cache-Control", "private, no-store").vary("Authorization");
  res.status(200).json({ ok: true, userId, settings: parsed.data });
}

router.get("/me/telegraph-chat-settings", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;
  const { data, error } = await client.from("profiles").select(settingsColumns).eq("id", user.id).maybeSingle();
  sendSettings(res, user.id, error ? null : data);
});

router.patch("/me/telegraph-chat-settings", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const parsed = SettingsPatch.safeParse(req.body);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    sendError(res, "invalid_payload", "Choose at least one valid chat setting.");
    return;
  }

  // Return the row changed by this statement. A filtered update can affect
  // zero profiles even when the database reports no error.
  const { data, error } = await client.from("profiles").update(parsed.data)
    .eq("id", user.id).select(settingsColumns).maybeSingle();
  sendSettings(res, user.id, error ? null : data, parsed.data);
});

export default router;

/**
 * The id of the one poll message a suggestion can become (D43-1). Two devices, or a second tap after the card
 * could not be retired, then meet on the primary key instead of posting twice. The suggestion id is private to
 * its owner, so nobody else can take this id first.
 */
export function pollMessageId(suggestionId: string): string {
  const h = createHash("sha256").update(`telegraph-suggestion-poll:${suggestionId.toLowerCase()}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Answer with the poll this suggestion already became. False, with nothing sent, when there is none. */
async function answerWithPostedPoll(
  client: any, res: import("express").Response, suggestionId: string, threadId: string, userId: string,
): Promise<boolean> {
  const { data, error } = await client.from("messages").select("id, body")
    .eq("id", pollMessageId(suggestionId)).eq("thread_id", threadId).eq("sender_id", userId).maybeSingle();
  if (error) {
    chatLogger.error({ err: error, suggestionId, threadId }, "posted poll could not be read back");
    sendError(res, "degraded_unavailable", "We could not check that poll right now. Please try again shortly.");
    return true;
  }
  if (!data) return false;
  let options: unknown;
  try { options = JSON.parse(data.body)?.options; } catch { /* edited or withdrawn since: the id is still the answer */ }
  const suggestionRetired = await suggestionIsRetired(client, suggestionId, userId);
  res.status(200).json({ ok: true, userId, threadId, suggestionId, messageId: data.id, options: Array.isArray(options) ? options : [], suggestionRetired, replayed: true });
  return true;
}

/** Retire the card if it is still shown. A card that is already acted on counts as retired and logs nothing. */
async function suggestionIsRetired(client: any, suggestionId: string, userId: string): Promise<boolean> {
  const { data, error } = await client.from("telegraph_chat_suggestions").select("status").eq("id", suggestionId).eq("user_id", userId).maybeSingle();
  if (!error && data && data.status !== "shown") return true;
  return markSuggestionActed(client, suggestionId, userId);
}

/** The two unique indexes a repeated card can meet: one per trip (2420), one across trips (4453). */
const CARD_TAKEN = /trip_plan_items_(source_uniq|telegraph_card_once)/;

/**
 * Answer for a card this traveler already turned into a plan item (D43-1): the same item for the same trip, a
 * refusal for another trip. False, with nothing sent, when the card has no active plan item.
 */
async function answerWithPlannedCard(
  client: any, res: import("express").Response, suggestionId: string, threadId: string, userId: string, tripId: string,
): Promise<boolean> {
  const { data, error } = await client.from("trip_plan_items").select("id, title, trip_id")
    .eq("source_type", "telegraph").eq("source_id", suggestionId).eq("creator_id", userId).is("removed_at", null).limit(2);
  const card = error || !data?.length ? null : await client.from("telegraph_chat_suggestions").select("id")
    .eq("id", suggestionId).eq("user_id", userId).eq("thread_id", threadId).maybeSingle();
  if (error || card?.error) {
    chatLogger.error({ err: error ?? card.error, suggestionId, threadId }, "planned suggestion could not be read back");
    sendError(res, "degraded_unavailable", "We could not check your plans right now. Please try again shortly.");
    return true;
  }
  if (!card?.data) return false;
  const item = data.find((row: { trip_id: string }) => row.trip_id === tripId);
  if (!item) {
    sendError(res, "conflict", "You already added this suggestion to another trip.");
    return true;
  }
  const suggestionRetired = await suggestionIsRetired(client, suggestionId, userId);
  res.status(200).json({ ok: true, userId, threadId, suggestionId, tripId, planItem: { id: item.id, title: item.title }, suggestionRetired, replayed: true });
  return true;
}

/**
 * Answer when the database looked at the card again in the insert itself and refused it (4453 for a plan item, 4454 for
 * a poll). It is recognised by its words: a missing privilege has the same code, 42501, and is a fault of the server.
 * If another device was first, what the card `became` is the answer.
 */
async function answerForGoneCard(res: import("express").Response, refusal: string | undefined, became: () => Promise<boolean>): Promise<boolean> {
  if (!/^This suggestion is no longer available/.test(refusal ?? "")) return false;
  if (!await became()) sendError(res, "forbidden", "This suggestion is no longer available.");
  return true;
}

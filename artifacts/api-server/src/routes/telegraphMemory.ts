/**
 * Telegraph §10 — save to Memory, and the end-of-night recap.
 *
 *   POST /api/me/memory-drafts   §10.2: promote ONE saved message into a
 *                                PRIVATE Memory draft.
 *   GET  /api/threads/:threadId/recap   §10.3: the end-of-night recap for a
 *                                confirmed plan window. A READ. Writes nothing.
 *
 * ── WHY THE DRAFT ROUTE TAKES ONE MESSAGE ID ────────────────────────────────
 * §10.2: "Telegraph never automatically converts whole conversations into
 * Memories." This route is the only thing in the Telegraph tree that writes a
 * `memories` row, it takes `messageId` (singular, not an array, not a
 * threadId), and it writes exactly one row per call with
 * `state='draft'` and `visibility='only_me'` as literals. A caller cannot ask
 * for a published Memory, cannot ask for a visible one, and cannot ask for a
 * whole thread.
 *
 * ── RE-AUTHORIZATION AT PROMOTION ───────────────────────────────────────────
 * A save is not a permanent grant. The message is re-read at promotion time
 * and refused when the caller is no longer an active member of its thread,
 * when it has been deleted, or when it is outside the caller's §14.3 window —
 * the same three rules `GET /me/saved-messages` applies.
 */
import { Router } from "express"; import { withholdLocationAcrossBlocks } from "../services/telegraph/locationAcrossBlocks.js"; import { isSharedCardRow, sharedCardTitleFor } from "../services/telegraph/sharedCardTruth.js"; // PR-TREL-5; census-telegraph T448 (lane w-tg-cardtruth)
import { z } from "zod";
import { requireUser, sendError } from "../lib/http.js";
import { getServiceClient } from '../lib/supabase.js'; import { openMeetupsInPages, readMeetupTripPeople } from '../lib/meetupTripAccess.js'; import { coalescingClient } from '../services/telegraph/coalescedReads.js';
import { readLiveMessageSource, readMemoryMessageSource } from '../services/telegraph/memorySource.js';
import { asyncHandler } from "../lib/asyncHandler.js";
import { recapPeopleChoices, recapSourceChoices } from '../services/telegraph/recapCuration.js';
import { negotiateStoredMessageRows } from '../services/telegraph/platformReadDecorations.js';
import { isFlagEnabled } from '../lib/featureFlags.js';
import { logger as rootLogger } from "../lib/logger.js"; import { circleSeatRefusal, seatErrorCode, withoutBlockedSeats } from "../lib/circleSeat.js";
import {
  buildRecap,
  draftTitleFor,
  memoryDraftRow,
  recapHeadline,
  type DraftSource,
  type RecapRow,
} from "../services/telegraph/memoryNotes.js";
import {
  applyHistoryWindow,
  historyBoundEnabled,
  membershipSelect,
  visibleFromOf,
  withinWindow,
} from "../services/groupChatHistoryBound.js";

const log = rootLogger.child({ route: "telegraphMemory" });
const router = Router();

const UUID = /^[0-9a-f-]{36}$/i;

/** How many rows a recap window scans. */
export const RECAP_SCAN_LIMIT = 400;

const DraftSchema = z.object({
  /** SINGULAR. §10.2 has no bulk form and neither does this. */
  messageId: z.string().regex(UUID),
  title: z.string().max(120).nullish(),
  caption: z.string().max(1000).nullish(),
});

router.get('/me/memory-drafts/:memoryId/source', asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res); if (!auth) return;
  if (!UUID.test(String(req.params.memoryId))) { sendError(res, 'invalid_payload', 'Invalid Memory'); return; }
  try {
    const source = await readMemoryMessageSource(getServiceClient() ?? auth.client, auth.user.id, String(req.params.memoryId), req.headers);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ source });
  } catch { sendError(res, 'degraded_unavailable', 'Could not load the saved source. Please try again.'); }
}));

// ── POST /api/me/memory-drafts ───────────────────────────────────────────────

router.post(
  "/me/memory-drafts",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;

    // A body naming a thread or a list is refused BY NAME, so the absence of a
    // bulk path is visible to a caller rather than only to a reader of the code.
    const body = req.body ?? {};
    for (const forbidden of ["threadId", "messageIds", "conversationId", "all"]) {
      if (Object.prototype.hasOwnProperty.call(body, forbidden)) {
        sendError(
          res,
          "invalid_payload",
          `"${forbidden}" is not accepted. §10.2: Telegraph never converts whole conversations into Memories; promote one message at a time.`,
        );
        return;
      }
    }

    const parsed = DraftSchema.safeParse(body);
    if (!parsed.success) {
      sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "messageId is required");
      return;
    }

    const { data: msg, error: msgErr } = await client
      .from("messages")
      .select("id, thread_id, sender_id, body, content_ref, created_at, deleted_at, msg_type, subtype, media_type, media_url")
      .eq("id", parsed.data.messageId)
      .maybeSingle();
    if (msgErr) {
      sendError(res, "db_error", "Could not read that message");
      return;
    }
    if (!msg || (msg as any).deleted_at) {
      sendError(res, "not_found", "That message is not available");
      return;
    }
    const m = (await withholdLocationAcrossBlocks(client, user.id, [msg as any])).rows[0] as any; // PR-TREL-5: a draft from someone's location across a block carries no place

    // Re-authorize: active membership plus the §14.3 window.
    const boundOn = await historyBoundEnabled(client);
    const { data: membership, error: memErr } = await withoutBlockedSeats(client, { threadId: m.thread_id, userId: user.id }, client
      .from("message_thread_members")
      .select(membershipSelect("user_id, left_at", boundOn))
      .eq("thread_id", m.thread_id)
      .eq("user_id", user.id)
      .maybeSingle());
    if (memErr) {
      sendError(res, seatErrorCode(memErr), "Could not verify your access to that message");
      return;
    }
    if (!membership || (membership as any).left_at !== null) {
      sendError(res, "forbidden", "You no longer have access to that message");
      return;
    }
    const visibleFrom = visibleFromOf(membership as any, boundOn);
    // Q6, on Memory's DIRECT RETRIEVAL of one message. Saving the caller's own
    // earlier message to Memory discloses the caller's own words back to them.
    // ACTIVE membership is checked immediately above and still refuses first —
    // a departed member cannot reach this line for any message, own or not.
    if (!withinWindow(m.created_at, visibleFrom, { senderId: m.sender_id, viewerId: user.id })) {
      sendError(res, "forbidden", "That message is outside your history window");
      return;
    }

    const source: DraftSource =
      m.media_url && m.media_type ? "media"
      : (m.msg_type === "location" || m.subtype === "discovery_card") ? "place_share"
      : m.msg_type === "voice" ? "voice_note"
      : "message";

    const row = memoryDraftRow({
      messageId: m.id,
      ownerId: user.id,
      title: parsed.data.title ?? draftTitleFor(source, null), // The current source is resolved separately; no private snapshot in a durable title.
      caption: parsed.data.caption ?? null,
      occurredAt: m.created_at ?? null,
      source,
    });

    const drafted = await createDraftThroughKernel(req, client, user.id, row, async () => await client // census-highlights-memories §CB (H130/H147/H160): CREATE_MEMORY through the §17 kernel, so the draft's event, receipt, outbox row and audit row are written in its own transaction; this direct insert is ONLY the legacy arm (memory_kernel_enabled off), moved verbatim
      .from("memories")
      .insert(row)
      .select("id, owner_id, state, visibility, title, starts_at")
      .single(), m.id); const { data: created, error: createErr } = drafted;
    if (createErr || !created) { if (drafted.refused) { sendDraftRefusal(req, res, drafted.refused); return; } // a kernel refusal keeps its §24 reason code; the legacy arm's failure answers exactly as before
      log.error({ err: createErr, messageId: m.id }, "memory draft insert failed");
      sendError(res, "db_error", createErr?.message ?? "Could not create the draft");
      return;
    }

    // Record the save too, so the saved list and the draft agree.
    const { error: saveErr } = await client
      .from("saved_messages")
      .insert({ user_id: user.id, message_id: m.id });
    if (saveErr) {
      log.warn({ err: saveErr, messageId: m.id }, "saved_messages insert failed (draft was created)");
    }

    const c = created as any;
    res.status(201).json({
      draft: {
        id: c.id,
        ownerId: c.owner_id,
        state: c.state,
        visibility: c.visibility,
        title: c.title,
        occurredAt: c.starts_at ?? null,
        fromMessageId: m.id,
        source,
      },
    });
  }),
);

// Withdrawal stays reachable from Message settings after a plan expires or a member leaves.
router.delete("/me/coordination-feedback", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) {
    sendError(res, "degraded_unavailable", "Your feedback could not be removed.");
    return;
  }
  const result = await sc.from("telegraph_outcome_feedback").delete().eq("user_id", auth.user.id);
  if (result.error) {
    sendError(res, "degraded_unavailable", "Your feedback could not be removed. Please try again.");
    return;
  }
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ removed: true });
}));

// A deliberately submitted private response; never inferred from an RSVP.
router.route('/threads/:threadId/plans/:planId/outcome')
  .get(asyncHandler(async (req, res) => {
    const auth=await requireUser(req,res);if(!auth)return;
    const {threadId,planId}=req.params;
    if(!UUID.test(threadId)||!UUID.test(planId)){sendError(res,'invalid_payload','Invalid plan');return;}
    const sc=getServiceClient();if(!sc){sendError(res,'degraded_unavailable','Feedback is unavailable.');return;}
    const refusal=await circleSeatRefusal(sc,threadId,auth.user.id);if(refusal){sendError(res,refusal==='blocked'?'not_found':'degraded_unavailable','Feedback is unavailable for this plan.');return;}const result=await sc.rpc('telegraph_outcome_context',{p_thread:threadId,p_plan:planId,p_actor:auth.user.id});
    if(result.error){sendError(res,result.error.code==='P0001'?'not_found':'degraded_unavailable','Feedback is unavailable for this plan.');return;}
    res.setHeader('Cache-Control','private, no-store');res.json(result.data);
  }))
  .put(asyncHandler(async (req, res) => {
    const auth=await requireUser(req,res);if(!auth)return;
    const {threadId,planId}=req.params;
    const parsed=z.object({response:z.enum(['met','did_not_meet'])}).strict().safeParse(req.body);
    if(!UUID.test(threadId)||!UUID.test(planId)||!parsed.success){sendError(res,'invalid_payload','Choose a plan outcome.');return;}
    const sc=getServiceClient();if(!sc){sendError(res,'degraded_unavailable','Feedback is unavailable.');return;}
    const refusal=await circleSeatRefusal(sc,threadId,auth.user.id);if(refusal){sendError(res,refusal==='blocked'?'not_found':'degraded_unavailable','Your response could not be saved. Please try again.');return;}const result=await sc.rpc('telegraph_record_outcome',{p_thread:threadId,p_plan:planId,p_actor:auth.user.id,p_response:parsed.data.response});
    if(result.error){sendError(res,result.error.code==='P0001'?'not_found':'degraded_unavailable','Your response could not be saved. Please try again.');return;}
    res.setHeader('Cache-Control','private, no-store');res.json(result.data);
  }))
  .delete(asyncHandler(async (req,res)=>{
    const auth=await requireUser(req,res);if(!auth)return;
    if(!UUID.test(req.params.planId)||!UUID.test(req.params.threadId)){sendError(res,'invalid_payload','Invalid plan');return;}
    const sc=getServiceClient();if(!sc){sendError(res,'degraded_unavailable','Feedback is unavailable.');return;}
    // A person can withdraw their own response after leaving or disabling the feature.
    const removed=await sc.from('telegraph_outcome_feedback').delete().eq('plan_id',req.params.planId).eq('user_id',auth.user.id);
    if(removed.error){sendError(res,'degraded_unavailable','Your response could not be removed. Please try again.');return;}
    res.setHeader('Cache-Control','private, no-store');res.json({response:null});
  }));

// ── GET /api/threads/:threadId/recap ─────────────────────────────────────────

router.get(
  "/threads/:threadId/recap",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;
    const { threadId } = req.params;

    if (!UUID.test(threadId)) {
      sendError(res, "invalid_payload", "Invalid threadId");
      return;
    }
    const planIdRaw = typeof req.query.planId === "string" ? req.query.planId : null;
    const curation = req.query.curation;
    if (curation !== undefined && !['memory', 'photos', 'people'].includes(String(curation))) {
      sendError(res, 'invalid_payload', 'Unknown recap selection'); return;
    }
    const sourceMessageId = typeof req.query.sourceMessageId === 'string' ? req.query.sourceMessageId : null;
    if (sourceMessageId && !UUID.test(sourceMessageId)) { sendError(res, 'invalid_payload', 'Invalid source message'); return; }
    if (planIdRaw !== null && !UUID.test(planIdRaw)) {
      sendError(res, "invalid_payload", "Invalid planId");
      return;
    }

    const boundOn = await historyBoundEnabled(client);
    const { data: membership, error: memErr } = await withoutBlockedSeats(client, { threadId, userId: user.id }, client
      .from("message_thread_members")
      .select(membershipSelect("user_id, left_at", boundOn))
      .eq("thread_id", threadId)
      .eq("user_id", user.id)
      .maybeSingle());
    if (memErr) {
      sendError(res, seatErrorCode(memErr), "Could not verify thread membership");
      return;
    }
    if (!membership || (membership as any).left_at !== null) {
      sendError(res, "forbidden", "Not an active member of this thread");
      return;
    }
    const visibleFrom = visibleFromOf(membership as any, boundOn);

    // §10.3: CONFIRMED session context. The window is the plan's own, and a
    // thread with no completed plan has no session to recap — it does not get
    // a made-up one from "the last few hours".
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    type RecapPlan = { id: string; starts_at: string; ends_at: string | null; creator_id: string | null; trip_id: string | null; status: string };
    const plans = await openMeetupsInPages<RecapPlan>(coalescingClient(client), user.id, 1, (from, to) => {
      let query = client.from("meetups").select("id, title, starts_at, ends_at, status, chat_thread_id, creator_id, trip_id, visibility, circle_owner_id")
        .eq("chat_thread_id", threadId)
        .eq("status", "confirmed")
        .lte("starts_at", nowIso)
        .or(`ends_at.is.null,ends_at.lte.${nowIso}`)
        .order("starts_at", { ascending: false })
        .order("id", { ascending: true });
      if (planIdRaw) query = query.eq("id", planIdRaw);
      return query.range(from, to);
    });
    // Reaching the scan bound does not establish that there was no session.
    if ("unread" in plans || (!plans.ended && !plans.open.length)) {
      sendError(res, "degraded_unavailable", "Could not read this conversation's plans");
      return;
    }
    const plan = plans.open.find(p => p.status === "confirmed" && p.starts_at &&
      Date.parse(p.starts_at) <= nowMs && Date.parse(p.ends_at ?? p.starts_at) <= nowMs) ?? null;
    const people = await readMeetupTripPeople(client, plan ? [plan.trip_id] : []);
    if (!people.readable) { sendError(res, "degraded_unavailable", "Could not read who was there"); return; }

    if (req.query.availability === '1') {
      res.setHeader('Cache-Control','private, no-store');
      res.json({available:Boolean(plan),planId:plan?.id??null});return;
    }
    if (!plan) {
      res.status(200).json({
        recap: null,
        headline: "",
        reason: "no_completed_plan",
      });
      return;
    }

    const { data: invites, error: invErr } = await client
      .from("meetup_invites")
      .select("user_id, status")
      .eq("meetup_id", plan.id);
    // EVERY status, as GET /meetups/:id reads them: the host's OWN row decides whether the host counts (census-telegraph §93.8).
    if (invErr) {
      sendError(res, "db_error", "Could not read who was there");
      return;
    }
    const inviteRows = ((invites as any[]) ?? []) as Array<{ user_id?: unknown; status?: unknown }>;
    const isGoing = (i: { status?: unknown } | undefined) => i?.status === "going" || i?.status === "maybe";
    // The HOST has no invite row unless they RSVP'd to their own plan (routes/meetups.ts drops the creator from every invite list),
    // so the host counts from `creator_id`, SELECTED above, unless their own row says otherwise (`declined`). No block filter: LR-B58-6.
    const hostRow = inviteRows.find((i) => i.user_id === plan.creator_id); const hostCounts = Boolean(plan.creator_id) && (!hostRow || isGoing(hostRow));
    const participantIds = [...new Set([...inviteRows.filter((i) => isGoing(i)).map((i) => i.user_id as string), ...(hostCounts ? [plan.creator_id as string] : [])])].filter((id) => Boolean(id) && people.admits(plan.trip_id, id));

    let q = client
      .from("messages")
      .select("id, sender_id, created_at, deleted_at, msg_type, subtype, media_type, media_url, body, content_ref")
      .eq("thread_id", threadId)
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(RECAP_SCAN_LIMIT);
    // Q6 in the QUERY: `RECAP_SCAN_LIMIT` caps this read. A recap assembled
    // for a rejoined member should contain what they themselves contributed
    // before the rejoin; it must NOT contain another member's pre-window
    // messages, and the relaxed clause admits only `sender_id = caller`.
    q = applyHistoryWindow(q, visibleFrom, user.id);
    const { data: rows, error: rowErr } = await q;
    if (rowErr) {
      sendError(res, "db_error", "Could not read this conversation");
      return;
    }

    const windowed = (await withholdLocationAcrossBlocks(client, user.id, ((rows as any[]) ?? []).filter((r) =>
      withinWindow(r.created_at, visibleFrom, { senderId: r.sender_id, viewerId: user.id })))).rows; // PR-TREL-5

    const recap = buildRecap({
      threadId,
      planId: plan.id as string,
      windowStartsAt: (plan.starts_at as string) ?? null,
      windowEndsAt: (plan.ends_at as string) ?? null,
      rows: windowed as RecapRow[],
      participantIds,
    });

    // Curation is fetched only after a deliberate action, not on thread startup.
    // Its source list is negotiated separately so a future envelope cannot be
    // offered as a familiar photo/place by an older client.
    let choices;
    if (curation !== undefined) {
      try {
        if (curation === 'people') {
          choices = { mode: curation, items: [], ...(await recapPeopleChoices(client, user.id, threadId, participantIds, requestLocale(req))) };
        } else {
          const compatible = await negotiateStoredMessageRows(client, windowed, req.headers);
          const supported = compatible.filter(row => !('structured_fallback' in row));
          const liveRecap = buildRecap({ threadId, planId: plan.id, windowStartsAt: plan.starts_at,
            windowEndsAt: plan.ends_at, rows: supported as RecapRow[], participantIds });
          const items = recapSourceChoices(liveRecap, supported as RecapRow[], requestLocale(req));
          choices = { mode: curation, items: curation === 'photos' ? items.filter(item => item.kind !== 'place') : items,
            people: [], truncated: rows?.length === RECAP_SCAN_LIMIT,
            memoryEnabled: await isFlagEnabled(client, 'memory_kernel_enabled'),
            preview: sourceMessageId && items.some(item => item.messageId === sourceMessageId)
              ? await readLiveMessageSource(getServiceClient() ?? client, user.id, sourceMessageId, req.headers) : null,
            sharingEnabled: await isFlagEnabled(client, 'telegraph_forwarding_enabled') };
        }
      } catch (error) {
        log.warn({ err: error }, 'recap selection unavailable');
        sendError(res, 'degraded_unavailable', 'Could not load the choices. Please try again.'); return;
      }
    }

    res.status(200).json({
      recap,
      ...(choices ? { choices } : {}),
      headline: countsForReader(requestLocale(req), recapHeadline(recap.counts)),
      /**
       * §10.3, said out loud: this endpoint created nothing. Every action in
       * `curateActions` is an offer the user may decline.
       */
      wrote: "nothing",
    });
  }),
);

export default router;

// ── census-highlights-memories §CB (3911): the §10.2 draft through the §17 kernel ──
// Appended at the foot so no cited line above moves. Before this, POST
// /me/memory-drafts was the one Memory create outside the command boundary: a
// direct insert with no memory.created event, no idempotency receipt and no
// outbox row (census-highlights-memories §CA.4). It now dispatches CREATE_MEMORY
// exactly as POST /memories does. The draft is still `state='draft'` and
// `visibility='only_me'` as literals (memoryDraftRow), and the kernel names the
// actor as the owner whatever the row says. Kernel OFF: the original insert, with
// no audit line (`legacyUnaudited`), so the flag-off answer is byte-identical.
import { dispatchMemoryCommand, type CommandOutcome } from "../services/memory/MemoryDomainService.js";
import { lifecycleStateOf, readMemoryCommandEnvelope, sendMemoryCommandRejection } from "../lib/memoryCommandBus.js";

type DraftRefusal = Extract<CommandOutcome<unknown>, { ok: false }>;

/** The draft, written by the kernel (flag on) or by `legacyInsert` (flag off). */
export async function createDraftThroughKernel(
  req: any,
  sc: any,
  actorUserId: string,
  row: Record<string, unknown>,
  legacyInsert: () => Promise<{ data: any; error: any }>,
  sourceMessageId?: string,
): Promise<{ data: any; error: any; refused?: DraftRefusal }> {
  const envelope = readMemoryCommandEnvelope(req); // judged only on the kernel path, as routes/stories.ts does (verifier F2)
  const legacy: { ran: { data: any; error: any } | null } = { ran: null }; // set only if the legacy arm ran
  const outcome = await dispatchMemoryCommand<any>({
    sc,
    commandType: "CREATE_MEMORY",
    memoryId: null,
    actorUserId,
    idempotencyKey: envelope.ok ? envelope.idempotencyKey : "",
    kernelEnvelopeError: envelope.ok ? null : envelope.message,
    legacyUnaudited: true,
    payload: {
      ...(sourceMessageId ? { telegraph_source_message_id: sourceMessageId } : {}),
      to_state: lifecycleStateOf("draft"),
      visibility: "only_me",
      write: row,
      select: "id, owner_id, state, visibility, title, starts_at",
    },
    legacy: async () => {
      if (sourceMessageId) return { ok: false, http: { code: 'degraded_unavailable', message: 'Saving a message to Memory is temporarily unavailable.' } };
      const ran = await legacyInsert();
      legacy.ran = ran;
      if (ran.error || !ran.data) return { ok: false, http: { code: "db_error", message: ran.error?.message ?? "Could not create the draft" } };
      return { ok: true, body: ran.data };
    },
  });
  if (outcome.ok) return { data: outcome.body, error: null };
  // The legacy arm failed: hand back ITS error, so the caller answers as it always did.
  if (legacy.ran !== null) return { data: null, error: legacy.ran.error };
  return { data: null, error: { message: "the Memory command was refused" }, refused: outcome };
}

function sendDraftRefusal(req: any, res: any, refused: DraftRefusal): void {
  if ("rejection" in refused) {
    sendMemoryCommandRejection(res, refused.rejection, req.log);
    return;
  }
  sendError(res, refused.http.code as any, refused.http.message);
}
import { requestLocale } from "../i18n/index.js";
import { countsForReader } from "../services/telegraph/conversationTexts.js";

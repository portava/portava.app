import { observeNativeDetail } from '../lib/masterRanking/nativeDetail.js';
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireUser, sendError } from "../lib/http.js";
import {
  parsePageToken,
  signPage,
  validPageSignature,
} from "../services/roam/WatchPage.js";
import { ageForFailClosedFilter, resolveGateAge } from "../lib/gateAge.js";
import { isFlagEnabled } from "../lib/featureFlags.js";
import { getServiceClient } from "../lib/supabase.js";
import { areSharedMomentsEnabled } from "../lib/places/sharedMoments.js";

import {
  mediaScope,
  mediaSlate,
  rankMediaSearch,
} from "../services/roam/MediaSearch.js";
const uuid = z.string().uuid();
const positive = z.number().int().positive().max(2147483647);
const instant = z
  .string()
  .datetime({ offset: true })
  .transform((s) => new Date(s).toISOString());
const meeting = z.string().trim().min(1).max(240);
const dated = z
  .object({
    id: uuid,
    meeting,
    capacity: positive,
    allowLate: z.boolean().default(true),
    waitlistEnabled: z.boolean().default(true),
    holdSeconds: positive,
    reconfirmSeconds: positive,
    startsAt: instant,
    endsAt: instant,
    requestUntil: instant,
    decisionUntil: instant,
    meetUntil: instant,
    cohosts: z
      .array(uuid)
      .default([])
      .transform((ids) => [...new Set(ids)].sort()),
  })
  .strict();
const validDates = (t: z.infer<typeof dated>) =>
  t.startsAt < t.endsAt &&
  t.requestUntil <= t.decisionUntil &&
  t.decisionUntil <= t.endsAt &&
  t.meetUntil <= t.endsAt;
const create = dated.refine(validDates);
const publication = dated
  .extend({
    publicMedia: z.boolean().default(false),
    allowAvailabilitySort: z.boolean().default(false),
    postId: uuid,
    placeId: uuid,
    activity: z.union([meeting, z.number().int().safe()]),
    zone: z.string().min(1).max(80),
  })
  .refine(validDates);
const picker = z
  .object({
    opened: z.literal(true),
    preferAvailable: z.boolean().default(false),
    city: z.string().trim().min(1).max(120),
    party: positive,
    placeId: uuid.optional(),
  })
  .strict();

const base = z.object({ key: uuid, checkpoint: positive });
const request = base
  .extend({
    action: z.enum(["request", "waitlist"]),
    party: positive,
    card: uuid.optional(),
  })
  .strict();
const manage = base
  .extend({
    action: z.enum(["approve", "offer"]),
    requestId: uuid,
    bookerId: uuid,
    party: positive,
  })
  .strict();
const edit = base
  .extend({
    action: z.literal("resize"),
    requestId: uuid,
    expectedParty: positive,
    party: positive,
  })
  .strict();
const take = base
  .extend({ action: z.literal("take_offer"), requestId: uuid, party: positive })
  .strict();
const own = base
  .extend({
    action: z.enum(["accept_move", "withdraw", "checkin"]),
    requestId: uuid,
  })
  .strict();
const control = base
  .extend({
    action: z.enum([
      "unpublish",
      "pause",
      "open",
      "end",
      "start",
      "enable_waitlist",
      "disable_waitlist",
    ]),
  })
  .strict();
const move = base
  .extend({ action: z.literal("move"), meeting, meetUntil: instant })
  .strict();
const revoke = base
  .extend({ action: z.literal("revoke_cohost"), cohostId: uuid })
  .strict();
const command = z.union([
  request,
  manage,
  edit,
  take,
  own,
  control,
  move,
  revoke,
]);

async function session(req: Request, res: Response) {
  const auth = await requireUser(req, res, req.method === "GET" ? "cached" : "current");
  if (!auth) return null;
  const client = getServiceClient();
  if (!client) {
    sendError(res, "server_not_configured");
    return null;
  }
  if (!(await areSharedMomentsEnabled(client))) {
    sendError(res, "feature_disabled");
    return null;
  }
  return { client, actor: auth.user.id };
}
async function context(req: Request, res: Response) {
  const auth = await session(req, res);
  if (!auth) return null;
  const id = uuid.safeParse(req.params.id);
  if (!id.success) {
    sendError(res, "invalid_payload");
    return null;
  }
  return { ...auth, id: id.data };
}

type RpcResult = { data: any; error: unknown };
function respond(res: Response, { data, error }: RpcResult) {
  if (error || !data) {
    sendError(res, "db_error");
    return;
  }
  if (data.error) {
    const status =
      data.error === "not_found" ? 404 : data.error === "forbidden" ? 403 : 409;
    res.status(status).json({ error: data.error });
    return;
  }
  // A durable command result can be a refusal. Retrying an identical key returns
  // that same result. GET always reloads the current authorized membership.
  res.json(data);
}

const router = Router();
router.get(
  "/roam/activity",
  asyncHandler(async (req, res) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;
    if (!(await isFlagEnabled(client, "roam_activity_enabled"))) {
      sendError(res, "feature_disabled");
      return;
    }
    const query = z
      .object({
        notice: uuid.optional(),
        cursor: z.string().min(1).optional(),
        limit: z.coerce.number().int().min(1).max(50).default(25),
      })
      .safeParse(req.query);
    if (!query.success) {
      sendError(res, "invalid_payload");
      return;
    }
    const { cursor, limit } = query.data;
    const token = parsePageToken(cursor ?? null);
    if (cursor && (!token || query.data.notice)) {
      sendError(res, "invalid_payload", "Invalid activity cursor.");
      return;
    }
    const [age, profile] = await Promise.all([
      resolveGateAge(client, user.id),
      client
        .from("profiles")
        .select("location_country")
        .eq("id", user.id)
        .maybeSingle(),
    ]);
    const args = {
      actor: user.id,
      country: profile.data?.location_country ?? null,
      age_years: ageForFailClosedFilter(age),
    };
    res.setHeader("Cache-Control", "private, no-store");
    if (query.data.notice) {
      respond(
        res,
        await client.rpc("roam_open_activity", {
          ...args,
          notice: query.data.notice,
        }),
      );
      return;
    }
    const snapshot = await client.rpc("roam_activity_snapshot", {
      ...args,
      identity: token?.[1] ?? null,
    });
    if (snapshot.error) {
      sendError(res, "degraded_unavailable", "Activity could not be checked.");
      return;
    }
    const offset = Number(token?.[2] ?? 0),
      meta = snapshot.data;
    if (
      !meta ||
      (cursor &&
        (offset >= meta.size || !validPageSignature(cursor, meta, offset)))
    ) {
      sendError(
        res,
        "invalid_payload",
        "Activity page expired. Refresh to continue.",
      );
      return;
    }
    const { data, error } = await client.rpc("roam_activity_page", {
      ...args,
      identity: meta.id,
      start_at: offset,
      page_size: limit,
    });
    if (error) {
      sendError(res, "degraded_unavailable", "Activity could not be checked.");
      return;
    }
    if (!data) {
      sendError(
        res,
        "invalid_payload",
        "Activity page expired. Refresh to continue.",
      );
      return;
    }
    res.json({
      items: data.items,
      nextCursor:
        data.nextOffset === null ? null : signPage(meta, data.nextOffset),
    });
  }),
);
async function communityViewer(
  client: NonNullable<ReturnType<typeof getServiceClient>>,
  actor: string,
) {
  const [age, profile] = await Promise.all([
    resolveGateAge(client, actor),
    client
      .from("profiles")
      .select("location_country")
      .eq("id", actor)
      .maybeSingle(),
  ]);
  if (profile.error) throw new Error("Community viewer scope unavailable");
  return {
    actor,
    country: profile.data?.location_country ?? null,
    age_years: ageForFailClosedFilter(age),
  };
}
const communityChange = z.discriminatedUnion("action", [
  z
    .object({ action: z.enum(["enable", "disable", "follow", "unfollow"]) })
    .strict(),
  z.object({ action: z.enum(["attach", "remove"]), post: uuid }).strict(),
]);
router.get(
  "/roam/communities",
  asyncHandler(async (req, res) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    if (!(await isFlagEnabled(auth.client, "roam_v2_for_you_enabled"))) {
      sendError(res, "feature_disabled");
      return;
    }
    const after = uuid.optional().safeParse(req.query.after);
    if (!after.success) {
      sendError(res, "invalid_payload");
      return;
    }
    res.setHeader("Cache-Control", "private, no-store");
    respond(
      res,
      await auth.client.rpc("roam_communities", {
        actor: auth.user.id,
        op: "list",
        target: after.data ?? null,
        source_post: null,
      }),
    );
  }),
);
router.get(
  "/roam/communities/:id/posts",
  asyncHandler(async (req, res) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    if (!(await isFlagEnabled(auth.client, "roam_v2_for_you_enabled"))) {
      sendError(res, "feature_disabled");
      return;
    }
    const id = uuid.safeParse(req.params.id),
      after = uuid.optional().safeParse(req.query.after);
    if (!id.success || !after.success) {
      sendError(res, "invalid_payload");
      return;
    }
    res.setHeader("Cache-Control", "private, no-store");
    respond(
      res,
      await auth.client.rpc("roam_communities", {
        ...(await communityViewer(auth.client, auth.user.id)),
        op: "sources",
        target: id.data,
        source_post: after.data ?? null,
      }),
    );
  }),
);
router.post(
  "/roam/communities/:id",
  asyncHandler(async (req, res) => {
    const auth = await requireUser(req, res, "current");
    if (!auth) return;
    if (!(await isFlagEnabled(auth.client, "roam_v2_for_you_enabled"))) {
      sendError(res, "feature_disabled");
      return;
    }
    const id = uuid.safeParse(req.params.id),
      change = communityChange.safeParse(req.body);
    if (!id.success || !change.success) {
      sendError(res, "invalid_payload");
      return;
    }
    respond(
      res,
      await auth.client.rpc("roam_communities", {
        ...(change.data.action === "attach"
          ? await communityViewer(auth.client, auth.user.id)
          : { actor: auth.user.id }),
        target: id.data,
        op: change.data.action,
        source_post: "post" in change.data ? change.data.post : null,
      }),
    );
  }),
);
router.post(
  "/roam/outings/:id/receipts/:key/resolve",
  asyncHandler(async (req, res) => {
    const ctx = await context(req, res);
    if (!ctx) return;
    const key = uuid.safeParse(req.params.key);
    if (!key.success) {
      sendError(res, "invalid_payload");
      return;
    }
    respond(
      res,
      await ctx.client.rpc("roam_resolve_interruption", {
        p_outing: ctx.id,
        p_actor: ctx.actor,
        p_key: key.data,
      }),
    );
  }),
);
router.post(
  "/roam/upcoming-plans",
  asyncHandler(async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    const ctx = await session(req, res);
    if (!ctx) return;
    const parsed = picker.omit({ preferAvailable: true }).safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload");
      return;
    }
    const { city, party, placeId } = parsed.data;
    respond(res, await ctx.client.rpc("roam_upcoming_panel", {
      actor: ctx.actor, city_key: city, qty: party, place_key: placeId ?? null,
    }));
  }),
);
router.post(
  "/roam/live-plans",
  asyncHandler(async (req, res) => {
    const ctx = await session(req, res);
    if (!ctx) return;
    const parsed = picker.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload");
      return;
    }
    const { city, party, placeId } = parsed.data;
    respond(
      res,
      await ctx.client.rpc("roam_ranked_city_panel", {
        prefer_available: parsed.data.preferAvailable,
        actor: ctx.actor,
        city_key: city,
        qty: party,
        place_key: placeId ?? null,
      }),
    );
  }),
);
router.post(
  "/roam/publications",
  asyncHandler(async (req, res) => {
    const ctx = await session(req, res);
    if (!ctx) return;
    const parsed = publication.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload");
      return;
    }
    const {
      id,
      postId,
      placeId,
      publicMedia,
      allowAvailabilitySort,
      ...datedTerms
    } = parsed.data;
    // The original publication signature omitted optional grants when disabled.
    const terms = {
      ...datedTerms,
      ...(publicMedia && { publicMedia }),
      ...(allowAvailabilitySort && { allowAvailabilitySort }),
    };
    respond(
      res,
      await ctx.client.rpc("roam_publish_plan", {
        actor: ctx.actor,
        outing: id,
        post_key: postId,
        place_key: placeId,
        terms,
      }),
    );
  }),
);
router.get(
  "/roam/my-live-plans",
  asyncHandler(async (req, res) => {
    const ctx = await session(req, res);
    if (ctx)
      respond(
        res,
        await ctx.client.rpc("roam_my_public_outings", { actor: ctx.actor }),
      );
  }),
);
router.get(
  "/roam/my-withdrawals",
  asyncHandler(async (req, res) => {
    const ctx = await session(req, res);
    if (ctx)
      respond(
        res,
        await ctx.client.rpc("roam_my_withdrawals", { actor: ctx.actor }),
      );
  }),
);
router.get(
  ["/roam/outings/:id", "/roam/outings/:id/receipts/:key"],
  asyncHandler(async (req, res) => {
    const ctx = await context(req, res);
    if (!ctx) return;
    const key = uuid.optional().safeParse(req.params.key);
    if (!key.success) {
      sendError(res, "invalid_payload");
      return;
    }
    const result = await ctx.client.rpc("roam_read_admission", {
      p_outing: ctx.id, p_actor: ctx.actor, p_key: key.data ?? null,
    });
    if (!key.data && !result.error && !result.data?.error && result.data?.id === ctx.id && Number.isInteger(result.data.checkpoint)) {
      observeNativeDetail(req, res, ctx.actor, {kind:'roam', item:ctx.id, checkpoint:result.data.checkpoint});
    }
    respond(res, result);
  }),
);
router.get(
  "/shared-moments/:id/outings",
  asyncHandler(async (req, res) => {
    const ctx = await context(req, res);
    if (!ctx) return;
    respond(
      res,
      await ctx.client.rpc("roam_moment_outings", {
        p_moment: ctx.id,
        p_actor: ctx.actor,
      }),
    );
  }),
);
router.post(
  "/shared-moments/:id/outings",
  asyncHandler(async (req, res) => {
    const ctx = await context(req, res);
    if (!ctx) return;
    const parsed = create.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload");
      return;
    }
    const { id, ...terms } = parsed.data;
    respond(
      res,
      await ctx.client.rpc("roam_create_occurrence", {
        p_moment: ctx.id,
        p_actor: ctx.actor,
        p_id: id,
        p_terms: terms,
      }),
    );
  }),
);
router.post(
  "/roam/outings/:id/actions",
  asyncHandler(async (req, res) => {
    const ctx = await context(req, res);
    if (!ctx) return;
    const parsed = command.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload");
      return;
    }
    const { key, ...terms } = parsed.data;
    respond(
      res,
      await againWhileRead(terms.action === "revoke_cohost", () => onceMoreAfterBusyLink(terms.action, () => onceMoreAfterDeadlock(terms.action === "withdraw", () => ctx.client.rpc("roam_admission_command", {
        p_outing: ctx.id,
        p_actor: ctx.actor,
        p_key: key,
        p_command: terms,
      })))),
    );
  }),
);
const draftTerms = {
  stop: uuid,
  version: z.number().int().nonnegative().safe(),
  outing: uuid,
  checkpoint: positive,
  people: z.array(uuid).min(1).max(256),
};
const tripAction = z.union([
  z.object({ action: z.literal("propose"), ...draftTerms }).strict(),
  z.object({ action: z.literal("replace_party"), previous: uuid, ...draftTerms }).strict(),
  // `cycle` is the approval cycle the member was shown. It names the coordinator they approved.
  z.object({ action: z.literal("consent"), checkpoint: positive, cycle: uuid.optional() }).strict(),
  z.object({ action: z.enum(["read", "revoke", "submit"]) }).strict(),
]);
router.post(
  "/roam/trip-links/:id",
  asyncHandler(async (req, res) => {
    const ctx = await context(req, res);
    if (!ctx) return;
    const parsed = tripAction.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload");
      return;
    }
    const { action, ...terms } = parsed.data;
    if (action === "replace_party") {
      respond(res, await ctx.client.rpc("roam_replace_trip_draft", {
        actor: ctx.actor, link_key: ctx.id, terms,
      }));
      return;
    }
    const result = await onceMoreAfterDeadlock(action === "revoke", () => ctx.client.rpc("roam_trip_action", {
      actor: ctx.actor,
      link_key: ctx.id,
      op: action,
      terms,
    }));
    respond(res, action === "consent" && placeTaken(result.error) ? { data: { error: "review_selection_again" }, error: null } : result);
  }),
);
router.get(
  "/roam/trips/:id",
  asyncHandler(async (req, res) => {
    const ctx = await context(req, res);
    if (ctx)
      respond(
        res,
        await ctx.client.rpc("roam_trip_panel", {
          actor: ctx.actor,
          trip_key: ctx.id,
        }),
      );
  }),
);
const lane = z.enum(["early", "last"]);
const releaseBase = z.object({
  outing: uuid,
  checkpoint: positive,
  grant: uuid,
});
const recovery = z.union([
  z
    .object({ action: z.literal("consent"), lane, enabled: z.boolean() })
    .strict(),
  z.object({ action: z.enum(["denials", "preferences"]) }).strict(),
  z
    .object({
      action: z.literal("open"),
      lane,
      source: uuid,
      denial: uuid,
      venue: uuid,
      activity: z.union([meeting, z.number().int().safe()]).optional(),
    })
    .strict(),
  z.object({ action: z.enum(["file", "inspect", "status"]), token: uuid }).strict(),
  z
    .object({ action: z.literal("grants"), outing: uuid, checkpoint: positive })
    .strict(),
  releaseBase.extend({ action: z.enum(["revoke_grant", "queue"]) }).strict(),
  releaseBase
    .extend({
      action: z.literal("release"),
      accepted: z.array(uuid).max(1000),
      reviewed: z.array(uuid).max(1000),
    })
    .strict(),
  z
    .object({
      action: z.literal("grant"),
      id: uuid,
      outing: uuid,
      checkpoint: positive,
      lane,
      opens: instant,
      closes: instant,
      releaseAt: instant,
      releaseUntil: instant,
      cutoff: instant,
      publicClose: instant,
      marginUntil: instant,
      pendingSeconds: positive,
      delaySeconds: z.number().int().min(0).max(86400),
      entrySeconds: z.number().int().min(0).max(86400),
      offerSeconds: positive,
    })
    .strict()
    .refine(
      (t) =>
        t.opens < t.closes &&
        t.closes <= t.releaseAt &&
        t.releaseAt < t.releaseUntil &&
        t.releaseUntil <= t.cutoff &&
        t.releaseAt <= t.marginUntil &&
        t.marginUntil <= t.publicClose &&
        t.publicClose <= t.cutoff,
    ),
]);
router.post(
  "/roam/assistance",
  asyncHandler(async (req, res) => {
    const ctx = await session(req, res);
    if (!ctx) return;
    const parsed = recovery.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload");
      return;
    }
    const { action, ...args } = parsed.data;
    respond(
      res,
      await ctx.client.rpc("roam_recovery_action", {
        actor: ctx.actor,
        op: action,
        args,
      }),
    );
  }),
);
router.get(
  "/roam/publication-sources",
  asyncHandler(async (req, res) => {
    const ctx = await session(req, res);
    if (!ctx) return;
    const id = uuid.optional().safeParse(req.query.post);
    if (!id.success) {
      sendError(res, "invalid_payload");
      return;
    }
    respond(
      res,
      await ctx.client.rpc("roam_owned_sources", {
        actor: ctx.actor,
        selected: id.data ?? null,
      }),
    );
  }),
);
router.get(
  "/roam/outings/:id/recap",
  asyncHandler(async (req, res) => {
    const ctx = await context(req, res);
    if (ctx)
      respond(
        res,
        await ctx.client.rpc("roam_media_action", {
          actor: ctx.actor,
          outing_id: ctx.id,
          op: "read",
          terms: {},
        }),
      );
  }),
);
router.post(
  "/roam/outings/:id/recap",
  asyncHandler(async (req, res) => {
    const ctx = await context(req, res);
    if (!ctx) return;
    const args = z
      .object({
        intent: uuid,
        asset: uuid,
        audience: z.enum(["public", "group"]).default("group"),
      })
      .strict()
      .safeParse(req.body);
    if (!args.success) {
      sendError(res, "invalid_payload");
      return;
    }
    respond(
      res,
      await ctx.client.rpc("roam_media_action", {
        actor: ctx.actor,
        outing_id: ctx.id,
        op: "attach",
        terms: args.data,
      }),
    );
  }),
);
router.post(
  "/roam/coordination/:id",
  asyncHandler(async (req, res) => {
    const ctx = await context(req, res);
    if (!ctx) return;
    const body = z
      .union([
        z
          .object({
            action: z.literal("delegate"),
            checkpoint: positive,
            scope: z.string().regex(/^[a-f0-9]{64}$/),
          })
          .strict(),
        z
          .object({ action: z.enum(["proposal", "undelegate", "review"]) })
          .strict(),
        z
          .object({
            action: z.enum(["reserve", "execute"]),
            claim: uuid.optional(),
            operation: uuid,
            review: z.string().regex(/^[a-f0-9]{64}$/),
          })
          .strict(),
        z
          .object({
            action: z.enum(["reconcile", "fence"]),
            operation: uuid,
            review: z.string().regex(/^[a-f0-9]{64}$/),
          })
          .strict(),
      ])
      .safeParse(req.body);
    if (!body.success) {
      sendError(res, "invalid_payload");
      return;
    }
    const { action, ...args } = body.data;
    respond(
      res,
      await ctx.client.rpc("roam_coordinate", {
        actor: ctx.actor,
        link_key: ctx.id,
        op: action,
        args,
      }),
    );
  }),
);
const bulletinScope = z.object({
  revision: z.number().int().positive().safe(),
  city: z.string().trim().min(1).max(120),
});
router.post(
  "/roam/venues/:id/entry-bulletin",
  asyncHandler(async (req, res) => {
    const ctx = await context(req, res);
    if (!ctx) return;
    const terms = z
      .union([
        bulletinScope.extend({ action: z.literal("retract") }).strict(),
        bulletinScope
          .extend({
            action: z.literal("publish"),
            allRoutes: z.boolean(),
            minimumSeconds: z.number().int().min(0).max(86400),
            bindingEnd: instant,
          })
          .strict(),
      ])
      .safeParse(req.body);
    if (!terms.success) {
      sendError(res, "invalid_payload");
      return;
    }
    respond(
      res,
      await ctx.client.rpc("roam_receive_bulletin", {
        actor: ctx.actor,
        venue_id: ctx.id,
        terms: terms.data,
      }),
    );
  }),
);
const unit = z.number().finite().min(0).max(1);
const snapshot = z.object({
  viewer: uuid,
  sourceRevision: z.string().datetime({ offset: true }),
  startsAt: instant,
  expiresAt: instant,
});
router.post(
  "/roam/posts/:id/signals",
  asyncHandler(async (req, res) => {
    const ctx = await context(req, res);
    if (!ctx) return;
    const parsed = z
      .discriminatedUnion("kind", [
        snapshot
          .extend({
            kind: z.literal("city"),
            scores: z
              .object({
                semantic: unit,
                moment: unit,
                evidence: unit,
                alignment: unit.nullable(),
              })
              .strict(),
          })
          .strict(),
        snapshot
          .extend({
            kind: z.literal("feed"),
            scopeCity: z.string().trim().min(1).max(120).optional(),
            newContributor: z.boolean().optional(),
            explorePriority: z.number().finite().optional(),
            outing: uuid.nullable(),
            scores: z
              .object({
                interest: unit,
                value: unit,
                affinity: unit,
                destination: unit,
                freshness: unit,
                hide: unit,
              })
              .strict(),
          })
          .strict(),
      ])
      .safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload");
      return;
    }
    respond(
      res,
      await ctx.client.rpc("roam_receive_signals", {
        actor: ctx.actor,
        post_key: ctx.id,
        terms: parsed.data,
      }),
    );
  }),
);
router.get(
  "/roam/posts/:id/recaps",
  asyncHandler(async (req, res) => {
    const ctx = await context(req, res);
    if (!ctx) return;
    const shown = await postsThatShowTheirPlace(ctx, [ctx.id]);
    if (!shown) sendError(res, "db_error"); // each of these outings names the place the post was made at
    else if (!shown.has(ctx.id)) res.json({ outings: [] });
    else respond(res, await ctx.client.rpc("roam_source_recaps", { actor: ctx.actor, source: ctx.id }));
  }),
);
router.post(
  "/roam/watch-planning",
  asyncHandler(async (req, res) => {
    const ctx = await session(req, res);
    if (!ctx) return;
    const parsed = z
      .object({
        action: z.enum(["choose", "clear"]),
        trip: uuid.nullish(),
        session: z.string().min(1).max(160),
        city: z.string().trim().min(1).max(120),
      })
      .strict()
      .safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload");
      return;
    }
    respond(
      res,
      await ctx.client.rpc("roam_watch_trip_choice", {
        chosen_trip: parsed.data.trip ?? null,
        actor: ctx.actor,
        watch_session: parsed.data.session,
        op: parsed.data.action,
        chosen_city: parsed.data.city,
      }),
    );
  }),
);
router.post(
  "/trips/roam/:id/dispatch",
  asyncHandler(async (req, res) => {
    const ctx = await context(req, res);
    if (!ctx) return;
    const parsed = z
      .object({
        mixed:z.object({id:z.string().uuid(),trip:z.string().uuid(),request:z.string().uuid(),version:z.string().uuid(),
          generation:z.number().int().nonnegative().safe(),stop:z.string().uuid(),rab:z.string().uuid(),
          rabReview:z.string().regex(/^[a-f0-9]{64}$/),previous:z.string().uuid().nullable()}).strict().optional(),
        checkpoint: positive,
        scope: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict()
      .safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload");
      return;
    }
    const {mixed,...terms}=parsed.data;
    respond(
      res,
      await onceMoreAfterDeadlock(true, () => ctx.client.rpc(mixed?"trail_enqueue_mixed":"roam_core_enqueue", {
        actor: ctx.actor,
        link_key: ctx.id,
        terms,...(mixed?{p:mixed}:{}),
      })),
    );
  }),
);
router.get(
  "/compass/roam-outings",
  asyncHandler(async (req, res) => {
    const ctx = await session(req, res);
    if (ctx)
      respond(
        res,
        await ctx.client.rpc("roam_compass_outings", { actor: ctx.actor }),
      );
  }),
);
router.post(
  "/roam/media-search/evidence",
  asyncHandler(async (req, res) => {
    const ctx = await session(req, res);
    if (!ctx) return;
    const parsed = mediaSlate.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload");
      return;
    }
    const { city, query, ...proposal } = parsed.data;
    respond(
      res,
      await ctx.client.rpc("roam_media_search", {
        actor: ctx.actor,
        city_input: city,
        query_input: query,
        proposal,
      }),
    );
  }),
);
router.get(
  "/roam/media-search",
  asyncHandler(async (req, res) => {
    const ctx = await session(req, res);
    if (!ctx) return;
    const parsed = mediaScope.safeParse(req.query);
    if (!parsed.success) {
      sendError(res, "invalid_payload");
      return;
    }
    const { city, query } = parsed.data;
    const result = await ctx.client.rpc("roam_media_search", {
      actor: ctx.actor,
      city_input: city,
      query_input: query,
      proposal: null,
    });
    if (result.error || !result.data || result.data.error) {
      respond(res, result);
      return;
    }
    const cards = (result.data.cards ?? []) as Parameters<typeof rankMediaSearch>[2];
    const shown = await postsThatShowTheirPlace(ctx, cards.map((card) => card.post));
    if (!shown) { sendError(res, "db_error"); return; } // found by its town, and called by its venue when it has no text
    res.json(rankMediaSearch(query.trim().toLowerCase(), result.data.contract, cards.filter((card) => shown.has(card.post))));
  }),
);
router.get(
  "/roam/watch-trips",
  asyncHandler(async (req, res) => {
    const ctx = await session(req, res);
    if (ctx)
      respond(
        res,
        await ctx.client.rpc("roam_watch_trips", { actor: ctx.actor }),
      );
  }),
);
router.get(
  "/roam/host-invites",
  asyncHandler(async (req, res) => {
    const ctx = await session(req, res);
    if (ctx)
      respond(
        res,
        await ctx.client.rpc("roam_host_invites", {
          actor: ctx.actor,
          outing_id: null,
          terms: { action: "list" },
        }),
      );
  }),
);
router.post(
  "/roam/outings/:id/host-invites",
  asyncHandler(async (req, res) => {
    const ctx = await context(req, res);
    if (!ctx) return;
    const base = z.object({ checkpoint: positive, id: uuid });
    const parsed = z
      .union([
        base
          .extend({
            action: z.literal("invite"),
            handle: z.string().trim().min(1).max(100),
          })
          .strict(),
        base.extend({ action: z.enum(["close", "accept"]) }).strict(),
      ])
      .safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload");
      return;
    }
    respond(
      res,
      await againWhileRead(parsed.data.action === "accept", () => ctx.client.rpc("roam_host_invites", {
        actor: ctx.actor,
        outing_id: ctx.id,
        terms: parsed.data,
      })),
    );
  }),
);
router.get(
  "/roam/venues",
  asyncHandler(async (req, res) => {
    const ctx = await session(req, res);
    if (!ctx) return;
    const parsed = z
      .object({
        q: z.string().trim().min(2).max(100),
        city: z.string().trim().min(1).max(120).optional(),
      })
      .strict()
      .safeParse(req.query);
    if (!parsed.success) {
      sendError(res, "invalid_payload");
      return;
    }
    respond(
      res,
      await ctx.client.rpc("roam_find_venues", {
        actor: ctx.actor,
        query_text: parsed.data.q,
        city_key: parsed.data.city ?? null,
      }),
    );
  }),
);
router.post(
  "/roam/outings/:id/group-media",
  asyncHandler(async (req, res) => {
    const ctx = await context(req, res);
    if (!ctx) return;
    const parsed = z
      .discriminatedUnion("action", [
        z
          .object({
            action: z.literal("attach"),
            intent: uuid,
            path: z.string().min(1).max(512),
          })
          .strict(),
        z.object({ action: z.literal("uploads") }).strict(),
        z.object({ action: z.literal("list") }).strict(),
      ])
      .safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload");
      return;
    }
    const { action, ...terms } = parsed.data;
    const result = await ctx.client.rpc("roam_group_upload", {
      actor: ctx.actor,
      outing_key: ctx.id,
      op: action,
      terms,
    });
    respond(res, result);
  }),
);
router.get(
  "/roam/outings/:id/group-media/:link",
  asyncHandler(async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Vary", "Authorization");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const ctx = await context(req, res);
    if (!ctx) return;
    const link = uuid.safeParse(req.params.link);
    if (!link.success) {
      sendError(res, "invalid_payload");
      return;
    }
    const authorizeFile = () => ctx.client.rpc("roam_group_upload", {
      actor: ctx.actor,
      outing_key: ctx.id,
      op: "file",
      terms: { id: link.data },
    });
    const result = await authorizeFile();
    if (result.error || !result.data || result.data.error) {
      respond(res, result);
      return;
    }
    if (!isExactObjectPath(result.data.bucket, result.data.path)) { sendError(res, "not_found"); return; } const { data, error } = await ctx.client.storage
      .from(result.data.bucket)
      .createSignedUrl(result.data.path, 15);
    if (error || !data) {
      sendError(res, "not_found");
      return;
    }
    const abort = new AbortController();
    res.once("close", () => abort.abort());
    const upstream = await fetch(data.signedUrl, {
      method: req.method === "HEAD" ? "HEAD" : "GET",
      redirect: "error",
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(120000)]),
      headers: req.headers.range ? { Range: req.headers.range } : {},
    });
    // Group membership, moderation, or the immutable attachment may have
    // changed while storage was opening the object. Recheck before serving
    // response headers or passing the private bytes to the client.
    const current = await authorizeFile();
    if (current.error || !current.data || current.data.error ||
        current.data.path !== result.data.path || current.data.bucket !== result.data.bucket ||
        current.data.mime !== result.data.mime) {
      abort.abort();
      sendError(res, current.error ? "degraded_unavailable" : "not_found");
      return;
    }
    if (upstream.status === 416) {
      res.sendStatus(416);
      return;
    }
    if (!upstream.ok) {
      await upstream.body?.cancel();
      sendError(res, "not_found");
      return;
    }
    res.status(upstream.status);
    res.setHeader("Content-Type", result.data.mime);
    for (const h of ["content-length", "content-range", "accept-ranges"]) {
      const value = upstream.headers.get(h);
      if (value) res.setHeader(h, value);
    }
    if (!upstream.body || req.method === "HEAD") {
      res.end();
      return;
    }
    await pipeline(
      Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]),
      res,
    );
  }),
);
const calendarAction = z.union([
  z.object({ action: z.literal("list") }).strict(),
  z.object({ action: z.enum(["save", "remove"]), outing: uuid }).strict(),
]);
router.post(
  "/roam/calendar",
  asyncHandler(async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    const ctx = await session(req, res);
    if (!ctx) return;
    const parsed = calendarAction.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload");
      return;
    }
    const terms = parsed.data;
    respond(res, await ctx.client.rpc("roam_calendar", {
      actor: ctx.actor, op: terms.action, outing: terms.action === "list" ? null : terms.outing,
    }));
  }),
);
export default router;

import { isExactObjectPath } from "../lib/mediaUrl.js"; import { withPlaceWords } from "../lib/postPlaceWordRead.js"; import { postPlaceWithheld } from "../lib/postSchemas.js"; import { readByIds } from "../lib/idParts.js";
/**
 * Those of these posts whose author lets this person read the place; null: not known. The database functions of Roam
 * know the mode of a post (roam_public_source), but not its author's "Pulse posts" setting or a pause of their sharing.
 * So a reader that finds a post by its place, or leads from a post to one, asks here. The author sees their own.
 */
async function postsThatShowTheirPlace({ client, actor }: { client: NonNullable<ReturnType<typeof getServiceClient>>; actor: string }, ids: string[]): Promise<Set<string> | null> {
  if (ids.length === 0) return new Set();
  try {
    const { data, error } = await readByIds<{ id: string; author_id: string | null; location_privacy_mode: string | null }>([...new Set(ids)], (part) => client.from("posts").select("id, author_id, location_privacy_mode, post_status, published_at").in("id", part));
    if (error || !Array.isArray(data)) return null;
    return new Set((await withPlaceWords(client, data, actor, { orThrow: true })).filter((post) => post.author_id === actor || !postPlaceWithheld(post)).map((post) => post.id));
  } catch { return null; }
}

/**
 * PostgreSQL ends one of two calls that wait for each other (40P01) and rolls
 * it back. Nothing of it was stored, so a withdrawal is asked for once more
 * with the same key, and so is a handover that met a coordinator change: the
 * second answer is made on the permission as it then is. Any other failure may
 * have been stored: it is reported.
 */
async function onceMoreAfterDeadlock(retry: boolean, call: () => PromiseLike<RpcResult>): Promise<RpcResult> {
  const first = await call();
  return retry && (first.error as { code?: unknown } | null)?.code === "40P01" ? call() : first;
}

/**
 * After a host move an approval puts its review at the new meeting. If another review of the same booker, stop and
 * outing is already there, the unique index of 4384 refuses it and the whole call is rolled back. Nothing was stored.
 */
function placeTaken(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return code === "23505" && String(message).includes('"roam_current_trip_review"');
}

/**
 * For these actions roam_admission_command (4343) asks for the party's trip link without waiting, and answers
 * party_review_required when somebody is only reading the link. Nothing is stored with that answer, so ask once
 * more before showing it: a review that is really needed is refused again.
 */
const NEEDS_LINK: ReadonlySet<string> = new Set(["approve", "offer", "take_offer", "resize", "accept_move", "checkin"]);
async function onceMoreAfterBusyLink(action: string, call: () => Promise<RpcResult>): Promise<RpcResult> {
  const first = await call();
  if (!NEEDS_LINK.has(action) || first.error || first.data?.error !== "party_review_required") return first;
  await new Promise((resolve) => setTimeout(resolve, 150)); // the other call holds the link for one statement
  return call();
}

/**
 * A co-host who is added or removed ends the unsent reviews of the outing (4434). Somebody who only opens such a
 * review locks it and can then wait for the outing, which this change has. To wait for the review would be a deadlock,
 * so PostgreSQL refuses the change (55P03) and nothing is stored. Ask again for about a second, with the same key.
 * After that the answer is a refusal, because the result is known.
 */
async function againWhileRead(retry: boolean, call: () => PromiseLike<RpcResult>): Promise<RpcResult> {
  for (const wait of [150, 300, 600, 0]) {
    const answer = await call();
    if (!retry || (answer.error as { code?: unknown } | null)?.code !== "55P03") return answer;
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
  }
  return { data: { error: "outing_busy" }, error: null };
}

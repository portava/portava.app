import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireUser, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { areSharedMomentsEnabled } from "../lib/places/sharedMoments.js";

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
    postId: uuid,
    placeId: uuid,
    activity: z.union([meeting, z.number().int().safe()]),
    zone: z.string().min(1).max(80),
  })
  .refine(validDates);
const picker = z
  .object({
    opened: z.literal(true),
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
  const auth = await requireUser(req, res);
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
      await ctx.client.rpc("roam_city_panel", {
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
    const { id, postId, placeId, ...terms } = parsed.data;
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
  ["/roam/outings/:id", "/roam/outings/:id/receipts/:key"],
  asyncHandler(async (req, res) => {
    const ctx = await context(req, res);
    if (!ctx) return;
    const key = uuid.optional().safeParse(req.params.key);
    if (!key.success) {
      sendError(res, "invalid_payload");
      return;
    }
    respond(
      res,
      await ctx.client.rpc("roam_read_admission", {
        p_outing: ctx.id,
        p_actor: ctx.actor,
        p_key: key.data ?? null,
      }),
    );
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
      await ctx.client.rpc("roam_admission_command", {
        p_outing: ctx.id,
        p_actor: ctx.actor,
        p_key: key,
        p_command: terms,
      }),
    );
  }),
);
const tripAction = z.union([
  z
    .object({
      action: z.literal("propose"),
      stop: uuid,
      version: z.number().int().nonnegative().safe(),
      outing: uuid,
      checkpoint: positive,
      people: z.array(uuid).min(1).max(256),
    })
    .strict(),
  z.object({ action: z.literal("consent"), checkpoint: positive }).strict(),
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
    respond(
      res,
      await ctx.client.rpc("roam_trip_action", {
        actor: ctx.actor,
        link_key: ctx.id,
        op: action,
        terms,
      }),
    );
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
  z.object({ action: z.enum(["file", "inspect"]), token: uuid }).strict(),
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
export default router;

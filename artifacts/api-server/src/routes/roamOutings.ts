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
const create = z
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
  .strict()
  .refine(
    (t) =>
      t.startsAt < t.endsAt &&
      t.requestUntil <= t.decisionUntil &&
      t.decisionUntil <= t.endsAt &&
      t.meetUntil <= t.endsAt,
    "Check the outing deadlines.",
  );

const base = z.object({ key: uuid, checkpoint: positive });
const request = base
  .extend({ action: z.enum(["request", "waitlist"]), party: positive })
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

async function context(req: Request, res: Response) {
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
  const id = uuid.safeParse(req.params.id);
  if (!id.success) {
    sendError(res, "invalid_payload");
    return null;
  }
  return { client, actor: auth.user.id, id: id.data };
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
export default router;

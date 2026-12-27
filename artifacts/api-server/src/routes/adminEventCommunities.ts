/** POST /admin/event-signals/community-assignments { command, person, community, qualified, reason }
 *
 * Only an administrator assigns a person to a local community for event signals (owner, 27 Dec 2026). One person at a time.
 * Whether their actions count (`qualified`) and the reason are said each time; nothing is filled in. `community` is a number:
 * no list of communities and no rule for who belongs to one has been decided, so none is checked here.
 *
 * The database function (4461) asks again whether the caller is an active administrator, and writes the assignment and its
 * record together. `command` makes a repeat safe: the same request counts once. There is no screen for this in the app. */
import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { sendError } from "../lib/http.js";
import { requireAdmin } from "../lib/requireAdmin.js";

const router = Router();
const uuid = z.string().uuid();
const assignment = z.object({ command: uuid, person: uuid, community: uuid, qualified: z.boolean(), reason: z.string().trim().min(5).max(500) }).strict();

router.post("/admin/event-signals/community-assignments", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  res.set("Cache-Control", "private, no-store");
  const input = assignment.safeParse(req.body);
  if (!input.success) return sendError(res, "invalid_payload", "Send command, person, community, qualified (true or false) and a reason of 5 to 500 characters, and nothing else.");
  const { command, person, community, qualified, reason } = input.data;
  const { data, error } = await admin.sc.rpc("assign_event_menu_community",
    { p_actor: admin.userId, p_command: command, p_person: person, p_community: community, p_qualified: qualified, p_reason: reason });
  if (!error && (data === "assigned" || data === "replayed")) {
    res.status(data === "assigned" ? 201 : 200).json({ assigned: true, replayed: data === "replayed", person, community, qualified,
      note: data === "replayed" ? "This request was carried out before. Nothing was written now, and a later request may have changed it since."
        : qualified
        ? "What this person does on event lists they get from now on counts for event trends. The community cannot be changed later. To stop the counting, send the same community with qualified false."
        : "What this person does on event lists does not count for event trends. The community cannot be changed later. To count them, send the same community with qualified true." });
    return;
  }
  if (!error && data === "conflict") return sendError(res, "conflict", "This person already belongs to another community, or this command was used for something else. Nothing was changed.");
  if (!error && data === "not_found") return sendError(res, "not_found", "There is no active account with this number. Nothing was changed.");
  if (!error && data === "forbidden") return sendError(res, "forbidden", "Only an active administrator can assign people to communities. Nothing was changed.");
  if (!error && data === "invalid") return sendError(res, "invalid_payload", "The database did not accept this request. Nothing was changed.");
  req.log?.error({ err: error, answer: data }, "assign_event_menu_community did not answer");
  sendError(res, "degraded_unavailable", "This could not be confirmed. Send the same request again: it counts once.");
}));

export default router;

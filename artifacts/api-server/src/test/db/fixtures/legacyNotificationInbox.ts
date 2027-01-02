/**
 * The inbox list as API processes answered it BEFORE the cursor walk
 * (a1602c863^: routes/notifications.ts GET /me/notifications and
 * NotificationService.list). Not a test file and not production code: the
 * mixed-version suite (notificationCutover.db.test.ts) mounts it in a worker to
 * stand for an API process that has not been upgraded, or one that has been
 * rolled back.
 *
 * Kept statement for statement: one ordered range read with an exact count,
 * `offset` taken as given, `cursor` ignored because that process never heard of
 * it, and an answer of `{ notifications, total }` with no `nextCursor`.
 */
import { Router } from "express";
import { requireUser, sendError } from "../../../lib/http.ts";
import { getServiceClient } from "../../../lib/supabase.ts";
import { rowToDto } from "../../../services/notifications/NotificationService.ts";

export function legacyInboxRouter(): Router {
  const router = Router();
  router.get("/me/notifications", async (req, res) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;
    const sc = getServiceClient() ?? client;

    const limit = Math.min(Number(req.query.limit ?? 20), 100);
    const offset = Number(req.query.offset ?? 0);
    const category = req.query.category as string | undefined;
    const priority = req.query.priority as string | undefined;
    const unreadOnly = req.query.unread === "true";
    const since = req.query.since as string | undefined;

    try {
      let query = sc
        .from("notifications")
        .select("*", { count: "exact" })
        .eq("user_id", user.id)
        .is("dismissed_at", null)
        .order("created_at", { ascending: false }).order("id", { ascending: false })
        .range(offset, offset + limit - 1);
      if (category) query = query.eq("category", category);
      if (priority) query = query.eq("priority", priority);
      if (unreadOnly) query = query.is("read_at", null);
      if (since) query = query.gt("created_at", since);
      query = query.or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`);
      const { data, error, count } = await query;
      if (error) throw new Error(error.message);
      res.json({ notifications: (data ?? []).map(rowToDto), total: count ?? 0 });
    } catch (err: any) {
      sendError(res, "db_error", err.message);
    }
  });
  return router;
}

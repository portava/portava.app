/** Signed-in, intentional Trail opens. Both release switches, the account's
 * current consent generation, visibility, and retry deduplication are enforced
 * again under database locks in migration 4034. */
import { z } from "zod";
import { isFlagEnabled } from "./featureFlags.js";
import { sendError } from "./http.js";
import { checkEventSchemaVersion } from "./discoveryRecommendationRecord.js";

export const TRAIL_OPEN_FLAG = "discovery_trail_open_telemetry_enabled";
export const TRAIL_OPEN_PRIVACY_FLAG = "discovery_trail_open_privacy_approved";
const uuid = z.string().uuid();
const openBody = z.object({
  trail_id: uuid, client_event_id: uuid, consent_version: uuid, schema_version: z.unknown().optional(),
}).strict();
const preferenceBody = z.object({ enabled: z.boolean() }).strict();

export async function acceptTrailOpen(sc: any, req: { body: unknown }, res: any, userId: string): Promise<void> {
  if (!sc || !await isFlagEnabled(sc, TRAIL_OPEN_FLAG) || !await isFlagEnabled(sc, TRAIL_OPEN_PRIVACY_FLAG)) {
    sendError(res, "feature_disabled", "Trail open history is off");
    return;
  }
  const parsed = openBody.safeParse(req.body);
  if (!parsed.success || !checkEventSchemaVersion(parsed.data.schema_version).ok) {
    sendError(res, "invalid_payload", "Invalid Trail open");
    return;
  }
  const { trail_id, client_event_id, consent_version } = parsed.data;
  let outcome: unknown;
  try {
    const { data, error } = await sc.rpc("record_discovery_trail_open", {
      p_viewer: userId, p_trail: trail_id, p_event: client_event_id, p_version: consent_version,
    });
    if (error) { sendError(res, "degraded_unavailable", "Trail history could not be checked"); return; }
    outcome = data;
  } catch { sendError(res, "degraded_unavailable", "Trail history could not be checked"); return; }
  switch (outcome) {
    case "recorded": res.json({ ok: true, recorded: 1, duplicate: false }); return;
    case "duplicate": res.json({ ok: true, recorded: 0, duplicate: true }); return;
    case "disabled":
    case "paused": sendError(res, "feature_disabled", "Trail open history is off"); return;
    case "not_found": sendError(res, "not_found", "No such Trail for this viewer"); return;
    default: sendError(res, "degraded_unavailable", "Trail history could not be checked");
  }
}

export async function trailOpenPrivacy(sc: any, req: { method: string; body: unknown }, res: any, userId: string): Promise<void> {
  res.set("Cache-Control", "private, no-store");
  let operation = req.method === "DELETE" ? "clear" : "get";
  if (req.method === "PATCH") {
    const body = preferenceBody.safeParse(req.body);
    if (!body.success) { sendError(res, "invalid_payload", "Choose whether to remember Trail opens"); return; }
    operation = body.data.enabled ? "enable" : "pause";
  }
  let data;
  try {
    const { data: settings, error } = await sc.rpc("discovery_trail_open_privacy", { p_viewer: userId, p_operation: operation });
    if (error) { sendError(res, "degraded_unavailable", "Trail history settings could not be checked"); return; }
    data = settings;
  } catch { sendError(res, "degraded_unavailable", "Trail history settings could not be checked"); return; }
  if (data?.status === "disabled") { sendError(res, "feature_disabled", "Trail open history is off"); return; }
  if (data?.status !== "ok" || typeof data.enabled !== "boolean" || typeof data.available !== "boolean" ||
      typeof data.hasHistory !== "boolean" || (data.available && data.enabled ? !uuid.safeParse(data.version).success : data.version !== null)) {
    sendError(res, "degraded_unavailable", "Trail history settings could not be checked"); return;
  }
  res.json({ enabled: data.enabled, available: data.available, version: data.version, hasHistory: data.hasHistory });
}

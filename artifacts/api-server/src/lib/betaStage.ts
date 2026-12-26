import { createHash } from "node:crypto";
import type { RequestListener } from "node:http";
import { BETA_SUPABASE_URL, deploymentEnvironmentRefusal } from "./deploymentEnvironment.js";
import { accountDeletionEnabled } from "../services/accountDeletion/deletionSwitch.js";

export const RELEASE_DIGEST = "457352597dec39b5e4b4289d3ed9ca7fb369c1fd2760109b4cff29892ab23c92";

type Env = Record<string, string | undefined>;
type Receipt = {filename: string; checksum: string; applied_by: string};

export function checkStage(env: Env): "maintenance" | "api" {
  if (env.RENDER_EXTERNAL_HOSTNAME !== "rumazi-staging.onrender.com" ||
      env.PORTAVA_DEPLOYMENT_ENV !== "beta" || env.SUPABASE_URL !== BETA_SUPABASE_URL ||
      env.EXPO_PUBLIC_SUPABASE_URL !== BETA_SUPABASE_URL ||
      deploymentEnvironmentRefusal(env) !== null || accountDeletionEnabled(env)) {
    throw new Error("Refusing unsafe staging environment");
  }
  if (!env.BETA_RELEASE_LEDGER_SHA256) return "maintenance";
  if (env.BETA_RELEASE_LEDGER_SHA256 !== RELEASE_DIGEST) throw new Error("Invalid release digest");
  return "api";
}

export const closed: RequestListener = (req, res) => {
  const health = req.method === "GET" && req.url === "/api/healthz";
  res.writeHead(health ? 200 : 503, {
    "Content-Type": "application/json", "Cache-Control": "no-store",
    ...(!health && { "Retry-After": "120" }),
  });
  res.end(JSON.stringify({ maintenance: true, ready: false }));
};

export function validateRelease(rows: Receipt[], trial: {enabled: boolean}[], expected: string) {
  const files = new Map(rows.map(row => [row.filename, row]));
  if (files.size !== 1171 || rows.length !== files.size || trial.length !== 1 || trial[0]?.enabled !== false)
    throw new Error("Incomplete release or unsafe fee setting");
  for (const file of ["4387_notification_cutover.sql","4395_trail_payment_cancellation.sql","4423_event_lists_lookup.sql"]) {
    if (!["ci","manual"].includes(files.get(file)?.applied_by ?? "")) throw new Error("Unproven release receipt");
  }
  const skip = files.get("4383_restore_service_grants.sql");
  if (skip?.applied_by !== "backfill" || skip.checksum !== "backfill") throw new Error("Unexpected permission change");
  const canonical = [...files.keys()].sort().map(file => file + "," + files.get(file)!.checksum).join("\n");
  if (createHash("sha256").update(canonical).digest("hex") !== expected) throw new Error("Unverified release history");
}

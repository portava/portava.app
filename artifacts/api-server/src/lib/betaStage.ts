import { createHash } from "node:crypto";
import type { RequestListener } from "node:http";
import { hasExactBetaTargets, deploymentEnvironmentRefusal } from "./deploymentEnvironment.js";
import { accountDeletionEnabled } from "../services/accountDeletion/deletionSwitch.js";

export const RELEASE_DIGEST = "457352597dec39b5e4b4289d3ed9ca7fb369c1fd2760109b4cff29892ab23c92";

// The environment must select ONE exact release. A known row count alone is
// never enough. Changing the selection is a separate deployment decision.
// The paired digests cover 4466 recorded in Supabase alone or in both ledgers.
const RECONCILED_BATCH = "588ee198320735668c3441a9b29f3407edb986df92211a66ee76e955d5dc8b79";
const PINNED_RELEASES = new Map<string, number>([
  [RELEASE_DIGEST, 1171], // Existing beta
  ["e787adcca8c918219663533853864ba2c647e0382e4ad8cb454a6c09a8548d32", 1172], // 4466 ledger reconciliation
  ["548f089db362edfc251969866d17ff1b0fd35e925a945ab8a50b2bca8161d5b1", 1173], // 4455 and 4504
  ["2df0af9f7c14cc49557cb81d643031b5df44c8ef866768dc45f1b5fb6db40f3d", 1174], // 4455 and 4504 with 4466
  ["1c83351566bd1fa819c76616062c046c99f16a2302dd3427d99a483272a6b022", 1174], // 4460, 4491 and 4503
  ["0830f2cd64ef50f798dbc0895b016f42206ea16588f0aca51b07e938aa48f199", 1175], // 4460, 4491 and 4503 with 4466
  ["78cd1d93a5457d995012a780b0227e1a5059837d04dd3e754c03a109a336d139", 1179], // Eight invitation files
  ["39e753805dc5125f6b910fb093f2ed3f6dcd8c71faff77f997ef3f892e0692ed", 1180], // Eight invitation files with 4466
  ["c0014bd5ebe437123803ddaff279b03b67ef97aaeeadecfa1f05af75d9135ba8", 1184], // All thirteen additions
  [RECONCILED_BATCH, 1185], // All thirteen additions with 4466
]);

type Env = Record<string, string | undefined>;
type Receipt = {filename: string; checksum: string; applied_by: string};

export function checkStage(env: Env): "maintenance" | "api" {
  if (env.RENDER_EXTERNAL_HOSTNAME !== "rumazi-staging.onrender.com" ||
      env.PORTAVA_DEPLOYMENT_ENV !== "beta" || !hasExactBetaTargets(env) ||
      deploymentEnvironmentRefusal(env) !== null || accountDeletionEnabled(env)) {
    throw new Error("Refusing unsafe staging environment");
  }
  if (!env.BETA_RELEASE_LEDGER_SHA256) return "maintenance";
  if (!PINNED_RELEASES.has(env.BETA_RELEASE_LEDGER_SHA256)) throw new Error("Invalid release digest");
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
  const size = PINNED_RELEASES.get(expected);
  if (size === undefined) throw new Error("Invalid release digest");
  verifyHistory(rows, trial, expected, size);
}

// Kept independent of deployment pins so unit tests can use synthetic rows.
export function verifyHistory(rows: Receipt[], trial: {enabled: boolean}[], expected: string, size: number) {
  const files = new Map(rows.map(row => [row.filename, row]));
  if (files.size !== size || rows.length !== files.size || trial.length !== 1 || trial[0]?.enabled !== false)
    throw new Error("Incomplete release or unsafe fee setting");
  for (const file of ["4387_notification_cutover.sql","4395_trail_payment_cancellation.sql","4423_event_lists_lookup.sql"]) {
    if (!["ci","manual"].includes(files.get(file)?.applied_by ?? "")) throw new Error("Unproven release receipt");
  }
  // The canonical hash covers filenames and checksums, not who applied them.
  // Every addition after the original beta cutoff must be proven.
  for (const row of rows) {
    if (row.filename.slice(0, 4) > "4423" && !["ci", "manual"].includes(row.applied_by)) {
      throw new Error("Unproven release receipt");
    }
  }
  const skip = files.get("4383_restore_service_grants.sql");
  if (skip?.applied_by !== "backfill" || skip.checksum !== "backfill") throw new Error("Unexpected permission change");
  const canonical = [...files.keys()].sort().map(file => file + "," + files.get(file)!.checksum).join("\n");
  if (createHash("sha256").update(canonical).digest("hex") !== expected) throw new Error("Unverified release history");
}

/** The beta scheduler can be armed only after validateRelease checked the entire ledger.
 * Before the rollout the API runs with no scheduler. An invalid opt-in refuses startup. */
export function invitationRecoveryEnabled(env: Env, rows: Receipt[]): boolean {
  const setting = env.BETA_INVITATION_RECOVERY;
  if (setting === undefined || setting === "" || setting === "false") return false;
  const receipt = rows.find(row => row.filename === "4427_trip_record_invited_again.sql");
  if (setting !== "true" || env.BETA_RELEASE_LEDGER_SHA256 !== RECONCILED_BATCH ||
      receipt?.checksum !== "3426726b1251cfc1558f64a1812a7d72c55cf4e47c93bf39f4eec908c19b1a4e" ||
      !["manual", "ci"].includes(receipt.applied_by)) {
    throw new Error("Unverified invitation recovery release");
  }
  return true;
}

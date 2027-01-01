// Render staging only. Maintenance must be able to boot without importing any app or worker.
import { createServer } from "node:http";
import { checkStage, closed, validateRelease, invitationRecoveryEnabled } from "./lib/betaStage.js";

async function start() {
  const mode = checkStage(process.env);
  const port = Number(process.env.PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid port");
  if (mode === "maintenance") {
    createServer(closed).listen(port);
    return;
  }
  const { assertRequiredEnv } = await import("./lib/envValidation.js");
  const { logger } = await import("./lib/logger.js");
  assertRequiredEnv(logger);
  const { getServiceClient } = await import("./lib/supabase.js");
  const sc = getServiceClient();
  if (!sc) throw new Error("No service connection");
  const rows = [];
  for (let offset = 0; offset < 1200; offset += 400) {
    const { data, error } = await sc.from("schema_migration_ledger")
      .select("filename,checksum,applied_by").order("filename").range(offset, offset + 399);
    if (error || !data) throw new Error("Cannot verify release history");
    rows.push(...data);
  }
  const { data, error } = await sc.from("feature_flags").select("enabled").eq("flag","rab_verified_booking_commission");
  if (error || !data) throw new Error("Cannot verify trial fee");
  validateRelease(rows, data, process.env.BETA_RELEASE_LEDGER_SHA256!);
  const recover = invitationRecoveryEnabled(process.env, rows);
  const { default: app } = await import("./app.js");
  const { apiShutdown } = await import("./lib/apiShutdown.js");
  const { scheduleInvitationRecovery } = await import("./lib/betaInvitationRecovery.js");
  const { returnUnansweredRecords } = await import("./domain/trips/commands/tripInviteResponse.js");
  const server = app.listen(port, () => {
    if (recover) scheduleInvitationRecovery(async () => {
      const records = await returnUnansweredRecords(sc, "required");
      logger.info({ records }, "Beta invitation recovery completed");
      return records;
    }, apiShutdown);
    logger.info({ invitationRecovery: recover }, "Beta API ready with other scheduled workers paused");
  });
  apiShutdown.bind(server, () => logger.error("Beta invitation recovery failed"));
}
start().catch(() => { console.error("Beta startup refused"); process.exit(1); });

/** Read the service-only creator coverage snapshot using the explicitly configured Supabase project. */
// Read-only: one call to creator_type_coverage_snapshot() (4063), a STABLE SQL function that only
// counts rows. If this script ever gains a write, move it to src/lib/ciSupabaseGuard.mjs and drop it
// from the read-only list in scripts/check-guard-coverage.mjs, in the same change.
import "../lib/ciProdReadOnlyAuditGuard.mjs";
import { getServiceClient } from "../lib/supabase.js";
import { readCreatorTypeCoverage } from "../services/creators/CreatorAttributionService.js";

const client = getServiceClient();
if (!client) {
  console.error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY for the project to report.");
  process.exit(2);
}

try {
  const report = await readCreatorTypeCoverage(client);
  if (report.ok) {
    console.log(JSON.stringify(report.value, null, 2));
  } else {
    console.error(`Creator coverage report unavailable (${report.reason}).`);
    process.exitCode = 1;
  }
} catch {
  console.error("Could not read the creator coverage report.");
  process.exitCode = 1;
}

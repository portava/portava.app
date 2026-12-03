/** Read the service-only creator coverage snapshot using the explicitly configured Supabase project. */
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

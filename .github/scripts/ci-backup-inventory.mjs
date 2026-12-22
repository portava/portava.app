import "../../artifacts/api-server/src/lib/ciSupabaseGuard.mjs";
import { backupSummary, inventoryFailure } from "./ci-backup-summary.mjs";

const ref = process.env.CI_SUPABASE_PROJECT_REF;
const token = process.env.SUPABASE_PROJECT_TOKEN;
if (!ref || !/^[a-z0-9]+$/.test(ref) || !token || process.env.GITHUB_EVENT_NAME !== "pull_request") {
  throw new Error("Backup inventory requires the sanctioned CI pull request environment");
}
try {
  const res = await fetch("https://api.supabase.com/v1/projects/" + ref + "/database/backups", {
    method: "GET",
    headers: { Authorization: "Bearer " + token },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const detail = res.status === 403 ? await res.json().catch(() => null) : null;
    console.error(inventoryFailure(res.status, detail));
    process.exitCode = 1;
  } else {
    const payload = await res.json();
    console.log(backupSummary(payload));
    if (!payload.backups.some(b => b?.status === "COMPLETED")) {
      console.error("Inventory accessible but no completed backup listed. Confirm an isolated recovery point with Admin.");
      process.exitCode = 1;
    }
  }
} catch {
  console.error("Backup inventory unavailable or invalid. Restore unverified.");
  process.exitCode = 1;
}

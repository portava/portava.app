// Only return aggregate availability. Never print the API response, project
// reference, backup identifiers, download URLs, or connection details.
export function backupSummary(payload) {
  if (!Array.isArray(payload?.backups)) throw new Error("Missing backup inventory");
  const completed = payload.backups.filter(b => b?.status === "COMPLETED");
  const dates = completed.map(b => {
    const ms = typeof b.inserted_at === "string" ? Date.parse(b.inserted_at) : NaN;
    if (!Number.isFinite(ms) || typeof b.is_physical_backup !== "boolean") {
      throw new Error("Cannot establish backup timestamp or format");
    }
    return { ms, physical: b.is_physical_backup };
  }).sort((a,b) => b.ms-a.ms);
  const last = dates[0];
  const pitr = payload.pitr_enabled === true ? "enabled" : payload.pitr_enabled === false ? "disabled" : "unknown";
  return [
    "Completed backups: " + dates.length,
    "Latest completed backup: " + (last ? new Date(last.ms).toISOString() + (last.physical ? " (physical)" : " (logical)") : "none listed"),
    "Point-in-time recovery: " + pitr,
    "Inventory only. Restore unverified. No permission to apply migrations.",
  ].join("\n");
}

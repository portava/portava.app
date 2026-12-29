/**
 * Makes a candidate the picture of its stamp, for the bulk approval and the picture worker. Both write only what is still as
 * they read it: a picture that is no longer a candidate is not used, and a stamp that an administrator has rejected, or given
 * another picture, meanwhile is left alone. The picture is then a candidate again, unless an administrator has approved it
 * since: whoever approves it leaves the time in `reviewed_at`, and only the approval of this run is taken back.
 *
 * An error can also mean that a write was stored and only its answer was lost. So the stamp is looked at before the approval of
 * a picture is taken back: one that the stamp shows stays approved, and so does one while the stamp cannot be read.
 */
import { errorText } from "../logger.js";

export interface StampAsRead { status: string; active_version_id?: string | null }

export async function publishCandidate(
  sc: any, catalogId: string, versionId: string, read: StampAsRead, nowIso: string, reviewedBy?: string,
): Promise<{ outcome: "published" | "decided_meanwhile" } | { outcome: "failed"; step: "version" | "catalog"; error: any }> {
  const putBack = async () => {
    const { error: backErr } = await sc
      .from("stamp_artwork_versions")
      .update({ status: "candidate", reviewed_at: null, ...(reviewedBy ? { reviewed_by_admin_id: null } : {}) })
      .eq("id", versionId)
      .eq("status", "approved")
      .eq("reviewed_at", nowIso);
    if (backErr) console.error(JSON.stringify({ event: "stamp.publish.candidate_not_put_back", catalog_id: catalogId, version_id: versionId, error: errorText(backErr) }));
  };
  const { data: taken, error: vErr } = await sc
    .from("stamp_artwork_versions")
    .update({ status: "approved", reviewed_at: nowIso, ...(reviewedBy ? { reviewed_by_admin_id: reviewedBy } : {}) })
    .eq("id", versionId)
    .eq("catalog_id", catalogId)
    .eq("status", "candidate")
    .select("id");
  if (vErr) { await putBack(); return { outcome: "failed", step: "version", error: vErr }; }
  if (Array.isArray(taken) && taken.length === 0) return { outcome: "decided_meanwhile" };

  let update = sc
    .from("universal_stamp_catalog")
    .update({ active_version_id: versionId, status: "approved", updated_at: nowIso })
    .eq("id", catalogId)
    .eq("status", read.status);
  if (read.active_version_id) update = update.eq("active_version_id", read.active_version_id);
  else if (read.active_version_id === null) update = update.is("active_version_id", null);
  const { data: shown, error: catErr } = await update.select("id");
  if (!catErr && !(Array.isArray(shown) && shown.length === 0)) return { outcome: "published" };

  if (catErr) {
    const { data: now, error: nowErr } = await sc.from("universal_stamp_catalog").select("status, active_version_id").eq("id", catalogId).maybeSingle();
    if (nowErr) return { outcome: "failed", step: "catalog", error: catErr };
    if (now?.active_version_id === versionId) return { outcome: now.status === "approved" ? "published" : "decided_meanwhile" };
  }
  await putBack();
  return catErr ? { outcome: "failed", step: "catalog", error: catErr } : { outcome: "decided_meanwhile" };
}

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { clientRightsAsBefore4399 } from "./clientRights.js";
import { exec, HAVE_DB } from "./localDb.js";

// Choose expectations from the replay history, never from the grants under test.
export const MEDIA_4047 = Boolean(process.env["CROSSWALK_PR827_MIGRATIONS"]);

/** Synthetic catalog fixture for testing the original 3363/3365 migrations.
 * Interpolate only inside a test transaction that ends in ROLLBACK. */
export const INSERT_OK = ["post_id", "user_id", "media_type", "storage_bucket", "storage_path", "public_url", "thumbnail_url",
  "thumbnail_storage_path", "mime_type", "file_size_bytes", "duration_seconds", "width", "height", "sort_order"];
export const UPDATE_OK = INSERT_OK.filter((c) => c !== "post_id" && c !== "user_id");

export const HISTORICAL_POST_MEDIA = `
  -- PostgreSQL 16.4 retains column ACLs on dropped attributes. Undo 4047's
  -- grants while the columns are addressable to reconstruct the earlier catalog.
  REVOKE SELECT (caption, alt_text), UPDATE (caption, alt_text) ON public.post_media FROM authenticated;
  ALTER TABLE public.post_media DROP COLUMN caption, DROP COLUMN alt_text;
  -- 4092 added a server-only column after 3363/3365; 3363 refuses a column it does not classify.
  ALTER TABLE public.post_media DROP COLUMN completion_attempt_id;
  -- 4038/4041 added soft withdrawal, a retained snapshot, source retirement and
  -- a stricter read policy after 3363/3365. Restore the earlier shape too.
  ALTER POLICY post_media_select_post_readable_or_owner ON public.post_media USING
    ((SELECT auth.uid())=user_id OR EXISTS(SELECT 1 FROM public.posts p WHERE p.id=post_media.post_id));
  DROP TRIGGER postcard_media_source_retired ON public.post_media;
  ALTER TABLE public.post_media DROP COLUMN deleted_at, DROP COLUMN recovery_snapshot;
  GRANT INSERT (${INSERT_OK.join(",")}), UPDATE (${UPDATE_OK.join(",")}) ON public.post_media TO authenticated;
`;

/** Only the historical media suites need 4047 over the release-only snapshot.
 * Replay its actual checks and grants. The shared helper restores today's rights
 * after the suite. Current-access tests never install this fixture. */
export function historicalMediaRights(...otherTables: string[]): void {
  if (!HAVE_DB) return;
  const dir = process.env["CROSSWALK_PR827_MIGRATIONS"];
  const migration = dir && readFileSync(join(dir, "4047_post_media_owner_descriptions.sql"), "utf8");
  clientRightsAsBefore4399(...otherTables, "post_media");
  if (migration) exec(migration);
}

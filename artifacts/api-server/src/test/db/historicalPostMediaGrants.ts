/** Synthetic catalog fixture for testing the original 3363/3365 migrations.
 * Interpolate only inside a test transaction that ends in ROLLBACK. */
export const INSERT_OK = ["post_id", "user_id", "media_type", "storage_bucket", "storage_path", "public_url", "thumbnail_url",
  "thumbnail_storage_path", "mime_type", "file_size_bytes", "duration_seconds", "width", "height", "sort_order"];
export const UPDATE_OK = INSERT_OK.filter((c) => c !== "post_id" && c !== "user_id");

export const HISTORICAL_POST_MEDIA = `
  -- PostgreSQL 16.4 retains column ACLs on dropped attributes. Undo 4026's
  -- grants while the columns are addressable to reconstruct the earlier catalog.
  REVOKE SELECT (caption, alt_text), UPDATE (caption, alt_text) ON public.post_media FROM authenticated;
  ALTER TABLE public.post_media DROP COLUMN caption, DROP COLUMN alt_text;
  -- 4071 added a server-only column after 3363/3365; 3363 refuses a column it does not classify.
  ALTER TABLE public.post_media DROP COLUMN completion_attempt_id;
  GRANT INSERT (${INSERT_OK.join(",")}), UPDATE (${UPDATE_OK.join(",")}) ON public.post_media TO authenticated;
`;

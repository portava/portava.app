/** A suite whose clean-up stops at its first statement. leavesNothingBehind.db.test.ts runs it as a program of its own. */
import { after, before, it } from "node:test";
import assert from "node:assert/strict";

import { deleteUser, exec, keepFlags, seedUser } from "../localDb.ts";

let person = "";
before(() => {
  keepFlags("kept_on", "kept_off", "kept_removed", "kept_absent");
  person = seedUser("stopped");
  // The database refuses to remove a picture on its own, and with it the plain removal of this account.
  exec(`INSERT INTO public.media_assets (owner_user_id, uploader_user_id, storage_bucket, storage_path, media_type, mime_type, width, height)
      VALUES ('${person}', '${person}', 'post-media', '${person}/a.jpg', 'image', 'image/jpeg', 8, 6);
    UPDATE public.feature_flags SET enabled = NOT enabled, metadata = '{"changed":true}' WHERE flag IN ('kept_on', 'kept_off');
    DELETE FROM public.feature_flags WHERE flag = 'kept_removed';
    INSERT INTO public.feature_flags (flag, enabled) VALUES ('kept_absent', true);`);
});
after(() => {
  exec("SELECT no_such_column FROM public.feature_flags;");
  deleteUser(person);
});
it("does its work, also when an account gets no profile", () => {
  assert.throws(() => seedUser("refused"), /no_profile_for_refused/);
});
